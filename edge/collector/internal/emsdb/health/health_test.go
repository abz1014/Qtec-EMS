package health

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/metrics"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func newT(c *clock, streams ...string) *Tracker {
	return NewTracker(Options{
		Streams: streams, MaxLag: 15 * time.Minute, ReconcileEnabled: true,
		ReconcileMaxAge: 26 * time.Hour, StartupGrace: 5 * time.Minute, Now: c.now,
	})
}

func TestHealthStates(t *testing.T) {
	c := &clock{time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)}
	tr := newT(c, "sample_1m", "energy_1m")

	// Within the startup grace nothing has synced yet: still healthy.
	require.True(t, tr.Evaluate().OK())

	// After the grace without any sync: unhealthy.
	c.t = c.t.Add(10 * time.Minute)
	rep := tr.Evaluate()
	require.False(t, rep.OK())
	require.Contains(t, rep.Reasons[0], "has not synced since start")

	// Synced and fresh: healthy.
	tr.SetWatermark("sample_1m", c.t.Add(-time.Minute))
	tr.SetWatermark("energy_1m", c.t.Add(-4*time.Minute))
	tr.ReconcileSucceeded(c.t.Add(-time.Hour))
	rep = tr.Evaluate()
	require.True(t, rep.OK(), rep.Reasons)
	require.InDelta(t, 60, *rep.Streams["sample_1m"].LagSeconds, 0.01)

	// One stream lags beyond max_lag: unhealthy, reason names it.
	c.t = c.t.Add(20 * time.Minute)
	tr.SetWatermark("energy_1m", c.t.Add(-time.Minute))
	rep = tr.Evaluate()
	require.False(t, rep.OK())
	require.Len(t, rep.Reasons, 1)
	require.Contains(t, rep.Reasons[0], "stream sample_1m lag")

	// Catch up again: healthy.
	tr.SetWatermark("sample_1m", c.t)
	require.True(t, tr.Evaluate().OK())

	// Stale reconcile (> 26 h): unhealthy.
	c.t = c.t.Add(27 * time.Hour)
	tr.SetWatermark("sample_1m", c.t)
	tr.SetWatermark("energy_1m", c.t)
	rep = tr.Evaluate()
	require.False(t, rep.OK())
	require.Contains(t, rep.Reasons[0], "last successful reconcile")

	tr.ReconcileSucceeded(c.t)
	require.True(t, tr.Evaluate().OK())
}

func TestNoReconcileSinceStart(t *testing.T) {
	c := &clock{time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	tr := newT(c)
	require.True(t, tr.Evaluate().OK())
	c.t = c.t.Add(27 * time.Hour)
	rep := tr.Evaluate()
	require.False(t, rep.OK())
	require.Contains(t, rep.Reasons[0], "no successful reconcile since start")
}

func TestReconcileDisabled(t *testing.T) {
	c := &clock{time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	tr := NewTracker(Options{MaxLag: time.Minute, ReconcileEnabled: false, ReconcileMaxAge: time.Hour, Now: c.now})
	c.t = c.t.Add(100 * time.Hour)
	require.True(t, tr.Evaluate().OK())
}

func TestHealthzHTTP(t *testing.T) {
	c := &clock{time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)}
	tr := newT(c, "sample_1m")
	srv, err := NewServer("127.0.0.1:0", tr, metrics.Registry())
	require.NoError(t, err)

	get := func(method, path string) *httptest.ResponseRecorder {
		rr := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rr, httptest.NewRequest(method, path, nil))
		return rr
	}

	tr.SetWatermark("sample_1m", c.t)
	tr.ReconcileSucceeded(c.t)
	rr := get(http.MethodGet, "/healthz")
	require.Equal(t, http.StatusOK, rr.Code)
	var rep Report
	require.NoError(t, json.Unmarshal(rr.Body.Bytes(), &rep))
	require.Equal(t, "ok", rep.Status)

	c.t = c.t.Add(time.Hour)
	rr = get(http.MethodGet, "/healthz")
	require.Equal(t, http.StatusServiceUnavailable, rr.Code)
	require.Contains(t, rr.Header().Get("Content-Type"), "application/json")
	require.NoError(t, json.Unmarshal(rr.Body.Bytes(), &rep))
	require.Equal(t, "unhealthy", rep.Status)
	require.NotEmpty(t, rep.Reasons)

	require.Equal(t, http.StatusMethodNotAllowed, get(http.MethodPost, "/healthz").Code)
	require.Equal(t, http.StatusNotFound, get(http.MethodGet, "/live").Code)
}

func TestMetricsExposed(t *testing.T) {
	tr := newT(&clock{time.Now()}, "sample_1m")
	tr.SetSourceUp(true)
	tr.SetTargetUp(false)
	tr.SetWatermark("sample_1m", time.Now())
	srv, err := NewServer("127.0.0.1:0", tr, metrics.Registry())
	require.NoError(t, err)
	rr := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	require.Equal(t, http.StatusOK, rr.Code)
	body := rr.Body.String()
	for _, name := range []string{"ems_sync_lag_seconds", "ems_sync_last_success_timestamp", "ems_sync_source_up", "ems_sync_target_up"} {
		require.Contains(t, body, name)
	}
}

func TestServerRejectsNonLoopback(t *testing.T) {
	tr := newT(&clock{time.Now()})
	for _, l := range []string{"0.0.0.0:9109", "192.168.1.5:9109", ":9109", "example.com:9109"} {
		_, err := NewServer(l, tr, metrics.Registry())
		require.Error(t, err, l)
	}
	_, err := NewServer("127.0.0.1:9109", nil, metrics.Registry())
	require.Error(t, err)
}

func TestServerStartShutdown(t *testing.T) {
	tr := newT(&clock{time.Now()})
	srv, err := NewServer("127.0.0.1:0", tr, metrics.Registry())
	require.NoError(t, err)
	require.NoError(t, srv.Start())
	require.Error(t, srv.Start())
	resp, err := http.Get("http://" + srv.Addr() + "/healthz")
	require.NoError(t, err)
	_ = resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	require.NoError(t, srv.Shutdown(ctx))
}
