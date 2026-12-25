package health

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

type sseClient struct {
	resp  *http.Response
	lines chan string
}

func startStream(t *testing.T, s *Server) (*sseClient, int) {
	t.Helper()
	resp, err := http.Get("http://" + s.Addr() + "/live/stream")
	require.NoError(t, err)
	c := &sseClient{resp: resp, lines: make(chan string, 256)}
	t.Cleanup(func() { _ = resp.Body.Close() })
	if resp.StatusCode == http.StatusOK {
		go func() {
			sc := bufio.NewScanner(resp.Body)
			for sc.Scan() {
				c.lines <- sc.Text()
			}
			close(c.lines)
		}()
	}
	return c, resp.StatusCode
}

// next returns the next event (name, data) or a comment as ("", ": ...").
func (c *sseClient) next(t *testing.T) (string, string) {
	t.Helper()
	var name, data string
	timeout := time.After(3 * time.Second)
	for {
		select {
		case l, ok := <-c.lines:
			if !ok {
				return "EOF", ""
			}
			switch {
			case l == "":
				if name != "" {
					return name, data
				}
			case strings.HasPrefix(l, ": "):
				return "", l
			case strings.HasPrefix(l, "event: "):
				name = strings.TrimPrefix(l, "event: ")
			case strings.HasPrefix(l, "data: "):
				data = strings.TrimPrefix(l, "data: ")
			}
		case <-timeout:
			t.Fatal("timeout waiting for SSE event")
		}
	}
}

func newStreamServer(t *testing.T, c *live.Cache) *Server {
	t.Helper()
	s, err := New("127.0.0.1:0", c, fakeStatus{true, true, true}, metrics.Registry())
	require.NoError(t, err)
	s.SetStreamInterval(20 * time.Millisecond)
	s.SetPingInterval(time.Hour)
	require.NoError(t, s.Start())
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.Shutdown(ctx)
	})
	return s
}

func f64(v float64) *float64 { return &v }

func TestStreamSnapshotThenDelta(t *testing.T) {
	c := live.New(3)
	c.Set("m1", "a", live.Entry{Value: f64(1), Quality: model.QualityGood, Time: time.Now(), Interval: time.Hour})
	c.Set("m1", "b", live.Entry{Value: f64(2), Quality: model.QualityGood, Time: time.Now(), Interval: time.Hour})
	s := newStreamServer(t, c)
	cl, code := startStream(t, s)
	require.Equal(t, 200, code)
	require.Equal(t, "text/event-stream", cl.resp.Header.Get("Content-Type"))
	require.Equal(t, "no-store", cl.resp.Header.Get("Cache-Control"))
	require.Equal(t, "no", cl.resp.Header.Get("X-Accel-Buffering"))

	name, data := cl.next(t)
	require.Equal(t, "snapshot", name)
	var snap liveBody
	require.NoError(t, json.Unmarshal([]byte(data), &snap))
	require.Len(t, snap.Devices["m1"].Tags, 2)

	c.Set("m1", "a", live.Entry{Value: f64(5), Quality: model.QualityGood, Time: time.Now(), Interval: time.Hour})
	name, data = cl.next(t)
	require.Equal(t, "delta", name)
	var d liveBody
	require.NoError(t, json.Unmarshal([]byte(data), &d))
	require.Len(t, d.Devices["m1"].Tags, 1)
	require.Equal(t, 5.0, *d.Devices["m1"].Tags["a"].Value)
	require.True(t, d.Devices["m1"].Online)
}

func TestStreamStaleDelta(t *testing.T) {
	c := live.New(3)
	set := func(interval time.Duration) {
		c.Set("m1", "a", live.Entry{Value: f64(1), Quality: model.QualityGood, Time: time.Now(), Interval: interval})
	}
	set(time.Hour) // cannot go stale while the client connects
	s := newStreamServer(t, c)
	cl, _ := startStream(t, s)
	name, data := cl.next(t)
	require.Equal(t, "snapshot", name)
	require.Contains(t, data, `"quality":"good"`)
	set(30 * time.Millisecond) // stale after 3 intervals
	// The new reading may be sent as a good delta first.
	for deadline := time.Now().Add(10 * time.Second); ; {
		name, data = cl.next(t)
		require.Equal(t, "delta", name)
		if strings.Contains(data, `"quality":"stale"`) {
			return
		}
		require.True(t, time.Now().Before(deadline), "no stale delta: %s", data)
	}
}

func TestStreamPing(t *testing.T) {
	s := newStreamServer(t, live.New(3))
	s.pingInterval = 30 * time.Millisecond // set before any client connects
	cl, _ := startStream(t, s)
	require.Equal(t, "snapshot", func() string { n, _ := cl.next(t); return n }())
	n, l := cl.next(t)
	require.Equal(t, "", n)
	require.Equal(t, ": ping", l)
}

func TestStreamMaxClientsAndSlotRelease(t *testing.T) {
	s := newStreamServer(t, live.New(3))
	var clients []*sseClient
	for i := 0; i < MaxStreamClients; i++ {
		cl, code := startStream(t, s)
		require.Equal(t, 200, code)
		cl.next(t)
		clients = append(clients, cl)
	}
	_, code := startStream(t, s)
	require.Equal(t, 503, code)

	require.NoError(t, clients[0].resp.Body.Close())
	require.Eventually(t, func() bool {
		cl, code := startStream(t, s)
		if code == 200 {
			cl.next(t)
		}
		return code == 200
	}, 3*time.Second, 20*time.Millisecond)
}

func TestStreamShutdownEndsStreams(t *testing.T) {
	s := newStreamServer(t, live.New(3))
	cl, _ := startStream(t, s)
	cl.next(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	require.NoError(t, s.Shutdown(ctx))
	name, _ := cl.next(t)
	require.Equal(t, "EOF", name)
}

func TestStreamMethodNotAllowed(t *testing.T) {
	s := newStreamServer(t, live.New(3))
	resp, err := http.Post("http://"+s.Addr()+"/live/stream", "text/plain", nil)
	require.NoError(t, err)
	_ = resp.Body.Close()
	require.Equal(t, 405, resp.StatusCode)
}
