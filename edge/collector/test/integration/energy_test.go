package integration

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// counterRegs maps the PM5500 counter tags to their registers and the default
// (initial) values LoadPM5500Defaults serves.
var counterRegs = []struct {
	tag  string
	reg  uint16
	base int64
	step int64 // ramp per second
}{
	{"e_act_del", 3204, 1234567, 1000},
	{"e_act_rec", 3208, 1000, 10},
	{"e_react_del", 3220, 345678, 500},
	{"e_react_rec", 3224, 2000, 20},
	{"e_app_del", 3236, 1500000, 800},
	{"e_app_rec", 3240, 1100, 10},
	{"e_app_sum", 3244, 1501100, 810},
}

type energyRow struct {
	Status         int16
	Delta          *int64
	Prev, Cur      *int64
	SpanMinutes    int
	Bucket, CurTim time.Time
}

// energyRows returns the energy_1m rows of dev/tag, oldest first.
func (e *env) energyRows(dev, tag string) []energyRow {
	e.t.Helper()
	rows, err := e.conn.Query(e.ctx(), `SELECT m.bucket, m.status, m.delta::bigint, m.prev_value::bigint, m.cur_value::bigint, m.span_minutes
		FROM energy_1m m JOIN tag t ON t.id = m.tag_id WHERE t.device_id = $1 AND t.key = $2 ORDER BY m.bucket`, dev, tag)
	require.NoError(e.t, err)
	defer rows.Close()
	var out []energyRow
	for rows.Next() {
		var r energyRow
		require.NoError(e.t, rows.Scan(&r.Bucket, &r.Status, &r.Delta, &r.Prev, &r.Cur, &r.SpanMinutes))
		out = append(out, r)
	}
	require.NoError(e.t, rows.Err())
	return out
}

// Scenario 14: interval energy from ramping counters, including a counter
// reset on unit 12. Timeline around a minute boundary x: counters are constant
// until x (so the first minute slot holds only the initial value), ramp during
// [x, x+61 s) (second slot), and unit 12 drops to a small value at x+61 s
// (third slot).
func TestEnergy(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	units := unitRange(10, 4)
	sim := e.startSim(units...)
	cfg := e.baseConfig(sim)
	setDevices(cfg, gwConnID, units)
	devs := deviceIDs(cfg)

	x := nextBoundary(8 * time.Second)
	sleepUntil(x.Add(-8 * time.Second))
	began := time.Now()
	r := e.start(cfg)
	e.waitLive(30*time.Second, devs, 2)
	require.True(t, time.Now().Before(x), "initial slot must end before the ramp starts")

	// ramp every second from x; unit 12 resets at x+61 s
	stopRamp := make(chan struct{})
	var rampWG sync.WaitGroup
	rampWG.Go(func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		sleepUntil(x)
		for {
			k := int64(time.Since(x) / time.Second)
			reset := time.Since(x) >= 61*time.Second
			for _, u := range units {
				for _, c := range counterRegs {
					v := c.base + k*c.step
					if u == 12 && reset {
						v = 500 + (k-61)*c.step/100
					}
					sim.SetInt64(u, c.reg, v)
				}
			}
			select {
			case <-stopRamp:
				return
			case <-tick.C:
			}
		}
	})
	sleepUntil(x.Add(66 * time.Second))
	close(stopRamp)
	rampWG.Wait()
	r.stop()
	finished := time.Now()

	// derive interval energy over the run window (jobs are paused in tests)
	var n int
	require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT ems_compute_energy($1, $2)`,
		began.Add(-time.Minute), finished.Add(time.Minute)).Scan(&n))
	assert.Equal(t, len(devs)*len(counterTags)*2, n, "two intervals (three minute slots) per counter tag")

	for _, dev := range devs {
		for _, c := range counterRegs {
			rows := e.energyRows(dev, c.tag)
			require.Len(t, rows, 2, "%s/%s energy intervals", dev, c.tag)
			assert.Equal(t, rows[0].Cur, rows[1].Prev, "%s/%s intervals chain", dev, c.tag)
			var first, last int64
			require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT
				(SELECT c.value::bigint FROM counter_reading c JOIN tag t ON t.id = c.tag_id WHERE t.device_id = $1 AND t.key = $2
				  AND c.quality = 0 ORDER BY c.time LIMIT 1),
				(SELECT c.value::bigint FROM counter_reading c JOIN tag t ON t.id = c.tag_id WHERE t.device_id = $1 AND t.key = $2
				  AND c.quality = 0 AND c.time < $3 ORDER BY c.time DESC LIMIT 1)`,
				dev, c.tag, x.Add(aggMin)).Scan(&first, &last))
			assert.Equal(t, c.base, first, "%s/%s first reading", dev, c.tag)
			assert.EqualValues(t, 0, rows[0].Status, "%s/%s first interval ok", dev, c.tag)
			require.NotNil(t, rows[0].Delta)
			assert.Equal(t, last-first, *rows[0].Delta, "%s/%s first interval delta = last reading of the ramp slot - initial", dev, c.tag)
			if dev != "mtr-12" {
				assert.EqualValues(t, 0, rows[1].Status, "%s/%s ok", dev, c.tag)
				require.NotNil(t, rows[1].Delta)
				var lastAll int64
				require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT c.value::bigint FROM counter_reading c JOIN tag t ON t.id = c.tag_id
					WHERE t.device_id = $1 AND t.key = $2 AND c.quality = 0 ORDER BY c.time DESC LIMIT 1`, dev, c.tag).Scan(&lastAll))
				assert.Equal(t, lastAll-first, *rows[0].Delta+*rows[1].Delta, "%s/%s deltas telescope to last - first", dev, c.tag)
				assert.Positive(t, *rows[1].Delta)
			} else {
				assert.EqualValues(t, 2, rows[1].Status, "%s/%s reset interval", dev, c.tag)
				assert.Nil(t, rows[1].Delta, "%s/%s reset has no delta", dev, c.tag)
			}
		}
	}

	// the reset is reported as an event, per counter tag, on unit 12 only
	resets := e.events(model.EventCounterReset, "")
	assert.Len(t, resets, len(counterRegs))
	for _, ev := range resets {
		require.NotNil(t, ev.Device)
		assert.Equal(t, "mtr-12", *ev.Device)
	}
	assert.Len(t, e.events(model.EventCounterReset, "mtr-12"), len(counterRegs))

	// hourly energy with reset counts (refresh the continuous aggregate by hand)
	_, err := e.conn.Exec(e.ctx(), `CALL refresh_continuous_aggregate('energy_1h', NULL, NULL)`)
	require.NoError(t, err)
	for _, dev := range devs {
		for _, c := range counterRegs {
			var tagID int
			require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT id FROM tag WHERE device_id = $1 AND key = $2`, dev, c.tag).Scan(&tagID))
			var nReset, nOK int64
			var energy *int64
			require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT coalesce(sum(n_reset), 0)::bigint, coalesce(sum(n_ok), 0)::bigint, sum(energy)::bigint
				FROM ems_energy(ARRAY[$1::int], $2, $3, 'hour')`, tagID, began.Add(-time.Hour), finished.Add(time.Hour)).Scan(&nReset, &nOK, &energy))
			want := int64(0)
			if dev == "mtr-12" {
				want = 1
			}
			assert.Equal(t, want, nReset, fmt.Sprintf("%s/%s hourly n_reset", dev, c.tag))
			require.NotNil(t, energy, "%s/%s hourly energy", dev, c.tag)
			rows := e.energyRows(dev, c.tag)
			expect := *rows[0].Delta
			if rows[1].Delta != nil {
				expect += *rows[1].Delta
			}
			assert.Equal(t, expect, *energy, "%s/%s hourly energy = sum of interval deltas", dev, c.tag)
		}
	}
	assert.Zero(t, e.badRows())
}
