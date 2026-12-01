package health

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const (
	// DefaultStreamInterval is how often /live/stream diffs the cache.
	DefaultStreamInterval = time.Second
	// DefaultPingInterval is the SSE keep-alive comment period.
	DefaultPingInterval = 15 * time.Second
	// MaxStreamClients is the maximum number of concurrent /live/stream clients.
	MaxStreamClients = 8

	streamWriteTimeout = 10 * time.Second
)

// SetStreamInterval sets the /live/stream diff interval. Call before Start.
func (s *Server) SetStreamInterval(d time.Duration) {
	if d > 0 {
		s.streamInterval = d
	}
}

// SetPingInterval sets the /live/stream keep-alive interval. Call before Start.
func (s *Server) SetPingInterval(d time.Duration) {
	if d > 0 {
		s.pingInterval = d
	}
}

// tagState is the diffed part of a tag (everything but age_ms).
type tagState struct {
	value   *float64
	int     *int64
	lead    *bool
	quality string
	time    string
}

func eqPtr[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func stateOf(t liveTag) tagState {
	return tagState{t.Value, t.Int, t.Lead, t.Quality, t.Time}
}

func (a tagState) equal(b tagState) bool {
	return a.quality == b.quality && a.time == b.time &&
		eqPtr(a.value, b.value) && eqPtr(a.int, b.int) && eqPtr(a.lead, b.lead)
}

type lastSent struct {
	online bool
	tags   map[string]tagState
}

// diff returns the changed part of cur versus last and updates last.
func diff(last map[string]*lastSent, cur liveBody) (liveBody, bool) {
	out := liveBody{GeneratedAt: cur.GeneratedAt, Devices: map[string]liveDevice{}}
	for dev, d := range cur.Devices {
		prev := last[dev]
		if prev == nil {
			prev = &lastSent{tags: map[string]tagState{}}
			last[dev] = prev
			// New device: report it even if it has no tags and is offline.
			out.Devices[dev] = liveDevice{Online: d.Online, Tags: map[string]liveTag{}}
		}
		od, changed := out.Devices[dev], prev.online != d.Online
		if changed {
			od = liveDevice{Online: d.Online, Tags: map[string]liveTag{}}
		}
		for key, t := range d.Tags {
			st := stateOf(t)
			if p, ok := prev.tags[key]; ok && p.equal(st) {
				continue
			}
			prev.tags[key] = st
			if od.Tags == nil {
				od = liveDevice{Online: d.Online, Tags: map[string]liveTag{}}
			}
			od.Tags[key] = t
			changed = true
		}
		prev.online = d.Online
		if _, isNew := out.Devices[dev]; changed || isNew {
			out.Devices[dev] = od
		}
	}
	return out, len(out.Devices) > 0
}

func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	select {
	case s.streamSlots <- struct{}{}:
		defer func() { <-s.streamSlots }()
	default:
		http.Error(w, "too many streams", http.StatusServiceUnavailable)
		return
	}
	select {
	case <-s.closing:
		http.Error(w, "shutting down", http.StatusServiceUnavailable)
		return
	default:
	}

	rc := http.NewResponseController(w)
	// The server-wide ReadTimeout would otherwise cancel the request context.
	_ = rc.SetReadDeadline(time.Time{})
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	send := func(format string, args ...any) bool {
		_ = rc.SetWriteDeadline(time.Now().Add(streamWriteTimeout))
		if _, err := fmt.Fprintf(w, format, args...); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	sendEvent := func(name string, v liveBody) bool {
		b, err := json.Marshal(v)
		if err != nil {
			return false
		}
		return send("event: %s\ndata: %s\n\n", name, b)
	}

	last := map[string]*lastSent{}
	first := s.buildBody(time.Now())
	diff(last, first) // seed last-sent state
	if !sendEvent("snapshot", first) {
		return
	}

	tick := time.NewTicker(s.streamInterval)
	defer tick.Stop()
	ping := time.NewTicker(s.pingInterval)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.closing:
			return
		case <-tick.C:
			if d, ok := diff(last, s.buildBody(time.Now())); ok && !sendEvent("delta", d) {
				return
			}
		case <-ping.C:
			if !send(": ping\n\n") {
				return
			}
		}
	}
}
