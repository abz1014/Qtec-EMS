// Package health serves /healthz, /metrics and /live on a loopback address.
package health

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
)

// StatusSource reports the collector's internal health.
type StatusSource interface {
	SchedulerAlive() bool
	DBUp() bool
	BufferWritable() bool
}

// Server is the loopback-only HTTP health server.
type Server struct {
	listen string
	cache  *live.Cache
	status StatusSource
	srv    *http.Server
	ln     net.Listener
	done   chan error

	streamInterval time.Duration
	pingInterval   time.Duration
	streamSlots    chan struct{}
	closing        chan struct{}
	closeOnce      sync.Once
	shutOnce       sync.Once
	shutErr        error
}

// New validates the listen address (must be loopback) and builds the server.
func New(listen string, cache *live.Cache, status StatusSource, reg *prometheus.Registry) (*Server, error) {
	if err := checkLoopback(listen); err != nil {
		return nil, err
	}
	if cache == nil || status == nil || reg == nil {
		return nil, errors.New("health: cache, status and registry are required")
	}
	s := &Server{
		listen: listen, cache: cache, status: status,
		streamInterval: DefaultStreamInterval,
		pingInterval:   DefaultPingInterval,
		streamSlots:    make(chan struct{}, MaxStreamClients),
		closing:        make(chan struct{}),
	}
	mux := http.NewServeMux()
	mux.Handle("/healthz", getOnly(http.HandlerFunc(s.handleHealthz)))
	mux.Handle("/metrics", getOnly(promhttp.HandlerFor(reg, promhttp.HandlerOpts{})))
	mux.Handle("/live", getOnly(http.HandlerFunc(s.handleLive)))
	mux.Handle("/live/stream", getOnly(http.HandlerFunc(s.handleStream)))
	s.srv = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	s.srv.RegisterOnShutdown(func() { s.closeOnce.Do(func() { close(s.closing) }) })
	return s, nil
}

func checkLoopback(listen string) error {
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return fmt.Errorf("health: invalid listen address %q: %w", listen, err)
	}
	if host == "" {
		return fmt.Errorf("health: listen address %q must name a loopback host", listen)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("health: listen host %q is not loopback", host)
	}
	return nil
}

// Start binds the listener and serves in a goroutine.
func (s *Server) Start() error {
	if s.ln != nil {
		return errors.New("health: already started")
	}
	ln, err := net.Listen("tcp", s.listen)
	if err != nil {
		return fmt.Errorf("health: listen: %w", err)
	}
	s.ln = ln
	s.done = make(chan error, 1)
	go func() {
		err := s.srv.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		s.done <- err
	}()
	return nil
}

// Addr returns the bound address, or the configured one before Start.
func (s *Server) Addr() string {
	if s.ln != nil {
		return s.ln.Addr().String()
	}
	return s.listen
}

// Shutdown gracefully stops the server.
func (s *Server) Shutdown(ctx context.Context) error {
	if s.ln == nil {
		return nil
	}
	s.shutOnce.Do(func() {
		err := s.srv.Shutdown(ctx)
		if serveErr := <-s.done; err == nil {
			err = serveErr
		}
		s.shutErr = err
	})
	return s.shutErr
}

func getOnly(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h.ServeHTTP(w, r)
	})
}

type healthBody struct {
	Status    string `json:"status"`
	Scheduler bool   `json:"scheduler"`
	DB        bool   `json:"db"`
	Buffer    bool   `json:"buffer"`
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	b := healthBody{
		Scheduler: s.status.SchedulerAlive(),
		DB:        s.status.DBUp(),
		Buffer:    s.status.BufferWritable(),
	}
	code := http.StatusOK
	b.Status = "ok"
	if !b.Scheduler || (!b.DB && !b.Buffer) {
		code = http.StatusServiceUnavailable
		b.Status = "unhealthy"
	}
	writeJSON(w, code, b)
}

type liveTag struct {
	Value   *float64 `json:"value"`
	Int     *int64   `json:"int"`
	IntStr  *string  `json:"int_str"`
	Lead    *bool    `json:"lead"`
	Quality string   `json:"quality"`
	Time    string   `json:"time"`
	AgeMS   int64    `json:"age_ms"`
	Unit    string   `json:"unit,omitempty"` // counters only
}

type liveDevice struct {
	Online bool               `json:"online"`
	Tags   map[string]liveTag `json:"tags"`
}

type liveBody struct {
	GeneratedAt string                `json:"generated_at"`
	Devices     map[string]liveDevice `json:"devices"`
}

func (s *Server) handleLive(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.buildBody(time.Now()))
}

// buildBody renders the cache as the /live payload at time now.
func (s *Server) buildBody(now time.Time) liveBody {
	snap := s.cache.Snapshot(now)
	body := liveBody{
		GeneratedAt: now.UTC().Format(time.RFC3339Nano),
		Devices:     make(map[string]liveDevice, len(snap)),
	}
	for dev, entries := range snap {
		d := liveDevice{Online: s.cache.DeviceOnline(dev), Tags: make(map[string]liveTag, len(entries))}
		for key, e := range entries {
			t := liveTag{
				Value:   e.Value,
				Int:     e.Int,
				Lead:    e.Lead,
				Quality: e.Quality.String(),
				Time:    e.Time.UTC().Format(time.RFC3339Nano),
				AgeMS:   now.Sub(e.Time).Milliseconds(),
				Unit:    e.Unit,
			}
			if e.Value != nil && (math.IsNaN(*e.Value) || math.IsInf(*e.Value, 0)) {
				t.Value = nil
			}
			if e.Int != nil {
				str := strconv.FormatInt(*e.Int, 10)
				t.IntStr = &str
			}
			d.Tags[key] = t
		}
		body.Devices[dev] = d
	}
	return body
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
