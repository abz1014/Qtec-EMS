package poller

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/live"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// processCounter runs one good slow read of a single counter tag through the
// real registry and poller and returns the stored row and the live entry.
func processCounter(t *testing.T, tag config.Tag, words []uint16) (model.CounterReading, live.Entry) {
	t.Helper()
	tag.Key, tag.Block, tag.Addr, tag.Counter = "e", "energy", 100, true
	cfg := &config.Config{
		Connections: []config.Connection{{ID: "c1"}},
		Devices:     []config.Device{{ID: "d1", Connection: "c1", UnitID: 1, Template: "t", Enabled: true}},
		Templates: map[string]*config.Template{"t": {
			Template: "t", Addressing: config.ZeroBased, WordOrder: model.BigEndian,
			Blocks: []config.Block{{Name: "energy", Function: 3, Start: 100, Count: 4, Rate: config.RateSlow}},
			Tags:   []config.Tag{tag},
		}},
	}
	reg, err := registry.Build(cfg)
	require.NoError(t, err)
	cache := live.New(100)
	w := NewWorker(reg.Connections[0], &fakeReader{}, cache, quality.NewCounterTracker(), &recSink{}, testCfg(), nil)
	dev := reg.Connections[0].Devices[0]
	now := model.Now()
	regs := make([]uint16, 4)
	valid := []bool{true, true, true, true}
	copy(regs, words)
	b := w.processRead(dev, dev.Blocks[0], BlockData{Words: regs, Valid: valid, Time: now}, Outcome{}, time.Second)
	require.Len(t, b.Counters, 1)
	e, ok := cache.Get("d1", "e", now)
	require.True(t, ok)
	return b.Counters[0], e
}

func TestNarrowCountersAreStored(t *testing.T) {
	for _, c := range []struct {
		typ   model.DataType
		words []uint16
		want  int64
	}{
		{model.Int16, []uint16{1234}, 1234},
		{model.Uint16, []uint16{65000}, 65000},
		{model.Int32, []uint16{1, 0}, 65536},
		{model.Uint32, []uint16{0xFFFF, 0xFFFE}, 4294967294},
		{model.Int64, []uint16{0, 0, 0, 7}, 7},
	} {
		row, e := processCounter(t, config.Tag{Type: c.typ, Unit: "Wh"}, c.words)
		assert.Equal(t, model.QualityGood, row.Quality, c.typ)
		if assert.NotNil(t, row.Value, c.typ) {
			assert.Equal(t, c.want, *row.Value, c.typ)
		}
		if assert.NotNil(t, e.Int, c.typ) {
			assert.Equal(t, c.want, *e.Int, c.typ)
		}
	}
}

func TestCounterStoredAndLiveInWholeWh(t *testing.T) {
	for _, c := range []struct {
		tag   config.Tag
		words []uint16
		want  int64
	}{
		{config.Tag{Type: model.Uint32, Unit: "kWh"}, []uint16{0, 12345}, 12345000},
		{config.Tag{Type: model.Int32, Unit: "kWh"}, []uint16{0xFFFF, 0xFFFE}, -2000},
		{config.Tag{Type: model.Uint32, Unit: "kWh", Scale: 0.1}, []uint16{1, 0xE240}, 12345600}, // raw 123456
		{config.Tag{Type: model.Int64, Unit: "MWh", Scale: 0.001}, []uint16{0, 0, 0, 7}, 7000},
		{config.Tag{Type: model.Int64, Unit: "Wh"}, []uint16{0, 1, 0, 0}, 4294967296},
	} {
		row, e := processCounter(t, c.tag, c.words)
		require.NotNil(t, row.Value, c.tag.Unit)
		assert.Equal(t, c.want, *row.Value)
		require.NotNil(t, e.Int)
		require.NotNil(t, e.Value)
		assert.Equal(t, c.want, *e.Int)
		assert.Equal(t, float64(c.want), *e.Value)
		assert.Contains(t, []string{"Wh", "VARh", "VAh"}, e.Unit) // travels with the live value
	}
}
