package poller

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/rtubridge"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

const retries = 2

type fixture struct {
	sim    *simserver.Server
	bridge *rtubridge.Bridge // nil for modbus_tcp
	dev    *registry.Device
	blk    *registry.Block
	br     *BlockReader
}

func newFixture(t *testing.T) *fixture { return newFixtureVia(t, "modbus_tcp") }

// newFixtureVia builds the fixture with the given transport; "modbus_rtu_over_tcp"
// goes through an RTU bridge in front of the simulator (see fixture.bridge).
func newFixtureVia(t *testing.T, typ string) *fixture {
	t.Helper()
	cfg, err := config.Load("../../config/site.dev.yaml")
	require.NoError(t, err)
	reg, err := registry.Build(cfg)
	require.NoError(t, err)
	dev := reg.Connections[0].Devices[0]
	var blk *registry.Block
	for _, b := range dev.Blocks {
		if b.Name == "basic" {
			blk = b
		}
	}
	require.NotNil(t, blk)

	sim, err := simserver.Start("127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(sim.Stop)
	simserver.LoadPM5500Defaults(sim, dev.UnitID)
	sim.SetSilentDuration(300 * time.Millisecond)

	addr := sim.Addr()
	var bridge *rtubridge.Bridge
	if typ == "modbus_rtu_over_tcp" {
		bridge, err = rtubridge.Start("127.0.0.1:0", addr)
		require.NoError(t, err)
		t.Cleanup(bridge.Close)
		addr = bridge.Addr()
	}
	i := strings.LastIndex(addr, ":")
	port, _ := strconv.Atoi(addr[i+1:])
	r, err := driver.New(driver.Options{Type: typ, Host: addr[:i], Port: port, Timeout: 100 * time.Millisecond})
	require.NoError(t, err)
	t.Cleanup(func() { _ = r.Close() })
	return &fixture{sim: sim, bridge: bridge, dev: dev, blk: blk, br: NewBlockReader(r, retries, nil, "c1")}
}

func (f *fixture) tag(key string) registry.TagRef {
	for _, tr := range f.blk.Tags {
		if tr.Key == key {
			return tr
		}
	}
	panic("no tag " + key)
}

func (f *fixture) tagValid(d BlockData, key string) bool {
	tr := f.tag(key)
	for i := 0; i < int(tr.Words); i++ {
		if !d.Valid[int(tr.Offset)+i] {
			return false
		}
	}
	return true
}

func (f *fixture) allTagsValid(t *testing.T, d BlockData, except ...string) {
	t.Helper()
	skip := map[string]bool{}
	for _, e := range except {
		skip[e] = true
	}
	for _, tr := range f.blk.Tags {
		if skip[tr.Key] {
			assert.False(t, f.tagValid(d, tr.Key), tr.Key)
		} else {
			assert.True(t, f.tagValid(d, tr.Key), tr.Key)
		}
	}
}

func TestWholeBlock(t *testing.T) {
	f := newFixture(t)
	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.False(t, out.CommFail)
	assert.NoError(t, out.Err)
	assert.Equal(t, 1, out.Attempts)
	assert.Nil(t, out.SplitEvent)
	assert.Len(t, d.Words, int(f.blk.Count))
	assert.Len(t, d.Valid, int(f.blk.Count))
	assert.Len(t, f.sim.Requests(), 1)
	f.allTagsValid(t, d)
	fr := f.tag("freq")
	assert.Equal(t, uint16(0x4248), d.Words[fr.Offset]) // float32 50.0 = 0x42480000
	assert.Equal(t, uint16(0), d.Words[fr.Offset+1])
	assert.WithinDuration(t, time.Now(), d.Time, 2*time.Second)
	assert.Equal(t, time.UTC, d.Time.Location())
	assert.Equal(t, d.Time, d.Time.Truncate(time.Millisecond))
}

func TestSplitAndCache(t *testing.T) {
	f := newFixture(t)
	u := f.dev.UnitID
	f.sim.RejectRange(u, 3034, 3035)
	f.sim.RejectRange(u, 3094, 3109)

	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	assert.False(t, out.CommFail)
	f.allTagsValid(t, d)
	assert.Empty(t, out.ConfigErrorTags)
	reqs := f.sim.Requests()
	// Whole block + 8 sub-reads. Two bad gaps among 20 need >= ~8 probes
	// information-theoretically, so the plan's "<= 6" is not reachable blind.
	assert.LessOrEqual(t, len(reqs), 9)
	require.NotNil(t, out.SplitEvent)
	assert.Equal(t, model.EventBlockSplit, out.SplitEvent.Kind)
	require.NotNil(t, out.SplitEvent.DeviceID)
	assert.Equal(t, f.dev.ID, *out.SplitEvent.DeviceID)
	assert.Equal(t, "basic", out.SplitEvent.Detail["block"])
	spans := out.SplitEvent.Detail["spans"].([][]int)
	assert.GreaterOrEqual(t, len(spans), 2)
	assert.Equal(t, 3000, spans[0][0])
	// Values at tag registers match the simulator.
	assert.Equal(t, uint16(0x4120), d.Words[f.tag("i_a").Offset])

	f.sim.ResetRequests()
	d2, out2 := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out2.Err)
	assert.Nil(t, out2.SplitEvent)
	assert.Len(t, f.sim.Requests(), len(spans))
	assert.Equal(t, len(spans), out2.Attempts)
	f.allTagsValid(t, d2)
}

func TestSingleTagConfigError(t *testing.T) {
	f := newFixture(t)
	f.sim.RejectRange(f.dev.UnitID, 3110, 3111)
	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	assert.Equal(t, []string{"freq"}, out.ConfigErrorTags)
	require.NotNil(t, out.SplitEvent)
	f.allTagsValid(t, d, "freq")

	_, out2 := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.Equal(t, []string{"freq"}, out2.ConfigErrorTags)
	assert.Nil(t, out2.SplitEvent)
}

func TestSilentRetries(t *testing.T) {
	f := newFixture(t)
	f.sim.SetUnitMode(f.dev.UnitID, simserver.Silent)
	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.True(t, out.CommFail)
	assert.Equal(t, "timeout", out.Reason)
	assert.Equal(t, retries+1, out.Attempts)
	assert.True(t, errors.Is(out.Err, driver.ErrTimeout))
	for _, v := range d.Valid {
		assert.False(t, v)
	}

	// Let the sim handlers finish, then probe.
	time.Sleep(400 * time.Millisecond)
	_, out = f.br.Read(context.Background(), f.dev, f.blk, true)
	assert.True(t, out.CommFail)
	assert.Equal(t, 1, out.Attempts)
}

func TestGatewayFail(t *testing.T) {
	f := newFixture(t)
	f.sim.SetUnitMode(f.dev.UnitID, simserver.GatewayFail)
	_, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.True(t, out.CommFail)
	assert.Equal(t, "gateway", out.Reason)
	assert.Equal(t, 1, out.Attempts)
	assert.Len(t, f.sim.Requests(), 1)
}

type silentAfter struct {
	driver.Reader
	n    int
	hook func()
}

func (s *silentAfter) ReadRegisters(ctx context.Context, unit uint8, fc driver.FunctionCode, a, c uint16) ([]uint16, error) {
	w, err := s.Reader.ReadRegisters(ctx, unit, fc, a, c)
	if s.n--; s.n == 0 {
		s.hook()
	}
	return w, err
}

func TestTimeoutDuringSplitNotCached(t *testing.T) {
	f := newFixture(t)
	f.sim.RejectRange(f.dev.UnitID, 3034, 3035)
	f.br.retry = 0
	// First request is rejected (02); the unit then goes silent for the sub-reads.
	f.br.r = &silentAfter{Reader: f.br.r, n: 1, hook: func() { f.sim.SetUnitMode(f.dev.UnitID, simserver.Silent) }}
	_, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.True(t, out.CommFail)
	assert.Equal(t, "timeout", out.Reason)
	assert.Nil(t, out.SplitEvent)
	assert.Empty(t, f.br.plans)
}

func TestPacer(t *testing.T) {
	const delay = 60 * time.Millisecond
	p := NewPacer(delay)
	ctx := context.Background()
	require.NoError(t, p.Wait(ctx))
	t0 := time.Now()
	require.NoError(t, p.Wait(ctx))
	assert.GreaterOrEqual(t, time.Since(t0), delay-2*time.Millisecond)

	cctx, cancel := context.WithCancel(ctx)
	cancel()
	assert.Error(t, p.Wait(cctx))
}

// countingPacer wraps a real Pacer and records how many requests the server had
// already received each time Wait returned.
type countingPacer struct {
	inner Pacer
	seen  func() int
	got   []int
}

func (p *countingPacer) Wait(ctx context.Context) error {
	err := p.inner.Wait(ctx)
	p.got = append(p.got, p.seen())
	return err
}

// TestPacerBetweenRequests checks that the block reader consults the pacer
// before every request on the wire. The delay itself is verified by TestPacer:
// a request's arrival time at the simulator also contains the client write
// latency and the server goroutine's wake-up jitter (15.6 ms timer granularity
// on Windows), which made a wire-level "gap >= delay" check flaky.
func TestPacerBetweenRequests(t *testing.T) {
	f := newFixture(t)
	p := &countingPacer{inner: NewPacer(time.Millisecond), seen: func() int { return len(f.sim.Requests()) }}
	f.br.pacer = p
	f.sim.RejectRange(f.dev.UnitID, 3110, 3111)
	_, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	n := len(f.sim.Requests())
	require.Greater(t, n, 2)
	require.Len(t, p.got, n, "one Wait per request")
	for i, seen := range p.got {
		assert.Equal(t, i, seen, "Wait %d must precede request %d and follow request %d's response", i, i, i-1)
	}
}

func crcCount(t *testing.T, dev string) float64 {
	t.Helper()
	var m dto.Metric
	require.NoError(t, metrics.PollErrors.WithLabelValues(dev, metrics.ErrTypeCRC).Write(&m))
	return m.GetCounter().GetValue()
}

func TestRTUOverTCPRead(t *testing.T) {
	f := newFixtureVia(t, "modbus_rtu_over_tcp")
	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	assert.False(t, out.CommFail)
	assert.Equal(t, 1, out.Attempts)
	f.allTagsValid(t, d)
	assert.Zero(t, f.bridge.WriteAttempts())
}

func TestCRCErrorRetriedThenGood(t *testing.T) {
	f := newFixtureVia(t, "modbus_rtu_over_tcp")
	before := crcCount(t, f.dev.ID)
	f.bridge.CorruptNext(1)
	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	assert.False(t, out.CommFail)
	assert.Equal(t, 2, out.Attempts, "one corrupted response, one retry")
	f.allTagsValid(t, d)
	assert.Equal(t, before+1, crcCount(t, f.dev.ID))
}

func TestCRCErrorExhaustsRetries(t *testing.T) {
	f := newFixtureVia(t, "modbus_rtu_over_tcp")
	before := crcCount(t, f.dev.ID)
	f.bridge.CorruptNext(100)
	_, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.True(t, out.CommFail)
	assert.Equal(t, ReasonCRC, out.Reason)
	assert.Equal(t, retries+1, out.Attempts)
	assert.ErrorIs(t, out.Err, driver.ErrCRC)
	assert.Equal(t, before+float64(retries+1), crcCount(t, f.dev.ID), "each CRC error counted once")
}

func TestRTUOverTCPSilentTimesOut(t *testing.T) {
	f := newFixtureVia(t, "modbus_rtu_over_tcp")
	f.bridge.SetSilent(true)
	_, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	assert.True(t, out.CommFail)
	assert.Equal(t, ReasonTimeout, out.Reason)
	assert.ErrorIs(t, out.Err, driver.ErrTimeout)
}

// TestThdBlockGapSplitsOnce: a gap at 21336-21337 inside the thd block (40
// registers) makes the whole read fail; the split recovers every THD tag and
// raises exactly one block_split event.
func TestThdBlockGapSplitsOnce(t *testing.T) {
	f := newFixture(t)
	for _, b := range f.dev.Blocks {
		if b.Name == "thd" {
			f.blk = b
		}
	}
	require.Equal(t, "thd", f.blk.Name)
	f.sim.RejectRange(f.dev.UnitID, 21336, 21337)

	d, out := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out.Err)
	assert.False(t, out.CommFail)
	assert.Len(t, f.blk.Tags, 12)
	f.allTagsValid(t, d) // all 12 THD tags decode
	assert.Empty(t, out.ConfigErrorTags)
	require.NotNil(t, out.SplitEvent)
	assert.Equal(t, model.EventBlockSplit, out.SplitEvent.Kind)
	assert.Equal(t, "thd", out.SplitEvent.Detail["block"])
	// the cached split is reused: no second event
	_, out2 := f.br.Read(context.Background(), f.dev, f.blk, false)
	require.NoError(t, out2.Err)
	assert.Nil(t, out2.SplitEvent)
}
