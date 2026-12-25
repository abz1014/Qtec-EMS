package health

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

type fakeStatus struct{ sched, db, buf bool }

func (f fakeStatus) SchedulerAlive() bool { return f.sched }
func (f fakeStatus) DBUp() bool           { return f.db }
func (f fakeStatus) BufferWritable() bool { return f.buf }

func start(t *testing.T, c *live.Cache, st StatusSource) *Server {
	t.Helper()
	s, err := New("127.0.0.1:0", c, st, metrics.Registry())
	require.NoError(t, err)
	require.NoError(t, s.Start())
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.Shutdown(ctx)
	})
	return s
}

func get(t *testing.T, s *Server, path string) (int, []byte, http.Header) {
	t.Helper()
	resp, err := http.Get("http://" + s.Addr() + path)
	require.NoError(t, err)
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp.StatusCode, b, resp.Header
}

func TestHealthzTruthTable(t *testing.T) {
	for i := 0; i < 8; i++ {
		st := fakeStatus{sched: i&1 != 0, db: i&2 != 0, buf: i&4 != 0}
		s := start(t, live.New(3), st)
		code, body, _ := get(t, s, "/healthz")
		want := st.sched && (st.db || st.buf)
		if want {
			require.Equal(t, 200, code, "%+v", st)
		} else {
			require.Equal(t, 503, code, "%+v", st)
		}
		var b map[string]any
		require.NoError(t, json.Unmarshal(body, &b))
		require.Equal(t, st.sched, b["scheduler"])
		require.Equal(t, st.db, b["db"])
		require.Equal(t, st.buf, b["buffer"])
		if want {
			require.Equal(t, "ok", b["status"])
		} else {
			require.NotEqual(t, "ok", b["status"])
		}
	}
}

func TestLive(t *testing.T) {
	c := live.New(3)
	f := 230.5
	n := int64(9007199254740993) // > 2^53
	lead := true
	old := time.Now().Add(-time.Minute).Truncate(time.Millisecond)
	fresh := time.Now()
	c.Set("m1", "v_an", live.Entry{Value: &f, Quality: model.QualityGood, Time: old, Interval: 2 * time.Second})
	c.Set("m1", "e_act_del", live.Entry{Int: &n, Quality: model.QualityGood, Time: fresh, Interval: time.Hour, Unit: "Wh"})
	c.Set("m1", "pf_total_lead", live.Entry{Lead: &lead, Quality: model.QualityGood, Time: fresh, Interval: time.Hour})
	c.Set("m2", "v_an", live.Entry{Value: &f, Quality: model.QualityGood, Time: fresh, Interval: time.Hour})
	c.SetDeviceComm("m2", model.QualityCommFail, time.Now())

	s := start(t, c, fakeStatus{true, true, true})
	code, body, hdr := get(t, s, "/live")
	require.Equal(t, 200, code)
	require.Equal(t, "application/json", hdr.Get("Content-Type"))
	require.Empty(t, hdr.Get("Access-Control-Allow-Origin"))

	var out struct {
		GeneratedAt string `json:"generated_at"`
		Devices     map[string]struct {
			Online bool `json:"online"`
			Tags   map[string]struct {
				Value   *float64 `json:"value"`
				Int     *int64   `json:"int"`
				IntStr  *string  `json:"int_str"`
				Lead    *bool    `json:"lead"`
				Quality string   `json:"quality"`
				Time    string   `json:"time"`
				AgeMS   int64    `json:"age_ms"`
			} `json:"tags"`
		} `json:"devices"`
	}
	require.NoError(t, json.Unmarshal(body, &out))
	_, err := time.Parse(time.RFC3339Nano, out.GeneratedAt)
	require.NoError(t, err)
	require.True(t, strings.HasSuffix(out.GeneratedAt, "Z"))

	m1 := out.Devices["m1"]
	require.True(t, m1.Online)
	v := m1.Tags["v_an"]
	require.Equal(t, "stale", v.Quality) // computed at request time
	require.Equal(t, 230.5, *v.Value)
	require.GreaterOrEqual(t, v.AgeMS, int64(59000))
	require.Equal(t, old.UTC().Format(time.RFC3339Nano), v.Time)
	require.Nil(t, v.Int)

	e := m1.Tags["e_act_del"]
	require.Equal(t, "good", e.Quality)
	require.Equal(t, "9007199254740993", *e.IntStr)
	require.Contains(t, string(body), `"unit":"Wh"`) // counters only
	require.Equal(t, 1, strings.Count(string(body), `"unit"`))
	require.Nil(t, e.Value)
	require.True(t, *m1.Tags["pf_total_lead"].Lead)

	m2 := out.Devices["m2"]
	require.False(t, m2.Online)
	cf := m2.Tags["v_an"]
	require.Equal(t, "comm_fail", cf.Quality)
	require.Nil(t, cf.Value)
	require.Nil(t, cf.IntStr)
	require.Contains(t, string(body), `"value":null`)
}

func TestMetrics(t *testing.T) {
	metrics.BufferRows.WithLabelValues("sample").Set(3)
	s := start(t, live.New(3), fakeStatus{true, true, true})
	code, body, _ := get(t, s, "/metrics")
	require.Equal(t, 200, code)
	require.Contains(t, string(body), "ems_buffer_rows")
}

func TestNewLoopbackOnly(t *testing.T) {
	c := live.New(3)
	st := fakeStatus{}
	for _, a := range []string{"0.0.0.0:9108", "192.168.1.5:9108", ":9108", "example.com:9108", "[::]:9108", "nonsense", "127.0.0.1"} {
		_, err := New(a, c, st, metrics.Registry())
		require.Error(t, err, a)
	}
	for _, a := range []string{"127.0.0.1:0", "localhost:0", "127.1.2.3:0"} {
		_, err := New(a, c, st, metrics.Registry())
		require.NoError(t, err, a)
	}
	if ln, err := net.Listen("tcp", "[::1]:0"); err == nil {
		_ = ln.Close()
		s, err := New("[::1]:0", c, st, metrics.Registry())
		require.NoError(t, err)
		require.NoError(t, s.Start())
		code, _, _ := get(t, s, "/healthz")
		require.Equal(t, 503, code)
		require.NoError(t, s.Shutdown(context.Background()))
	} else {
		_, err := New("[::1]:0", c, st, metrics.Registry())
		require.NoError(t, err)
		t.Log("IPv6 unavailable; skipped ::1 bind")
	}
}

func TestMethodNotAllowed(t *testing.T) {
	s := start(t, live.New(3), fakeStatus{true, true, true})
	for _, p := range []string{"/healthz", "/metrics", "/live"} {
		resp, err := http.Post("http://"+s.Addr()+p, "text/plain", strings.NewReader("x"))
		require.NoError(t, err)
		_ = resp.Body.Close()
		require.Equal(t, 405, resp.StatusCode, p)
	}
}

func TestShutdown(t *testing.T) {
	s, err := New("127.0.0.1:0", live.New(3), fakeStatus{true, true, true}, metrics.Registry())
	require.NoError(t, err)
	require.NoError(t, s.Shutdown(context.Background())) // before Start: no-op
	require.NoError(t, s.Start())
	addr := s.Addr()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	require.NoError(t, s.Shutdown(ctx))
	_, err = net.DialTimeout("tcp", addr, 200*time.Millisecond)
	require.Error(t, err)
}
