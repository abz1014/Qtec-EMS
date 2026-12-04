package integration

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Register numbers (1-based) of the PM5500 template tags used below.
const (
	regIA       = 3000
	regVAN      = 3028
	regPF       = 3084
	regEActDel  = 3204
	regEReactRe = 3224
)

// analogDefaults are the DB values expected for the unit-independent
// analog tags after simserver.LoadPM5500Defaults (i_a is per unit, see below).
var analogDefaults = map[string]float64{
	"i_b": 10, "i_c": 10, "i_n": 0.5, "i_avg": 10,
	"v_ab": 400, "v_bc": 400, "v_ca": 400, "v_ll_avg": 400,
	"v_an": 230, "v_bn": 230, "v_cn": 230, "v_ln_avg": 230,
	"p_a": 2, "p_b": 2, "p_c": 2, "p_total": 6,
	"q_total": 1.5, "s_total": 6.5, "pf_total": 0.92, "freq": 50,
	"p_dmd_present": 6, "p_dmd_peak": 12,
	"thd_i_a": 8, "thd_i_b": 8, "thd_i_c": 8, "thd_i_n": 3,
	"thd_v_ab": 2.5, "thd_v_bc": 2.5, "thd_v_ca": 2.5, "thd_v_ll": 2.5,
	"thd_v_an": 2, "thd_v_bn": 2, "thd_v_cn": 2, "thd_v_ln": 2,
	"e_app_net":     1498900, // INT64 VAh delivered - received, not a counter
	"pf_total_lead": 0,       // derived: 0.92 is a lagging power factor
}

// Scenario 1: happy path decode end to end. Every unit gets distinct i_a and
// counter values so a mix-up of units on the shared gateway connection would
// show. Also checks the derived pf_total_lead tag for both PF encodings.
func TestHappyPathDecode(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	units := unitRange(10, 4)
	sim := e.startSim(units...)
	for _, u := range units {
		sim.SetFloat32(u, regIA, float32(u))
		sim.SetInt64(u, regEActDel, 1_000_000*int64(u)+7)
		sim.SetInt64(u, regEReactRe, 424_242+int64(u))
	}
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)
	r := e.start(cfg)
	e.waitLive(40*time.Second, devs, 2)

	for i, u := range units {
		dev := devs[i]
		want := map[string]float64{"i_a": float64(u)}
		for k, v := range analogDefaults {
			want[k] = v
		}
		for tag, w := range want {
			got, ok := e.latestSample(dev, tag)
			require.True(t, ok, "%s/%s: no sample row", dev, tag)
			require.NotNil(t, got.Value, "%s/%s: NULL value", dev, tag)
			assert.InDelta(t, w, *got.Value, 1e-4, "%s/%s", dev, tag)
			assert.EqualValues(t, model.QualityGood, got.Quality, "%s/%s quality", dev, tag)
		}
		wantCounters := map[string]int64{
			"e_act_del": 1_000_000*int64(u) + 7, "e_act_rec": 1000,
			"e_react_del": 345_678, "e_react_rec": 424_242 + int64(u),
		}
		for tag, w := range wantCounters {
			v, q, ok := e.latestCounter(dev, tag)
			require.True(t, ok, "%s/%s: no counter row", dev, tag)
			require.NotNil(t, v, "%s/%s: NULL counter", dev, tag)
			assert.Equal(t, w, *v, "%s/%s", dev, tag)
			assert.EqualValues(t, model.QualityGood, q)
		}
		assert.Equal(t, tagsPerDevice, e.n(`SELECT count(*) FROM tag WHERE device_id = $1`, dev), "%s synced tags", dev)
		assert.Positive(t, e.n(`SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id
			WHERE t.device_id = $1 AND t.key = 'pf_total_lead'`, dev), "%s: pf_total_lead rows", dev)
	}

	// Leading PF: raw 1.05 means PF 0.95 leading (Schneider four-quadrant encoding).
	sim.SetFloat32(12, regPF, 1.05)
	eventually(t, 15*time.Second, "mtr-12 reports pf 0.95 lead=1", func() bool {
		pf, ok1 := e.latestSample("mtr-12", "pf_total")
		lead, ok2 := e.latestSample("mtr-12", "pf_total_lead")
		return ok1 && ok2 && pf.Value != nil && lead.Value != nil &&
			*pf.Value > 0.94 && *pf.Value < 0.96 && *lead.Value == 1
	})
	pf, _ := e.latestSample("mtr-12", "pf_total")
	assert.InDelta(t, 0.95, *pf.Value, 1e-4)
	for _, other := range []string{"mtr-10", "mtr-11", "mtr-13"} {
		lead, ok := e.latestSample(other, "pf_total_lead")
		require.True(t, ok)
		require.NotNil(t, lead.Value)
		assert.Zero(t, *lead.Value, "%s keeps lagging PF", other)
	}

	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + r.app.HealthAddr() + "/healthz")
	require.NoError(t, err)
	_ = resp.Body.Close()
	assert.Equal(t, http.StatusOK, resp.StatusCode)

	r.stop()
	assert.Zero(t, e.badRows(), "no non-good rows on a healthy run")
	assert.Len(t, e.events(model.EventServiceStart, ""), 1)
	assert.Len(t, e.events(model.EventServiceStop, ""), 1)
	assert.Empty(t, e.events(model.EventCommFail, ""))
}

// Scenario 3: the float sentinel 0xFFC00000 on v_an gives a sample row with a
// NULL value and quality 3 (bad_value); neighbours and the device stay good.
func TestSentinelGivesBadValue(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	sim.SetRaw(10, regVAN, 0xFFC0, 0x0000)
	cfg := e.baseConfig(sim)
	r := e.start(cfg)

	badVAN := func() int {
		return e.n(`SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id
			WHERE t.device_id = 'mtr-10' AND t.key = 'v_an' AND s.quality = $1 AND s.value IS NULL`, int(model.QualityBadValue))
	}
	eventually(t, 30*time.Second, "bad_value rows for mtr-10/v_an", func() bool { return badVAN() >= 2 })
	e.waitLive(30*time.Second, []string{"mtr-11"}, 1)

	assert.Zero(t, e.n(`SELECT count(*) FROM sample s JOIN tag t ON t.id = s.tag_id
		WHERE t.device_id = 'mtr-10' AND t.key = 'v_an' AND s.quality = 0`), "the sentinel must never be stored as a value")
	for _, tag := range []string{"v_bn", "v_cn", "v_ab"} {
		got, ok := e.latestSample("mtr-10", tag)
		require.True(t, ok, tag)
		require.NotNil(t, got.Value, tag)
		assert.EqualValues(t, model.QualityGood, got.Quality, tag)
	}
	other, ok := e.latestSample("mtr-11", "v_an")
	require.True(t, ok)
	require.NotNil(t, other.Value)
	assert.InDelta(t, 230, *other.Value, 1e-4)

	r.stop()
	assert.Empty(t, e.events(model.EventCommFail, ""), "a bad value is not a communication failure")
	assert.Zero(t, e.badRows("mtr-11", "mtr-12", "mtr-13"))
	assert.Equal(t, badVAN(), e.badRows("mtr-10"), "v_an is the only non-good tag of mtr-10")
}

// Scenario 5: gaps in the register map (3034-3035 and 3094-3109) make the
// whole fast block answer exception 02; the collector splits it, emits one
// block_split event per device and still reads every tag.
func TestBlockSplitAllTagsGood(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	units := unitRange(10, 4)
	sim := e.startSim(units...)
	for _, u := range units {
		sim.RejectRange(u, 3034, 3035)
		sim.RejectRange(u, 3094, 3109)
	}
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)
	r := e.start(cfg)

	eventually(t, 30*time.Second, "one block_split per device", func() bool {
		return len(e.events(model.EventBlockSplit, "")) >= len(devs)
	})
	e.waitLive(30*time.Second, devs, 2) // all 24 sample tags and 4 counters good on every device
	r.stop()

	for _, dev := range devs {
		evs := e.events(model.EventBlockSplit, dev)
		require.Len(t, evs, 1, "%s: the split plan is cached, so the event is emitted once", dev)
		assert.Equal(t, "basic", evs[0].Detail["block"])
		assert.Empty(t, evs[0].Detail["config_error_tags"], "%s: no tag is unreadable on its own", dev)
	}
	assert.Zero(t, e.badRows(), "all tags good after the split")
	assert.Empty(t, e.events(model.EventCommFail, ""))
	assert.Empty(t, e.events(model.EventConfigError, ""))
}

// Scenario 9: a counter that decreases is stored as read (raw lower value)
// and raises one counter_reset event with prev/new as decimal strings.
func TestCounterResetEvent(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	const before, after = int64(1_234_567), int64(1000)
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)
	r := e.start(cfg)
	e.waitLive(40*time.Second, devs, 2)
	require.Empty(t, e.events(model.EventCounterReset, ""))

	resetAt := time.Now()
	sim.SetInt64(10, regEActDel, after)
	eventually(t, 15*time.Second, "counter_reset event", func() bool {
		return len(e.events(model.EventCounterReset, "")) >= 1
	})
	eventually(t, 15*time.Second, "lower raw value stored", func() bool {
		v, _, ok := e.latestCounter("mtr-10", "e_act_del")
		return ok && v != nil && *v == after
	})
	time.Sleep(2500 * time.Millisecond) // the baseline moves to the new value: no second event
	r.stop()

	evs := e.events(model.EventCounterReset, "")
	require.Len(t, evs, 1)
	ev := evs[0]
	require.NotNil(t, ev.Device)
	assert.Equal(t, "mtr-10", *ev.Device)
	assert.Equal(t, "e_act_del", ev.Detail["tag"])
	assert.Equal(t, "1234567", ev.Detail["prev"], "prev is a decimal string")
	assert.Equal(t, "1000", ev.Detail["new"], "new is a decimal string")
	assert.WithinDuration(t, resetAt, ev.Time, 5*time.Second)

	v, q, ok := e.latestCounter("mtr-10", "e_act_del")
	require.True(t, ok)
	require.NotNil(t, v)
	assert.Equal(t, after, *v, "the raw lower value is stored, not adjusted")
	assert.EqualValues(t, model.QualityGood, q)
	assert.Positive(t, e.n(`SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
		WHERE t.device_id = 'mtr-10' AND t.key = 'e_act_del' AND c.value = $1`, before), "old values stay in the table")
	// Only e_act_del of mtr-10 was lowered: the other counters keep their values.
	v2, _, _ := e.latestCounter("mtr-10", "e_react_del")
	require.NotNil(t, v2)
	assert.Equal(t, int64(345_678), *v2)
	assert.Zero(t, e.badRows())
}
