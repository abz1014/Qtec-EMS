// Package health tracks the replication state of emsdb and serves /healthz
// and /metrics on a loopback address.
package health

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
)

// Options configure a Tracker.
type Options struct {
	// Streams are the enabled streams whose lag counts.
	Streams []string
	// MaxLag is the largest tolerated lag of any stream.
	MaxLag time.Duration
	// ReconcileEnabled turns the reconcile freshness check on.
	ReconcileEnabled bool
	// ReconcileMaxAge is how old the last successful reconcile may be.
	ReconcileMaxAge time.Duration
	// StartupGrace is how long after start a stream may still be unsynced.
	StartupGrace time.Duration
	// Now is the clock (tests); defaults to time.Now.
	Now func() time.Time
}

// Tracker holds the state /healthz is computed from. It is safe for
// concurrent use.
type Tracker struct {
	opts    Options
	started time.Time

	mu          sync.Mutex
	watermark   map[string]time.Time // data freshness: everything before this is copied
	lastError   map[string]string
	reconcileOK time.Time
	sourceUp    bool
	targetUp    bool
}

// NewTracker builds a tracker; the start time is taken from opts.Now.
func NewTracker(opts Options) *Tracker {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Tracker{
		opts: opts, started: opts.Now(),
		watermark: map[string]time.Time{}, lastError: map[string]string{},
	}
}

// SetWatermark records that stream is copied up to wm (source clock). It also
// updates the lag and last-success metrics.
func (t *Tracker) SetWatermark(stream string, wm time.Time) {
	now := t.opts.Now()
	t.mu.Lock()
	t.watermark[stream] = wm
	delete(t.lastError, stream)
	t.mu.Unlock()
	metrics.SyncLag.WithLabelValues(stream).Set(now.Sub(wm).Seconds())
	metrics.SyncLastSuccess.WithLabelValues(stream).Set(float64(now.Unix()))
}

// SetError records the latest error text of a stream (already scrubbed).
func (t *Tracker) SetError(stream, msg string) {
	t.mu.Lock()
	t.lastError[stream] = msg
	t.mu.Unlock()
}

// ReconcileSucceeded records a successful reconcile run.
func (t *Tracker) ReconcileSucceeded(at time.Time) {
	t.mu.Lock()
	t.reconcileOK = at
	t.mu.Unlock()
}

// SetSourceUp and SetTargetUp record connectivity and the *_up metrics.
func (t *Tracker) SetSourceUp(up bool) {
	t.mu.Lock()
	t.sourceUp = up
	t.mu.Unlock()
	metrics.SourceUp.Set(b2f(up))
}

// SetTargetUp records target connectivity.
func (t *Tracker) SetTargetUp(up bool) {
	t.mu.Lock()
	t.targetUp = up
	t.mu.Unlock()
	metrics.TargetUp.Set(b2f(up))
}

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// StreamReport is one stream in the healthz body.
type StreamReport struct {
	LagSeconds *float64 `json:"lag_seconds,omitempty"`
	Synced     bool     `json:"synced"`
	LastError  string   `json:"last_error,omitempty"`
}

// Report is the /healthz body.
type Report struct {
	Status          string                  `json:"status"` // ok | unhealthy
	Reasons         []string                `json:"reasons,omitempty"`
	SourceUp        bool                    `json:"source_up"`
	TargetUp        bool                    `json:"target_up"`
	Streams         map[string]StreamReport `json:"streams"`
	LastReconcileOK *time.Time              `json:"last_reconcile_ok,omitempty"`
}

// OK reports whether the status is ok.
func (r Report) OK() bool { return r.Status == "ok" }

// Evaluate computes the current report: unhealthy when the lag of any
// enabled stream exceeds MaxLag (or it never synced after the startup grace)
// or the last successful reconcile is older than ReconcileMaxAge.
func (t *Tracker) Evaluate() Report {
	now := t.opts.Now()
	t.mu.Lock()
	defer t.mu.Unlock()

	rep := Report{Streams: map[string]StreamReport{}, SourceUp: t.sourceUp, TargetUp: t.targetUp}
	streams := append([]string(nil), t.opts.Streams...)
	sort.Strings(streams)
	inGrace := now.Sub(t.started) < t.opts.StartupGrace
	for _, s := range streams {
		sr := StreamReport{LastError: t.lastError[s]}
		wm, ok := t.watermark[s]
		switch {
		case ok:
			lag := now.Sub(wm)
			secs := lag.Seconds()
			sr.LagSeconds, sr.Synced = &secs, true
			if lag > t.opts.MaxLag {
				rep.Reasons = append(rep.Reasons, fmt.Sprintf("stream %s lag %s exceeds max_lag %s", s, lag.Round(time.Second), t.opts.MaxLag))
			}
		case !inGrace:
			rep.Reasons = append(rep.Reasons, fmt.Sprintf("stream %s has not synced since start", s))
		}
		rep.Streams[s] = sr
	}
	if t.opts.ReconcileEnabled {
		if !t.reconcileOK.IsZero() {
			ok := t.reconcileOK
			rep.LastReconcileOK = &ok
		}
		switch {
		case !t.reconcileOK.IsZero() && now.Sub(t.reconcileOK) > t.opts.ReconcileMaxAge:
			rep.Reasons = append(rep.Reasons, fmt.Sprintf("last successful reconcile %s ago exceeds %s", now.Sub(t.reconcileOK).Round(time.Second), t.opts.ReconcileMaxAge))
		case t.reconcileOK.IsZero() && now.Sub(t.started) > t.opts.ReconcileMaxAge:
			rep.Reasons = append(rep.Reasons, fmt.Sprintf("no successful reconcile since start (%s ago)", now.Sub(t.started).Round(time.Second)))
		}
	}
	rep.Status = "ok"
	if len(rep.Reasons) > 0 {
		rep.Status = "unhealthy"
	}
	return rep
}

// Server is the loopback-only HTTP server.
type Server struct {
	listen  string
	tracker *Tracker
	srv     *http.Server
	ln      net.Listener
	done    chan error
}

// NewServer validates the listen address (must be loopback) and builds the server.
func NewServer(listen string, tracker *Tracker, reg *prometheus.Registry) (*Server, error) {
	if err := config.CheckLoopbackAddr(listen); err != nil {
		return nil, fmt.Errorf("health: %w", err)
	}
	if tracker == nil || reg == nil {
		return nil, errors.New("health: tracker and registry are required")
	}
	s := &Server{listen: listen, tracker: tracker}
	mux := http.NewServeMux()
	mux.Handle("/healthz", getOnly(http.HandlerFunc(s.handleHealthz)))
	mux.Handle("/metrics", getOnly(promhttp.HandlerFor(reg, promhttp.HandlerOpts{})))
	s.srv = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	return s, nil
}

// Handler returns the HTTP handler (for tests).
func (s *Server) Handler() http.Handler { return s.srv.Handler }

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	rep := s.tracker.Evaluate()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if rep.OK() {
		w.WriteHeader(http.StatusOK)
	} else {
		w.WriteHeader(http.StatusServiceUnavailable)
	}
	_ = json.NewEncoder(w).Encode(rep)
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
	err := s.srv.Shutdown(ctx)
	if serveErr := <-s.done; err == nil {
		err = serveErr
	}
	return err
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
