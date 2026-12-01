package model

import (
	"fmt"
	"slices"
	"time"
)

// DataType is the raw register encoding of a tag.
type DataType string

// Supported data types.
const (
	// Int16 is a signed 16-bit integer (1 register).
	Int16 DataType = "int16"
	// Uint16 is an unsigned 16-bit integer (1 register).
	Uint16 DataType = "uint16"
	// Int32 is a signed 32-bit integer (2 registers).
	Int32 DataType = "int32"
	// Uint32 is an unsigned 32-bit integer (2 registers).
	Uint32 DataType = "uint32"
	// Int64 is a signed 64-bit integer (4 registers).
	Int64 DataType = "int64"
	// Float32 is an IEEE-754 single (2 registers).
	Float32 DataType = "float32"
	// PF4Q is the Schneider four-quadrant power factor encoded as float32 (2 registers).
	PF4Q DataType = "pf4q"
)

// Words returns the number of 16-bit registers the type occupies, or 0 if the type is invalid.
func (d DataType) Words() int {
	switch d {
	case Int16, Uint16:
		return 1
	case Int32, Uint32, Float32, PF4Q:
		return 2
	case Int64:
		return 4
	default:
		return 0
	}
}

// Valid reports whether d is a supported data type.
func (d DataType) Valid() bool { return d.Words() > 0 }

// ParseDataType validates s and returns it as a DataType.
func ParseDataType(s string) (DataType, error) {
	d := DataType(s)
	if !d.Valid() {
		return "", fmt.Errorf("model: unknown data type %q (want int16, uint16, int32, uint32, int64, float32 or pf4q)", s)
	}
	return d, nil
}

// WordOrder describes how the 16-bit words/bytes of a multi-register value are arranged.
type WordOrder string

// Supported word orders.
const (
	// BigEndian is ABCD: most significant word first, big-endian bytes.
	BigEndian WordOrder = "big_endian"
	// WordSwap is CDAB: words swapped, bytes within a word big-endian.
	WordSwap WordOrder = "word_swap"
	// ByteSwap is BADC: word order kept, bytes swapped within each word.
	ByteSwap WordOrder = "byte_swap"
	// WordByteSwap is DCBA: fully reversed.
	WordByteSwap WordOrder = "word_byte_swap"
)

// Valid reports whether w is a supported word order.
func (w WordOrder) Valid() bool {
	switch w {
	case BigEndian, WordSwap, ByteSwap, WordByteSwap:
		return true
	default:
		return false
	}
}

// ParseWordOrder validates s and returns it as a WordOrder.
func ParseWordOrder(s string) (WordOrder, error) {
	w := WordOrder(s)
	if !w.Valid() {
		return "", fmt.Errorf("model: unknown word order %q (want big_endian, word_swap, byte_swap or word_byte_swap)", s)
	}
	return w, nil
}

// Now returns the current time in UTC truncated to the millisecond.
func Now() time.Time { return Trunc(time.Now()) }

// Trunc returns t in UTC truncated to the millisecond. Every timestamp stored
// or buffered must pass through Trunc (or Now) so keys stay bit-identical
// across the SQLite to PostgreSQL replay, which is what makes it idempotent.
func Trunc(t time.Time) time.Time { return t.UTC().Truncate(time.Millisecond) }

// Sample is one analog reading. A nil Value means no usable value (see Quality).
type Sample struct {
	Time     time.Time
	DeviceID string
	TagKey   string
	Value    *float64
	Quality  Quality
}

// CounterReading is one cumulative-counter reading. A nil Value means no usable value.
type CounterReading struct {
	Time     time.Time
	DeviceID string
	TagKey   string
	Value    *int64
	Quality  Quality
}

// Aggregate is the 1-minute aggregate of one analog tag. Bucket is the UTC
// minute start. Avg, Min and Max cover the good samples of the minute and are
// nil when there were none (NGood == 0). Quality is QualityGood if NGood > 0,
// otherwise the last non-good persistable code observed in the minute
// (QualityCommFail, QualityBadValue or QualityConfigError).
type Aggregate struct {
	Bucket   time.Time
	DeviceID string
	TagKey   string
	Avg      *float64
	Min      *float64
	Max      *float64
	NGood    int32
	NTotal   int32
	Quality  Quality
}

// Valid checks the invariants of an Aggregate.
func (a Aggregate) Valid() error {
	if a.NGood < 0 {
		return fmt.Errorf("model: aggregate %s/%s: n_good %d is negative", a.DeviceID, a.TagKey, a.NGood)
	}
	if a.NGood > a.NTotal {
		return fmt.Errorf("model: aggregate %s/%s: n_good %d exceeds n_total %d", a.DeviceID, a.TagKey, a.NGood, a.NTotal)
	}
	none := a.NGood == 0
	if none != (a.Avg == nil) || none != (a.Min == nil) || none != (a.Max == nil) {
		return fmt.Errorf("model: aggregate %s/%s: avg/min/max must be nil exactly when n_good is 0", a.DeviceID, a.TagKey)
	}
	if !a.Quality.Persistable() {
		return fmt.Errorf("model: aggregate %s/%s: quality %s is not persistable", a.DeviceID, a.TagKey, a.Quality)
	}
	if a.Bucket.Location() != time.UTC || !a.Bucket.Equal(a.Bucket.Truncate(time.Minute)) {
		return fmt.Errorf("model: aggregate %s/%s: bucket %s is not a minute-aligned UTC time", a.DeviceID, a.TagKey, a.Bucket)
	}
	return nil
}

// Batch is a group of rows written or buffered together.
type Batch struct {
	Samples    []Sample
	Counters   []CounterReading
	Events     []Event
	Aggregates []Aggregate
}

// Len returns the total number of rows in the batch.
func (b Batch) Len() int { return len(b.Samples) + len(b.Counters) + len(b.Events) + len(b.Aggregates) }

// Append adds all rows of other to b. The result never shares backing arrays
// with the previous slices of b or with other: appending to b later cannot
// overwrite another Batch that was copied from b before.
func (b *Batch) Append(other Batch) {
	b.Samples = slices.Concat(b.Samples, other.Samples)
	b.Counters = slices.Concat(b.Counters, other.Counters)
	b.Events = slices.Concat(b.Events, other.Events)
	b.Aggregates = slices.Concat(b.Aggregates, other.Aggregates)
}
