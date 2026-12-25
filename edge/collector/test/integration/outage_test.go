package integration

import (
	"slices"
	"sort"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Scenario 6: a 10 s database outage. The buffer fills, then a backfill drains
// it to 0 and the counter series is complete: no duplicates, no gap above
// 1.5 s, and exactly as many rows in the database as were enqueued.
//
// This test is deliberately not parallel: it compares the process-global
// ems_rows_enqueued_total metric before and after, which is only exact while
// no other test runs (parallel tests are held back until sequential ones end).
func TestDBOutageBackfill(t *testing.T) {
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)

	enq0 := enqueuedMetric(t, metrics.TableCounter)
	began := time.Now()
	r := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	e.waitLive(40*time.Second, devs, 3)
	require.True(t, r.stats().DBUp)

	outageStart := time.Now()
	e.proxy.SetEnabled(false)
	eventually(t, 15*time.Second, "app notices the outage and buffers", func() bool {
		return !r.stats().DBUp && probe.Stats().Rows() > 0
	})
	time.Sleep(time.Until(outageStart.Add(10 * time.Second)))
	during := probe.Stats()
	assert.False(t, r.stats().DBUp)
	assert.Positive(t, during.Samples, "samples buffered during the outage")
	assert.GreaterOrEqual(t, during.Counters, 5*len(devs)*len(counterTags), "about 10 slow polls of counters buffered")

	e.proxy.SetEnabled(true)
	eventually(t, 60*time.Second, "backfill drains the buffer to 0", func() bool {
		return r.stats().DBUp && probe.Stats().Rows() == 0
	})
	time.Sleep(3 * time.Second) // some live rows after the backfill
	elapsed := time.Since(began)
	r.stop()

	// Shutdown may interrupt an in-flight live write (Close cancels the run
	// loop's context); that chunk is then appended to the SQLite buffer and
	// stays there for the next start (rows are never lost, but are not in the
	// database yet). Under load this happens in a few percent of runs, so the
	// accounting is: every enqueued row is in the database or left in the
	// buffer (both when the cancelled write had committed: the replay on the
	// next start is idempotent), and the database never has more than enqueued.
	left := probe.Stats()

	total := e.checkCounterSeries(devs, 1500*time.Millisecond)
	assert.Equal(t, total, e.n(`SELECT count(*) FROM counter_reading`), "no stray counter rows")
	enq := int(enqueuedMetric(t, metrics.TableCounter) - enq0)
	assert.LessOrEqual(t, total, enq, "the database holds no more counter rows than were enqueued (no duplicates, no inventions)")
	assert.GreaterOrEqual(t, total+left.Counters, enq,
		"every enqueued counter row is in the database or left in the buffer (ems_rows_enqueued_total{table=counter_reading})")
	for _, dev := range devs {
		for _, tag := range counterTags {
			assert.GreaterOrEqual(t, len(e.counterTimes(dev, tag)), int(elapsed.Seconds())-4,
				"%s/%s: one row per slow poll", dev, tag)
		}
	}

	st := r.stats()
	assert.Positive(t, st.Buffered, "rows went through the buffer")
	assert.GreaterOrEqual(t, st.WrittenBackfill+int64(left.Rows()), st.Buffered,
		"everything buffered was replayed (or is still in the buffer after an interrupted shutdown write)")
	assert.Zero(t, st.DroppedMemSamples+st.DroppedMemCounters+st.DroppedMemEvents)
	assert.Zero(t, st.DeadLettered)
	dbRows := int64(e.totalRows())
	assert.LessOrEqual(t, dbRows, st.Enqueued, "the database holds no more rows than were enqueued")
	assert.GreaterOrEqual(t, dbRows+int64(left.Rows()), st.Enqueued, "every enqueued row is in the database or left in the buffer")
	if left.Rows() == 0 {
		assert.Equal(t, st.Enqueued, dbRows, "no interrupted shutdown write: every enqueued row is in the database exactly once")
	}
	assert.Zero(t, e.badRows())
}

// Scenario 7: the collector starts while the database is down, buffers, and
// when the database appears it syncs the configuration and backfills.
func TestStartWithDBDown(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)

	e.proxy.SetEnabled(false)
	r := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	eventually(t, 30*time.Second, "counters buffered", func() bool {
		return probe.Stats().Counters >= 2*len(devs)*len(counterTags)
	})
	assert.False(t, r.stats().DBUp)
	assert.Zero(t, r.stats().Syncs)
	assert.Zero(t, e.n(`SELECT count(*) FROM device`), "nothing is synced while the database is unreachable")
	assert.Zero(t, e.totalRows())

	enableAt := time.Now()
	e.proxy.SetEnabled(true)
	eventually(t, 30*time.Second, "database up and config synced", func() bool {
		st := r.stats()
		return st.DBUp && st.Syncs >= 1
	})
	eventually(t, 60*time.Second, "backfill drains the buffer", func() bool { return probe.Stats().Rows() == 0 })
	e.waitLive(30*time.Second, devs, 3)
	r.stop()

	assert.Equal(t, 1, e.n(`SELECT count(*) FROM site`))
	assert.Equal(t, len(devs), e.n(`SELECT count(*) FROM device`))
	assert.Equal(t, len(devs)*tagsPerDevice, e.n(`SELECT count(*) FROM tag`))
	var first time.Time
	require.NoError(t, e.conn.QueryRow(e.ctx(), `SELECT min(time) FROM counter_reading`).Scan(&first))
	assert.True(t, first.Before(enableAt), "backfilled counters predate the database coming up (%s vs %s)", first, enableAt)
	e.checkCounterSeries(devs, 2*time.Second) // all 16 counters present, no gaps, no duplicates
	assert.Positive(t, r.stats().WrittenBackfill)
	assert.EqualValues(t, r.stats().Enqueued, e.totalRows())
	assert.Zero(t, e.badRows())
}

// Scenario 8: the collector is stopped while the database is down (rows stay
// in the SQLite buffer) and a second instance on the same buffer replays them
// once the database is reachable: nothing is lost and nothing is duplicated.
func TestRestartWhileDBDown(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	sim := e.startSim(unitRange(10, 4)...)
	cfg := e.baseConfig(sim)
	devs := deviceIDs(cfg)

	e.proxy.SetEnabled(false)
	began := time.Now()
	r1 := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	eventually(t, 30*time.Second, "counters buffered by instance 1", func() bool {
		return probe.Stats().Counters >= 2*len(devs)*len(counterTags)
	})
	time.Sleep(time.Until(began.Add(3 * time.Second)))
	r1.stop()
	s1 := r1.stats()
	inBuffer := probe.Stats()
	require.Positive(t, inBuffer.Rows(), "instance 1 left rows in the buffer")
	assert.EqualValues(t, s1.Enqueued, inBuffer.Rows(), "everything instance 1 produced is in the buffer (incl. service_stop)")
	assert.Zero(t, e.totalRows(), "nothing reached the database yet")

	e.proxy.SetEnabled(true)
	r2 := e.start(cfg)
	eventually(t, 60*time.Second, "instance 2 replays the buffer", func() bool {
		return r2.stats().DBUp && probe.Stats().Rows() == 0 && e.totalRows() >= inBuffer.Rows() &&
			len(e.events(model.EventServiceStart, "")) == 2
	})
	e.waitLive(30*time.Second, devs, 2)
	r2.stop()
	s2 := r2.stats()

	// Shutdown cancels the sink run loop, which can abort a live write that is
	// in flight; that chunk is appended to the buffer for the next start
	// (nothing is lost, it is just not in the database yet, and may be in both
	// when the aborted write had committed: replays are idempotent). Instance 2
	// is stopped soon after its replay, so this happens in a few percent of
	// runs (it also happened before the storage seam refactor). Accounting:
	// DB <= enqueued <= DB + left in the buffer, exact when nothing is left, and
	// whatever is left was buffered by instance 2, never a row of instance 1.
	left := probe.Stats()
	dbRows := int64(e.totalRows())
	enq := s1.Enqueued + s2.Enqueued
	assert.GreaterOrEqual(t, s2.WrittenBackfill, int64(inBuffer.Rows()), "instance 2 replayed the rows of instance 1")
	assert.LessOrEqual(t, dbRows, enq, "the database holds no more rows than were enqueued (no duplicates, no inventions)")
	assert.GreaterOrEqual(t, dbRows+int64(left.Rows()), enq, "every enqueued row is in the database or left in the buffer")
	assert.LessOrEqual(t, int64(left.Rows()), s2.Buffered, "only rows buffered by instance 2 are left")
	if left.Rows() == 0 {
		assert.Equal(t, enq, dbRows, "nothing left in the buffer: DB rows == rows enqueued by both instances")
		assert.Len(t, e.events(model.EventServiceStop, ""), 2)
	} else {
		assert.NotEmpty(t, e.events(model.EventServiceStop, ""), "instance 1 service_stop was replayed")
	}
	assert.Len(t, e.events(model.EventServiceStart, ""), 2)
	assert.Zero(t, e.badRows())
	for _, dev := range devs {
		for _, tag := range counterTags {
			times := e.counterTimes(dev, tag)
			require.NotEmpty(t, times)
			assert.Equal(t, e.n(`SELECT count(DISTINCT c.time) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
				WHERE t.device_id = $1 AND t.key = $2`, dev, tag), len(times), "%s/%s duplicate times", dev, tag)
		}
	}
}

// Scenario 10: with the smallest allowed buffer (1 MB) and enough devices to
// overflow it during an outage, the buffer evicts analog samples first and
// keeps every counter row; each eviction is reported by a buffer_eviction event.
//
// Not parallel: it compares process-global buffer metrics (see scenario 6).
func TestTinyBufferEvictsSamplesFirst(t *testing.T) {
	e := newEnv(t)
	units := unitRange(10, 16)
	sim := e.startSim(units...)
	cfg := e.baseConfig(sim)
	setDevices(cfg, gwConnID, units)
	// Not the harness's 150 ms: a slow machine answers later than that now and
	// then, and the last check of this test wants every counter good.
	cfg.Connections[0].Timeout = 5 * time.Second
	cfg.Buffer.MaxSizeMB = 1              // the minimum config validation allows
	cfg.Polling.SampleInterval = fastPoll // a sample row per tag per fast read: fills 1 MB in seconds
	devs := deviceIDs(cfg)
	const capBytes = 1 << 20

	dropSamples0 := droppedMetric(t, metrics.TableSample)
	dropCounters0 := droppedMetric(t, metrics.TableCounter)
	dropEvents0 := droppedMetric(t, metrics.TableEvent)
	enq0 := enqueuedMetric(t, metrics.TableCounter)

	r := e.start(cfg)
	probe := e.probeBuffer(cfg.Buffer.Path)
	e.waitLive(60*time.Second, devs, 2)

	e.proxy.SetEnabled(false)
	eventually(t, 150*time.Second, "samples are evicted from the full buffer", func() bool {
		return droppedMetric(t, metrics.TableSample)-dropSamples0 >= 3000
	})
	require.Zero(t, droppedMetric(t, metrics.TableCounter)-dropCounters0, "no counter row may be evicted while samples exist")
	// Polling goes on while the buffer is full and evicting: every device adds
	// counter rows from here on. Waiting for progress, not for a fixed time,
	// keeps this true on a slow machine; the timeout only catches a stall.
	full := time.Now()
	atFull := probe.Stats().Counters
	eventually(t, 120*time.Second, "polling continues while the buffer evicts", func() bool {
		return probe.Stats().Counters >= atFull+3*len(devs)*len(counterTags)
	})

	during := probe.Stats()
	assert.False(t, r.stats().DBUp)
	assert.Positive(t, during.Counters, "counters survive in the buffer")
	assert.Positive(t, during.Samples)
	assert.LessOrEqual(t, during.UsedBytes, int64(capBytes+capBytes/4), "buffer stays near its cap")
	assert.Zero(t, droppedMetric(t, metrics.TableCounter)-dropCounters0, "no counter row may be evicted while samples exist")
	assert.Zero(t, droppedMetric(t, metrics.TableEvent)-dropEvents0, "no event may be evicted while samples exist")

	restored := time.Now()
	e.proxy.SetEnabled(true)
	eventually(t, 180*time.Second, "backfill drains the buffer", func() bool {
		return r.stats().DBUp && probe.Stats().Rows() == 0
	})
	time.Sleep(2 * time.Second)
	r.stop()

	dropped := int(droppedMetric(t, metrics.TableSample) - dropSamples0)
	evictions := e.events(model.EventBufferEviction, "")
	require.NotEmpty(t, evictions, "evictions are reported as buffer_eviction events")
	var evSamples, evAggregates, evCounters, evEvents int
	for _, ev := range evictions {
		evSamples += detailInt(t, ev.Detail, "samples")
		evAggregates += detailInt(t, ev.Detail, "aggregates")
		evCounters += detailInt(t, ev.Detail, "counters")
		evEvents += detailInt(t, ev.Detail, "events")
	}
	assert.Equal(t, dropped, evSamples, "events account for every evicted sample")
	assert.Zero(t, evCounters)
	assert.Zero(t, evEvents)

	// Counters are intact: no duplicates, and every counter row the pollers
	// handed to the sink is in the database (or still in the buffer). No limit on
	// the gap between two rows: 16 meters fill the line, so a counter comes about
	// every 2 s even on an idle machine, and a busy one adds to that.
	total := e.checkCounterSeries(devs, 0)
	assert.Equal(t, total, e.n(`SELECT count(*) FROM counter_reading`), "no stray counter rows")
	// A meter that was not read for a while shows as two counter rows far apart.
	// Far is measured in Modbus requests sent on the line in between, not in
	// seconds, so it does not depend on the speed of the machine: a healthy run
	// has about 100 to 120 of them, a meter left out for 20 s over 1000.
	// Not caught here: the whole line stopped for 10 s, or every second reading
	// lost before it is handed on to the sink.
	const maxRequestsBetween = 300
	var reqTimes []time.Time
	for _, q := range sim.Requests() {
		reqTimes = append(reqTimes, q.Time)
	}
	require.NotEmpty(t, reqTimes)
	slices.SortFunc(reqTimes, time.Time.Compare)
	requestsUpTo := func(at time.Time) int {
		return sort.Search(len(reqTimes), func(i int) bool { return reqTimes[i].After(at) })
	}
	for _, d := range devs {
		for _, tag := range counterTags {
			times := e.counterTimes(d, tag)
			most := 0
			for i := 1; i < len(times); i++ {
				most = max(most, requestsUpTo(times[i])-requestsUpTo(times[i-1]))
			}
			assert.LessOrEqual(t, most, maxRequestsBetween,
				"%s/%s: requests on the line between two counter rows", d, tag)
		}
	}
	leftCounters := probe.Stats().Counters
	enq := int(enqueuedMetric(t, metrics.TableCounter) - enq0)
	assert.LessOrEqual(t, total, enq, "no counter row is duplicated or invented")
	assert.GreaterOrEqual(t, total+leftCounters, enq, "no counter row is lost")
	for _, d := range devs {
		assert.Positive(t, e.n(`SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
			WHERE t.device_id = $1 AND c.time > $2 AND c.time < $3`, d, full, restored),
			"%s: no counter row from the time the buffer was full", d)
	}
	st := r.stats()
	assert.Zero(t, st.DroppedMemSamples+st.DroppedMemCounters+st.DroppedMemEvents, "the memory queue never overflowed")
	assert.Zero(t, st.DeadLettered)

	// Accounting. Every enqueued row is in the database, evicted (and reported),
	// or left in the buffer. A row can be in two of these: a write that commits
	// just as the database is cut off loses its answer, so the sink also puts
	// that chunk into the buffer (see package sink). A replay is ignored by the
	// database, but a row of that chunk that is evicted first is counted both as
	// stored and as evicted. One cut can do that to one write chunk at most.
	left := probe.Stats().Rows()
	accounted := e.totalRows() + evSamples + evAggregates + evCounters + evEvents
	assert.LessOrEqual(t, int64(accounted), st.Enqueued+int64(cfg.Database.BatchSize),
		"rows in the database + evicted exceed the rows enqueued by one write chunk at most")
	assert.GreaterOrEqual(t, int64(accounted+left), st.Enqueued,
		"enqueued rows = rows in the database + rows evicted + rows left in the buffer")
	assert.Zero(t, e.n(`SELECT count(*) FROM counter_reading WHERE quality <> 0`))
}

// detailInt reads an event detail value stored as a decimal string.
func detailInt(t *testing.T, detail map[string]any, key string) int {
	t.Helper()
	s, ok := detail[key].(string)
	require.True(t, ok, "event detail %q is not a string: %v", key, detail[key])
	n, err := strconv.Atoi(s)
	require.NoError(t, err)
	return n
}
