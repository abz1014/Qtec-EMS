// Package commission is the read-only commissioning help of the collector: a
// raw register dump and a per-meter commissioning report.
//
// It talks to the meter only through driver.Reader, whose method set has no
// write method and which only sends Modbus function codes 3 and 4. It takes no
// engineering decisions: it applies no plausibility thresholds, only facts the
// meter or the template state (read result, exception code, sentinel or NaN,
// the template's own min/max).
package commission

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/driver"
)

// Read result classes.
const (
	ClassOK         = "ok"
	ClassTimeout    = "timeout"
	ClassConnection = "connection_error"
	ClassCRC        = "bad_crc"
	ClassException  = "exception"
	ClassInvalid    = "invalid_request"
	ClassCancelled  = "cancelled"
	ClassSkipped    = "skipped"
)

var exceptionNames = map[uint8]string{
	0x01: "illegal function",
	0x02: "illegal data address",
	0x03: "illegal data value",
	0x04: "server device failure",
	0x05: "acknowledge",
	0x06: "server device busy",
	0x08: "memory parity error",
	0x0A: "gateway path unavailable",
	0x0B: "gateway target failed to respond",
}

// Outcome is the result of one read request (retries included).
type Outcome struct {
	Class     string
	Exception uint8         // Modbus exception code when Class is ClassException
	Detail    string        // error text for connection and invalid-request failures
	Attempts  int           // requests sent, retries included
	Elapsed   time.Duration // duration of the last attempt
	At        time.Time     // UTC time the last attempt ended
}

// OK reports whether the read succeeded.
func (o Outcome) OK() bool { return o.Class == ClassOK }

// CommFail reports a communication failure (no usable answer from the meter).
func (o Outcome) CommFail() bool {
	return o.Class == ClassTimeout || o.Class == ClassConnection || o.Class == ClassCRC
}

// GatewayFail reports exception 0x0A or 0x0B (gateway path unavailable, target
// failed to respond): the meter behind the gateway did not answer. The
// collector (poller/blockread.go) counts these as communication failures too.
func (o Outcome) GatewayFail() bool {
	return o.Class == ClassException && (o.Exception == 0x0A || o.Exception == 0x0B)
}

// Reason is the result with the error text, when there is one.
func (o Outcome) Reason() string {
	if o.Detail != "" {
		return o.Code() + ": " + o.Detail
	}
	return o.Code()
}

// Code is the short human-readable result, e.g. "ok" or "exception 0x02 (illegal data address)".
func (o Outcome) Code() string {
	if o.Class == ClassException {
		if n, ok := exceptionNames[o.Exception]; ok {
			return fmt.Sprintf("exception 0x%02X (%s)", o.Exception, n)
		}
		return fmt.Sprintf("exception 0x%02X", o.Exception)
	}
	return o.Class
}

// Stats counts what a Requester did.
type Stats struct {
	Requests    int // Read calls that sent at least one request
	Attempts    int // requests sent, retries included
	RetriesUsed int // attempts beyond the first of each Read
	OK          int
	Timeouts    int
	ConnErrors  int
	CRCErrors   int
	Exceptions  int
	Invalid     int
	Skipped     int

	// Response time over every attempt that got an answer (success or exception).
	RespN     int
	RespMin   time.Duration
	RespMax   time.Duration
	RespTotal time.Duration
}

// RespAvg is the mean response time, 0 when nothing answered.
func (s Stats) RespAvg() time.Duration {
	if s.RespN == 0 {
		return 0
	}
	return s.RespTotal / time.Duration(s.RespN)
}

// Requester sends read requests for one unit with retries, spacing and
// statistics. It is not safe for concurrent use.
type Requester struct {
	Reader  driver.Reader
	Unit    uint8
	Retries int           // retries after a timeout, connection error or bad CRC
	Delay   time.Duration // minimum spacing between requests
	// MaxCommFailures stops all further I/O after this many consecutive
	// communication failures (0 = never stop). Later reads return ClassSkipped.
	MaxCommFailures int

	Stats Stats
	// LastFailure is the most recent communication failure (timeout, connection
	// error, bad CRC or gateway exception), kept so a report can say why a run stopped.
	LastFailure Outcome

	last   time.Time
	consec int
}

// Tripped reports whether MaxCommFailures consecutive failures were reached.
func (q *Requester) Tripped() bool {
	return q.MaxCommFailures > 0 && q.consec >= q.MaxCommFailures
}

func (q *Requester) pace(ctx context.Context) error {
	if q.Delay > 0 && !q.last.IsZero() {
		if d := q.Delay - time.Since(q.last); d > 0 {
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-t.C:
			}
		}
	}
	return ctx.Err()
}

// Read reads count registers at wire address wire. Retries follow the
// collector's rule: only timeouts, connection errors and bad CRC are retried;
// an exception response is final.
func (q *Requester) Read(ctx context.Context, fc driver.FunctionCode, wire, count uint16) ([]uint16, Outcome) {
	if q.Tripped() {
		q.Stats.Skipped++
		return nil, Outcome{Class: ClassSkipped, At: time.Now().UTC()}
	}
	q.Stats.Requests++
	var out Outcome
	for i := 0; i <= q.Retries; i++ {
		if err := q.pace(ctx); err != nil {
			out.Class, out.At = ClassCancelled, time.Now().UTC()
			return nil, out
		}
		out.Attempts++
		q.Stats.Attempts++
		if i > 0 {
			q.Stats.RetriesUsed++
		}
		began := time.Now()
		words, err := q.Reader.ReadRegisters(ctx, q.Unit, fc, wire, count)
		q.last = time.Now()
		out.Elapsed, out.At = q.last.Sub(began), q.last.UTC().Truncate(time.Millisecond)
		out.Class, out.Exception, out.Detail = classify(err)

		switch out.Class {
		case ClassOK, ClassException:
			q.Stats.RespN++
			q.Stats.RespTotal += out.Elapsed
			if q.Stats.RespN == 1 || out.Elapsed < q.Stats.RespMin {
				q.Stats.RespMin = out.Elapsed
			}
			if out.Elapsed > q.Stats.RespMax {
				q.Stats.RespMax = out.Elapsed
			}
		}
		if out.Class == ClassOK {
			q.Stats.OK++
			q.consec = 0
			return words, out
		}
		if out.Class == ClassCancelled || ctx.Err() != nil {
			out.Class = ClassCancelled
			return nil, out
		}
		if !out.CommFail() {
			break
		}
	}
	switch out.Class {
	case ClassTimeout:
		q.Stats.Timeouts++
	case ClassConnection:
		q.Stats.ConnErrors++
	case ClassCRC:
		q.Stats.CRCErrors++
	case ClassException:
		q.Stats.Exceptions++
	case ClassInvalid:
		q.Stats.Invalid++
	}
	if out.CommFail() || out.GatewayFail() {
		q.LastFailure = out
		q.consec++
	} else {
		q.consec = 0
	}
	return nil, out
}

func classify(err error) (class string, exc uint8, detail string) {
	if err == nil {
		return ClassOK, 0, ""
	}
	var ex *driver.ExceptionError
	switch {
	case errors.As(err, &ex):
		return ClassException, ex.Code, ""
	case errors.Is(err, driver.ErrTimeout):
		return ClassTimeout, 0, ""
	case errors.Is(err, driver.ErrCRC):
		return ClassCRC, 0, ""
	case errors.Is(err, driver.ErrInvalidRequest):
		return ClassInvalid, 0, err.Error()
	case errors.Is(err, context.Canceled):
		return ClassCancelled, 0, ""
	default:
		return ClassConnection, 0, err.Error()
	}
}
