package poller

import (
	"errors"
	"sort"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// span is a contiguous register range inside a block, in block offsets.
type span struct {
	Start uint16
	Count uint16
}

// splitPlan is the cached result of bisecting a block after exception 02.
type splitPlan struct {
	Spans     []span
	ConfigErr []string // tags that failed on their own
}

// spanReadFunc reads count registers at block offset start. A successful read
// is expected to store the words.
type spanReadFunc func(start, count uint16) error

func isIllegalAddress(err error) bool {
	var ex *driver.ExceptionError
	return errors.As(err, &ex) && ex.IsIllegalAddress()
}

func tagSpan(tags []registry.TagRef) span {
	first := tags[0]
	last := tags[len(tags)-1]
	return span{Start: first.Offset, Count: last.Offset + last.Words - first.Offset}
}

// sortedTags returns the tags with Words > 0 ordered by offset.
func sortedTags(tags []registry.TagRef) []registry.TagRef {
	out := make([]registry.TagRef, 0, len(tags))
	for _, t := range tags {
		if t.Words > 0 {
			out = append(out, t)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Offset < out[j].Offset })
	return out
}

// splitIndex picks the tag boundary with the largest register gap: unmapped
// registers (the usual cause of exception 02) live in gaps, so the biggest gap
// is the likeliest culprit and this needs fewer probes than a count midpoint.
// ts has at least two tags; the result is in [1, len(ts)-1].
func splitIndex(ts []registry.TagRef) int {
	best, bestGap := len(ts)/2, -1
	for i := 1; i < len(ts); i++ {
		gap := int(ts[i].Offset) - int(ts[i-1].Offset) - int(ts[i-1].Words)
		if gap > bestGap {
			best, bestGap = i, gap
		}
	}
	return best
}

// computeSplit bisects tags at tag boundaries after the whole block failed with
// exception 02. Each candidate span is trimmed to [first tag start, last tag
// end]. Only failing halves are subdivided; a single tag that still fails is
// recorded as a config error. Any error other than exception 02 aborts and is
// returned (the plan must then not be cached).
func computeSplit(tags []registry.TagRef, blockCount uint16, read spanReadFunc) (*splitPlan, error) {
	plan := &splitPlan{}
	if len(tags) == 0 {
		return plan, nil
	}
	var rec func(ts []registry.TagRef, knownFailing bool) error
	rec = func(ts []registry.TagRef, knownFailing bool) error {
		sp := tagSpan(ts)
		if !knownFailing {
			err := read(sp.Start, sp.Count)
			if err == nil {
				plan.Spans = append(plan.Spans, sp)
				return nil
			}
			if !isIllegalAddress(err) {
				return err
			}
		}
		if len(ts) == 1 {
			plan.ConfigErr = append(plan.ConfigErr, ts[0].Key)
			return nil
		}
		mid := splitIndex(ts)
		if err := rec(ts[:mid], false); err != nil {
			return err
		}
		return rec(ts[mid:], false)
	}
	// The whole block already failed; if the trimmed span is the whole block
	// there is no point in repeating that request.
	sp := tagSpan(tags)
	err := rec(tags, sp.Start == 0 && sp.Count == blockCount)
	if err != nil {
		return nil, err
	}
	return plan, nil
}
