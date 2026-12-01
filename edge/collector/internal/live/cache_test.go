package live

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func f(v float64) *float64 { return &v }

func TestStale(t *testing.T) {
	c := New(0)
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	c.Set("d", "good", Entry{Value: f(1), Quality: model.QualityGood, Time: t0, Interval: 2 * time.Second})
	c.Set("d", "bad", Entry{Quality: model.QualityBadValue, Time: t0, Interval: 2 * time.Second})
	c.Set("d", "cf", Entry{Quality: model.QualityCommFail, Time: t0, Interval: 2 * time.Second})

	e, ok := c.Get("d", "good", t0.Add(6*time.Second))
	require.True(t, ok)
	require.Equal(t, model.QualityGood, e.Quality)
	e, _ = c.Get("d", "good", t0.Add(6*time.Second+1))
	require.Equal(t, model.QualityStale, e.Quality)
	require.Equal(t, 1.0, *e.Value)

	// stored entry unchanged
	require.Equal(t, model.QualityStale, c.Snapshot(t0.Add(time.Hour))["d"]["good"].Quality)
	e, _ = c.Get("d", "good", t0)
	require.Equal(t, model.QualityGood, e.Quality)

	for _, k := range []string{"bad", "cf"} {
		e, _ = c.Get("d", k, t0.Add(time.Hour))
		require.NotEqual(t, model.QualityStale, e.Quality, k)
	}
	_, ok = c.Get("d", "nope", t0)
	require.False(t, ok)
	_, ok = c.Get("nodev", "x", t0)
	require.False(t, ok)
}

func TestSetDeviceComm(t *testing.T) {
	c := New(3)
	t0 := time.Now()
	n := int64(5)
	b := true
	c.Set("a", "x", Entry{Value: f(1), Int: &n, Lead: &b, Quality: model.QualityGood, Time: t0, Interval: time.Second})
	c.Set("b", "x", Entry{Value: f(2), Quality: model.QualityGood, Time: t0, Interval: time.Second})
	require.True(t, c.DeviceOnline("a"))
	require.False(t, c.DeviceOnline("zzz"))

	c.SetDeviceComm("a", model.QualityCommFail, t0.Add(time.Second))
	ea, _ := c.Get("a", "x", t0)
	require.Nil(t, ea.Value)
	require.Nil(t, ea.Int)
	require.Nil(t, ea.Lead)
	require.Equal(t, model.QualityCommFail, ea.Quality)
	require.Equal(t, t0, ea.Time)
	require.False(t, c.DeviceOnline("a"))

	eb, _ := c.Get("b", "x", t0)
	require.Equal(t, 2.0, *eb.Value)
	require.Equal(t, model.QualityGood, eb.Quality)
	require.True(t, c.DeviceOnline("b"))

	c.Set("a", "x", Entry{Value: f(3), Quality: model.QualityGood, Time: t0})
	require.True(t, c.DeviceOnline("a"))
	require.Equal(t, []string{"a", "b"}, c.Devices())
}

func TestDeepCopy(t *testing.T) {
	c := New(3)
	v := 1.0
	c.Set("d", "k", Entry{Value: &v, Quality: model.QualityGood, Time: time.Now()})
	v = 99
	s := c.Snapshot(time.Now())
	require.Equal(t, 1.0, *s["d"]["k"].Value)
	*s["d"]["k"].Value = 7
	e, _ := c.Get("d", "k", time.Now())
	require.Equal(t, 1.0, *e.Value)
}

func TestConcurrent(t *testing.T) {
	c := New(3)
	var wg sync.WaitGroup
	for w := 0; w < 8; w++ {
		wg.Add(2)
		go func(w int) {
			defer wg.Done()
			dev := fmt.Sprintf("d%d", w%3)
			for i := 0; i < 500; i++ {
				v := float64(i)
				c.Set(dev, fmt.Sprintf("k%d", i%5), Entry{Value: &v, Quality: model.QualityGood, Time: time.Now(), Interval: time.Second})
				if i%100 == 0 {
					c.SetDeviceComm(dev, model.QualityCommFail, time.Now())
				}
			}
		}(w)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < 500; i++ {
				c.Snapshot(time.Now())
				c.Get("d0", "k1", time.Now())
				c.DeviceOnline("d1")
				c.Devices()
			}
		}(w)
	}
	wg.Wait()
}

func TestObserver(t *testing.T) {
	c := New(3)
	// nil observer: no panic.
	c.Set("a", "x", Entry{Value: f(1), Quality: model.QualityGood, Time: time.Now()})
	c.SetDeviceComm("a", model.QualityCommFail, time.Now())

	type call struct {
		dev, key string
		e        Entry
	}
	var mu sync.Mutex
	var calls []call
	c.SetObserver(func(dev, key string, e Entry) {
		// the lock must not be held: reading the cache must not deadlock.
		c.DeviceOnline(dev)
		mu.Lock()
		calls = append(calls, call{dev, key, e})
		mu.Unlock()
	})
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	c.Set("a", "x", Entry{Value: f(1), Quality: model.QualityGood, Time: t0})
	c.Set("a", "y", Entry{Value: f(2), Quality: model.QualityGood, Time: t0})
	require.Len(t, calls, 1+1)
	require.Equal(t, "x", calls[0].key)
	require.Equal(t, 1.0, *calls[0].e.Value)
	*calls[0].e.Value = 99 // observer copy is private
	e, _ := c.Get("a", "x", t0)
	require.Equal(t, 1.0, *e.Value)

	at := t0.Add(5 * time.Second)
	c.SetDeviceComm("a", model.QualityCommFail, at)
	require.Len(t, calls, 4)
	for _, cl := range calls[2:] {
		require.Equal(t, "a", cl.dev)
		require.Equal(t, model.QualityCommFail, cl.e.Quality)
		require.Nil(t, cl.e.Value)
		require.Equal(t, at, cl.e.Time)
	}
	e, _ = c.Get("a", "x", t0)
	require.Equal(t, t0, e.Time)

	c.SetObserver(nil)
	c.Set("a", "x", Entry{Value: f(1), Quality: model.QualityGood, Time: t0})
	c.SetDeviceComm("a", model.QualityCommFail, at)
	require.Len(t, calls, 4)
}
