package poller

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// F-12b (owner answer G2): a "partial read" when some register blocks keep
// failing for more than 10 cycles while others answer.

func partialFixture(t *testing.T) (*Worker, *registry.Device, *registry.Block, *registry.Block) {
	t.Helper()
	conn := loadConn(t, "t-partial-unit")
	w := NewWorker(conn, newLineReader(0, 0), nil, quality.NewCounterTracker(), &recSink{}, WorkerConfig{}, nil)
	dev := conn.Devices[0]
	require.GreaterOrEqual(t, len(dev.Blocks), 2)
	w.states[dev.ID].ObserveSuccess(time.Now())
	return w, dev, dev.Blocks[0], dev.Blocks[1]
}

func kinds(ev []model.Event) []string {
	var out []string
	for _, e := range ev {
		out = append(out, e.Kind)
	}
	return out
}

func TestPartialReadAfterMoreThanTenCycles(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	for i := 1; i <= PartialReadAfterCycles; i++ {
		w.partialEvents(dev, good, false)
		assert.Empty(t, w.partialEvents(dev, bad, true), "cycle %d", i)
	}
	w.partialEvents(dev, good, false)
	ev := w.partialEvents(dev, bad, true) // the 11th
	require.Equal(t, []string{model.EventPartialRead}, kinds(ev))
	assert.Equal(t, []any{bad.Name}, ev[0].Detail["blocks"])
	assert.Equal(t, dev.ID, *ev[0].DeviceID)
	assert.Empty(t, w.partialEvents(dev, bad, true), "said once")

	restored := w.partialEvents(dev, bad, false)
	require.Equal(t, []string{model.EventPartialReadRestored}, kinds(restored))
	assert.Nil(t, restored[0].Detail["start"])
}

func TestPartialReadNeedsAnotherBlockToAnswer(t *testing.T) {
	w, dev, _, bad := partialFixture(t)
	for range 3 * PartialReadAfterCycles {
		assert.Empty(t, w.partialEvents(dev, bad, true))
	}
}

func TestPartialReadASuccessStartsTheCountAgain(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	for range PartialReadAfterCycles {
		w.partialEvents(dev, good, false)
		w.partialEvents(dev, bad, true)
	}
	w.partialEvents(dev, bad, false)
	for range PartialReadAfterCycles {
		w.partialEvents(dev, good, false)
		assert.NotContains(t, kinds(w.partialEvents(dev, bad, true)), model.EventPartialRead)
	}
}

func TestPartialReadStartReportClearsAnOldWarning(t *testing.T) {
	w, dev, _, _ := partialFixture(t)
	var got []model.Event
	for _, b := range dev.Blocks {
		got = append(got, w.partialEvents(dev, b, false)...)
	}
	require.Equal(t, []string{model.EventPartialReadRestored}, kinds(got))
	assert.Equal(t, true, got[0].Detail["start"])
	assert.Empty(t, w.partialEvents(dev, dev.Blocks[0], false), "once per start")
}

func TestPartialReadEndsWhenTheMeterGoesOffline(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	for range PartialReadAfterCycles + 1 {
		w.partialEvents(dev, good, false)
		w.partialEvents(dev, bad, true)
	}
	st := w.states[dev.ID]
	for range DefaultOfflineAfterCycles {
		st.ObserveFailureCycle(ReasonTimeout, time.Now(), DefaultOfflineAfterCycles)
	}
	ev := w.partialEvents(dev, good, true)
	require.Equal(t, []string{model.EventPartialReadRestored}, kinds(ev))
	assert.Equal(t, "offline", ev[0].Detail["reason"])
	assert.Empty(t, w.partialEvents(dev, good, true))
}

func TestPartialReadFromAWorker(t *testing.T) {
	conn := fiveMeterLine(t, "t-partial-run")
	lr := newLineReader(time.Millisecond, 5*time.Millisecond)
	lr.setSlowBad(14, true)
	h := startWorker(t, conn, lr, WorkerConfig{
		Fast: 30 * time.Millisecond, Slow: 30 * time.Millisecond, Timeout: 5 * time.Millisecond,
	})
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventPartialRead, "mtr-14")) > 0 },
		10*time.Second, 10*time.Millisecond)
	assert.Empty(t, h.sink.events(model.EventCommFail, "mtr-14"), "it is not a communication fault")
	assert.Empty(t, h.sink.events(model.EventPartialRead, "mtr-10"))

	lr.setSlowBad(14, false)
	require.Eventually(t, func() bool {
		for _, e := range h.sink.events(model.EventPartialReadRestored, "mtr-14") {
			if e.Detail["start"] == nil {
				return true
			}
		}
		return false
	}, 10*time.Second, 10*time.Millisecond)
}

func TestPartialReadOneMissedReadInTenStillWarns(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	var got []string
	for i := range 5 * PartialReadAfterCycles {
		if i%10 == 9 { // the first block is lost once; the meter never goes offline
			w.states[dev.ID].ObserveFailureCycle(ReasonTimeout, time.Now(), DefaultOfflineAfterCycles)
			got = append(got, kinds(w.partialEvents(dev, good, true))...)
			continue
		}
		w.states[dev.ID].ObserveSuccess(time.Now())
		got = append(got, kinds(w.partialEvents(dev, good, false))...)
		got = append(got, kinds(w.partialEvents(dev, bad, true))...)
	}
	assert.Equal(t, []string{model.EventPartialRead}, got)
}

func TestPartialReadOpenWarningStaysThroughOneMiss(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	for range PartialReadAfterCycles + 1 {
		w.partialEvents(dev, good, false)
		w.partialEvents(dev, bad, true)
	}
	w.states[dev.ID].ObserveFailureCycle(ReasonTimeout, time.Now(), DefaultOfflineAfterCycles)
	assert.Empty(t, w.partialEvents(dev, good, true))
	w.states[dev.ID].ObserveSuccess(time.Now())
	assert.Empty(t, w.partialEvents(dev, good, false))
	assert.Empty(t, w.partialEvents(dev, bad, true))
}

func TestPartialReadSingleBlockTemplateEndsAnOldWarning(t *testing.T) {
	w, dev, good, _ := partialFixture(t)
	one := *dev
	one.Blocks = []*registry.Block{good} // the template was changed to one block
	ev := w.partialEvents(&one, good, false)
	require.Equal(t, []string{model.EventPartialReadRestored}, kinds(ev))
	assert.Equal(t, true, ev[0].Detail["start"])
}

func TestPartialReadSaysAgainWhenTheFailingBlocksChange(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	require.GreaterOrEqual(t, len(dev.Blocks), 3)
	late := dev.Blocks[2]
	read := func(lateFails bool) (ev []model.Event) {
		ev = append(ev, w.partialEvents(dev, good, false)...)
		ev = append(ev, w.partialEvents(dev, bad, true)...)
		return append(ev, w.partialEvents(dev, late, lateFails)...)
	}
	var said []model.Event
	for range PartialReadAfterCycles + 2 {
		said = append(said, read(false)...)
	}
	require.Equal(t, []string{model.EventPartialRead}, kinds(said))
	for range PartialReadAfterCycles + 2 {
		assert.Empty(t, read(true), "not again within the repeat time")
	}
	p := w.partial[dev.ID]
	p.saidAt = p.saidAt.Add(-PartialRepeatAfter)
	assert.Empty(t, w.partialEvents(dev, late, true), "only at the start of a cycle")
	said = w.partialEvents(dev, good, false)
	require.Equal(t, []string{model.EventPartialRead}, kinds(said))
	assert.Equal(t, []any{bad.Name, late.Name}, said[0].Detail["blocks"])
}

func TestPartialReadAMissedFirstBlockIsNotCounted(t *testing.T) {
	w, dev, good, _ := partialFixture(t)
	w.states[dev.ID].ObserveFailureCycle(ReasonTimeout, time.Now(), DefaultOfflineAfterCycles)
	w.partialEvents(dev, good, true)
	assert.Empty(t, w.partial[dev.ID].fails)
}

func TestPartialReadEndsWhenTheConnectionTakesTheMeterOffline(t *testing.T) {
	w, dev, good, bad := partialFixture(t)
	for range PartialReadAfterCycles + 1 {
		w.partialEvents(dev, good, false)
		w.partialEvents(dev, bad, true)
	}
	assert.Empty(t, w.partialOffline(), "the meter is still online")
	for range DefaultOfflineAfterCycles {
		w.states[dev.ID].ObserveFailureCycle(ReasonConnection, time.Now(), DefaultOfflineAfterCycles)
	}
	ev := w.partialOffline()
	require.Equal(t, []string{model.EventPartialReadRestored}, kinds(ev))
	assert.Equal(t, "offline", ev[0].Detail["reason"])
}

// exceptionReader answers every block but the first of one unit with a Modbus exception.
type exceptionReader struct {
	*lineReader
	unit uint8
}

func (r exceptionReader) ReadRegisters(ctx context.Context, unit uint8, fc driver.FunctionCode, start, count uint16) ([]uint16, error) {
	if unit == r.unit && start != 2999 {
		return nil, &driver.ExceptionError{Code: 4}
	}
	return r.lineReader.ReadRegisters(ctx, unit, fc, start, count)
}

func TestPartialReadCountsExceptionReplies(t *testing.T) {
	conn := fiveMeterLine(t, "t-partial-exc")
	rd := exceptionReader{newLineReader(time.Millisecond, 5*time.Millisecond), 14}
	h := startWorker(t, conn, rd, WorkerConfig{
		Fast: 30 * time.Millisecond, Slow: 30 * time.Millisecond, Timeout: 5 * time.Millisecond,
	})
	require.Eventually(t, func() bool { return len(h.sink.events(model.EventPartialRead, "mtr-14")) > 0 },
		10*time.Second, 10*time.Millisecond)
}
