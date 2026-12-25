package poller

import (
	"slices"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// PartialReadAfterCycles is how many cycles in a row a register block may fail,
// while other blocks of the meter answer, before the meter is reported as a
// partial read (owner answer G2: more than 10).
const PartialReadAfterCycles = 10

// PartialRepeatAfter is the least time between two partial_read events of an
// open warning (its list of failing blocks can change far more often).
const PartialRepeatAfter = 10 * time.Minute

// partialRead follows the register blocks of one meter. It belongs to the
// worker goroutine.
type partialRead struct {
	fails    map[string]int  // block -> failed cycles in a row
	others   map[string]bool // block -> another block has answered during that run
	answered map[string]bool // block -> has answered since the collector started
	reported bool            // partial_read sent, not yet restored
	said     []any           // the blocks that partial_read named
	saidAt   time.Time       // when partial_read was last sent
	allSeen  bool            // the "every block answers" report has been sent
}

func newPartialRead() *partialRead {
	return &partialRead{fails: map[string]int{}, others: map[string]bool{}, answered: map[string]bool{}}
}

func (p *partialRead) bad(dev *registry.Device) []any {
	var names []any
	for _, b := range dev.Blocks {
		if p.fails[b.Name] > PartialReadAfterCycles && p.others[b.Name] {
			names = append(names, b.Name)
		}
	}
	return names
}

func partialEvent(kind, device string, detail map[string]any) model.Event {
	id := device
	return model.NewEvent(kind, &id, detail)
}

// partialEvents records one read of blk and returns the event for a change.
// Call it after the device state has been updated for this read.
func (w *Worker) partialEvents(dev *registry.Device, blk *registry.Block, failed bool) []model.Event {
	p := w.partial[dev.ID]
	switch st := w.states[dev.ID]; {
	case st.State() == quality.StateOffline:
		// nothing answers: that is the meter or the line, not one register group
		return p.stop(dev.ID)
	case st.Failing():
		// one missed read of the first block: says nothing either way
		return nil
	}
	if failed {
		p.fails[blk.Name]++
	} else {
		p.answered[blk.Name] = true
		delete(p.fails, blk.Name)
		delete(p.others, blk.Name)
		for name := range p.fails {
			p.others[name] = true
		}
	}
	bad := p.bad(dev)
	switch {
	case len(bad) > 0 && (!p.reported || (blk == dev.Blocks[0] && !slices.Equal(bad, p.said) &&
		time.Since(p.saidAt) >= PartialRepeatAfter)):
		// said again when the failing blocks change, so that the text stays true
		// (at the start of a cycle: one event for all blocks that changed in it)
		p.reported, p.said, p.saidAt = true, bad, time.Now()
		w.log.Warn("partial read: some register blocks keep failing; check the register map or template",
			"device", dev.ID, "blocks", bad)
		return []model.Event{partialEvent(model.EventPartialRead, dev.ID, map[string]any{"blocks": bad})}
	case p.reported && len(p.fails) == 0:
		p.reported = false
		p.allSeen = true
		w.log.Info("partial read ended: every register block answers", "device", dev.ID)
		return []model.Event{partialEvent(model.EventPartialReadRestored, dev.ID, nil)}
	case !p.allSeen && !p.reported && len(p.fails) == 0 && len(p.answered) == len(dev.Blocks):
		// ends a warning the previous run left open (the usual case: the template was fixed)
		p.allSeen = true
		return []model.Event{partialEvent(model.EventPartialReadRestored, dev.ID, map[string]any{"start": true})}
	}
	return nil
}

// stop forgets the running counts of a meter that does not answer at all, and
// ends its warning.
func (p *partialRead) stop(device string) []model.Event {
	clear(p.fails)
	clear(p.others)
	if !p.reported {
		return nil
	}
	p.reported = false
	return []model.Event{partialEvent(model.EventPartialReadRestored, device, map[string]any{"reason": "offline"})}
}

// partialOffline ends the warnings of the meters a lost connection took offline.
func (w *Worker) partialOffline() []model.Event {
	var out []model.Event
	for _, d := range w.conn.Devices {
		if w.states[d.ID].State() == quality.StateOffline {
			out = append(out, w.partial[d.ID].stop(d.ID)...)
		}
	}
	return out
}
