// Package poller reads device blocks and schedules polling per connection.
package poller

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/registry"
)

// Comm failure reasons.
const (
	ReasonTimeout    = "timeout"
	ReasonConnection = "connection"
	ReasonGateway    = "gateway"
	ReasonCRC        = "crc"
)

// BlockData is the result of one block read, always at full block length.
type BlockData struct {
	Words []uint16  // len == block.Count
	Valid []bool    // per register
	Time  time.Time // UTC, ms-truncated, after the last response
}

// Outcome describes how a Read went.
type Outcome struct {
	CommFail        bool
	Reason          string // timeout|connection|gateway when CommFail
	Err             error  // last error (also set for non-comm exceptions)
	Attempts        int    // requests sent, retries included
	SplitEvent      *model.Event
	ConfigErrorTags []string
}

// Pacer enforces inter_request_delay between any two requests on a connection.
type Pacer interface {
	Wait(ctx context.Context) error
}

type delayPacer struct {
	mu    sync.Mutex
	delay time.Duration
	last  time.Time
}

// NewPacer returns a Pacer that spaces consecutive Wait returns by at least delay.
func NewPacer(delay time.Duration) Pacer { return &delayPacer{delay: delay} }

func (p *delayPacer) Wait(ctx context.Context) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if p.delay > 0 && !p.last.IsZero() {
		if d := p.delay - time.Since(p.last); d > 0 {
			t := time.NewTimer(d)
			select {
			case <-ctx.Done():
				t.Stop()
				return ctx.Err()
			case <-t.C:
			}
		}
	}
	p.last = time.Now()
	return nil
}

// BlockReader reads blocks for one connection worker. Not goroutine-safe.
type BlockReader struct {
	r      driver.Reader
	retry  int
	pacer  Pacer
	connID string
	plans  map[string]*splitPlan
}

// NewBlockReader builds a BlockReader. pacer may be nil (no spacing).
func NewBlockReader(r driver.Reader, retries int, pacer Pacer, connID string) *BlockReader {
	if retries < 0 {
		retries = 0
	}
	return &BlockReader{r: r, retry: retries, pacer: pacer, connID: connID, plans: map[string]*splitPlan{}}
}

func planKey(dev *registry.Device, blk *registry.Block) string { return dev.ID + "\x00" + blk.Name }

// request sends one request with retries (timeout, connection and CRC errors only).
// Every CRC error is counted in PollErrors{type=crc} as it happens, retried
// ones included.
func (br *BlockReader) request(ctx context.Context, dev *registry.Device, blk *registry.Block,
	start, count uint16, probe bool, attempts *int) ([]uint16, error) {
	max := br.retry
	if probe {
		max = 0
	}
	var err error
	for i := 0; i <= max; i++ {
		if br.pacer != nil {
			if werr := br.pacer.Wait(ctx); werr != nil {
				return nil, werr
			}
		}
		*attempts++
		var words []uint16
		words, err = br.r.ReadRegisters(ctx, dev.UnitID, driver.FunctionCode(blk.FC), blk.WireStart+start, count)
		if err == nil {
			return words, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(err, driver.ErrCRC) {
			metrics.PollErrors.WithLabelValues(dev.ID, metrics.ErrTypeCRC).Inc()
		}
		if !errors.Is(err, driver.ErrTimeout) && !errors.Is(err, driver.ErrConnection) && !errors.Is(err, driver.ErrCRC) {
			return nil, err
		}
	}
	return nil, err
}

// Read reads blk of dev. With probe true no retries are made.
func (br *BlockReader) Read(ctx context.Context, dev *registry.Device, blk *registry.Block, probe bool) (BlockData, Outcome) {
	began := time.Now()
	data := BlockData{Words: make([]uint16, blk.Count), Valid: make([]bool, blk.Count)}
	var out Outcome

	br.read(ctx, dev, blk, probe, &data, &out)

	metrics.PollDuration.WithLabelValues(br.connID, dev.ID, blk.Name).Observe(time.Since(began).Seconds())
	if out.Err != nil && ctx.Err() == nil {
		typ := metrics.ErrTypeException
		switch {
		case errors.Is(out.Err, driver.ErrTimeout):
			typ = metrics.ErrTypeTimeout
		case errors.Is(out.Err, driver.ErrConnection), errors.Is(out.Err, driver.ErrClosed):
			typ = metrics.ErrTypeConn
		case errors.Is(out.Err, driver.ErrCRC):
			typ = "" // already counted per occurrence in request
		}
		if typ != "" {
			metrics.PollErrors.WithLabelValues(dev.ID, typ).Inc()
		}
	}
	return data, out
}

func (br *BlockReader) fail(data *BlockData, out *Outcome, err error) {
	for i := range data.Words {
		data.Words[i], data.Valid[i] = 0, false
	}
	out.Err = err
	out.SplitEvent = nil
	out.ConfigErrorTags = nil
	var ex *driver.ExceptionError
	switch {
	case errors.Is(err, driver.ErrTimeout):
		out.CommFail, out.Reason = true, ReasonTimeout
	case errors.Is(err, driver.ErrCRC):
		out.CommFail, out.Reason = true, ReasonCRC
	case errors.Is(err, driver.ErrConnection), errors.Is(err, driver.ErrClosed):
		out.CommFail, out.Reason = true, ReasonConnection
	case errors.As(err, &ex) && ex.IsGatewayFailure():
		out.CommFail, out.Reason = true, ReasonGateway
	}
}

func (br *BlockReader) read(ctx context.Context, dev *registry.Device, blk *registry.Block, probe bool,
	data *BlockData, out *Outcome) {
	key := planKey(dev, blk)
	fill := func(start uint16, words []uint16) {
		copy(data.Words[start:], words)
		for i := range words {
			data.Valid[int(start)+i] = true
		}
	}
	readSpan := func(start, count uint16) error {
		w, err := br.request(ctx, dev, blk, start, count, probe, &out.Attempts)
		if err != nil {
			return err
		}
		fill(start, w)
		return nil
	}

	if plan, ok := br.plans[key]; ok {
		for _, sp := range plan.Spans {
			if err := readSpan(sp.Start, sp.Count); err != nil {
				if isIllegalAddress(err) {
					// Device changed behaviour: drop the plan and re-plan below.
					delete(br.plans, key)
					for i := range data.Valid {
						data.Words[i], data.Valid[i] = 0, false
					}
					br.read(ctx, dev, blk, probe, data, out)
					return
				}
				br.fail(data, out, err)
				return
			}
			data.Time = model.Now()
		}
		out.ConfigErrorTags = append([]string(nil), plan.ConfigErr...)
		if data.Time.IsZero() {
			data.Time = model.Now()
		}
		return
	}

	err := readSpan(0, blk.Count)
	if err == nil {
		data.Time = model.Now()
		return
	}
	if !isIllegalAddress(err) {
		br.fail(data, out, err)
		return
	}
	tags := sortedTags(blk.Tags)
	if len(tags) == 0 {
		br.fail(data, out, err)
		return
	}
	// Whole block rejected: discard anything and bisect.
	plan, err := computeSplit(tags, blk.Count, readSpan)
	if err != nil {
		br.fail(data, out, err)
		return
	}
	data.Time = model.Now()
	br.plans[key] = plan
	out.ConfigErrorTags = append([]string(nil), plan.ConfigErr...)
	spans := make([][]int, 0, len(plan.Spans))
	for _, sp := range plan.Spans {
		spans = append(spans, []int{int(blk.Start1) + int(sp.Start), int(sp.Count)})
	}
	id := dev.ID
	ev := model.NewEvent(model.EventBlockSplit, &id, map[string]any{
		"block":             blk.Name,
		"spans":             spans,
		"config_error_tags": append([]string{}, plan.ConfigErr...),
	})
	out.SplitEvent = &ev
	metrics.BlockSplit.WithLabelValues(dev.ID, blk.Name).Inc()
}
