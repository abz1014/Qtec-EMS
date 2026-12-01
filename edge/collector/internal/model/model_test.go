package model

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestNewEvent(t *testing.T) {
	dev := "mtr-10"
	e := NewEvent(EventCommFail, &dev, nil)
	require.Equal(t, time.UTC, e.Time.Location())
	require.Equal(t, e.Time, e.Time.Truncate(time.Millisecond))
	require.Equal(t, uuidVersion7, int(e.ID.Version()))
	require.NotNil(t, e.Detail)
	require.Empty(t, e.Detail)
	require.Equal(t, &dev, e.DeviceID)
	require.Equal(t, "comm_fail", e.Kind)

	e2 := NewEvent(EventServiceStart, nil, map[string]any{"v": 1})
	require.Nil(t, e2.DeviceID)
	require.NotEqual(t, e.ID, e2.ID)
	require.Equal(t, 1, e2.Detail["v"])
}

const uuidVersion7 = 7

func TestNow(t *testing.T) {
	n := Now()
	require.Equal(t, time.UTC, n.Location())
	require.Zero(t, n.Nanosecond()%int(time.Millisecond))
}

func TestDataTypeWords(t *testing.T) {
	cases := map[DataType]int{Int16: 1, Uint16: 1, Int32: 2, Uint32: 2, Float32: 2, PF4Q: 2, Int64: 4, DataType("x"): 0}
	for d, w := range cases {
		require.Equal(t, w, d.Words(), string(d))
	}
}

func TestParseDataType(t *testing.T) {
	for _, s := range []string{"int16", "uint16", "int32", "uint32", "int64", "float32", "pf4q"} {
		d, err := ParseDataType(s)
		require.NoError(t, err, s)
		require.Equal(t, DataType(s), d)
	}
	for _, s := range []string{"", "float64", "INT16", "bool"} {
		_, err := ParseDataType(s)
		require.Error(t, err, s)
	}
}

func TestParseWordOrder(t *testing.T) {
	for _, s := range []string{"big_endian", "word_swap", "byte_swap", "word_byte_swap"} {
		w, err := ParseWordOrder(s)
		require.NoError(t, err, s)
		require.True(t, w.Valid())
	}
	for _, s := range []string{"", "little_endian", "ABCD"} {
		_, err := ParseWordOrder(s)
		require.Error(t, err, s)
	}
}

func TestQualityString(t *testing.T) {
	require.Equal(t, uint8(0), uint8(QualityGood))
	require.Equal(t, uint8(4), uint8(QualityConfigError))
	require.Equal(t, "good", QualityGood.String())
	require.Equal(t, "stale", QualityStale.String())
	require.Equal(t, "comm_fail", QualityCommFail.String())
	require.Equal(t, "bad_value", QualityBadValue.String())
	require.Equal(t, "config_error", QualityConfigError.String())
	require.Equal(t, "quality(9)", Quality(9).String())
}

func TestBatch(t *testing.T) {
	var a Batch
	require.Zero(t, a.Len())
	a.Samples = append(a.Samples, Sample{TagKey: "i_a"})
	b := Batch{
		Counters: []CounterReading{{TagKey: "e"}, {TagKey: "f"}},
		Events:   []Event{NewEvent(EventServiceStart, nil, nil)},
	}
	a.Append(b)
	require.Equal(t, 4, a.Len())
	require.Len(t, a.Counters, 2)
	require.Len(t, a.Events, 1)
}

func TestTrunc(t *testing.T) {
	loc := time.FixedZone("x", 5*3600)
	in := time.Date(2026, 1, 2, 8, 4, 5, 123456789, loc)
	got := Trunc(in)
	require.Equal(t, time.UTC, got.Location())
	require.True(t, got.Equal(time.Date(2026, 1, 2, 3, 4, 5, 123000000, time.UTC)))
	require.Equal(t, got, Trunc(got))
	n := Now()
	require.Equal(t, n, Trunc(n))
}

func TestNewEventClonesDetail(t *testing.T) {
	d := map[string]any{"a": 1}
	e := NewEvent(EventServiceStart, nil, d)
	d["a"] = 2
	d["b"] = 3
	require.Equal(t, map[string]any{"a": 1}, e.Detail)
	e.Detail["c"] = 4
	require.NotContains(t, d, "c")
}

func TestBatchAppendNoAliasing(t *testing.T) {
	base := make([]Sample, 1, 10) // spare capacity: a plain append would write into it
	base[0] = Sample{TagKey: "a"}
	a := Batch{Samples: base}
	snapshot := a // shares base's backing array
	a.Append(Batch{Samples: []Sample{{TagKey: "b"}}})
	other := snapshot
	other.Append(Batch{Samples: []Sample{{TagKey: "c"}}})
	require.Equal(t, "b", a.Samples[1].TagKey)
	require.Equal(t, "c", other.Samples[1].TagKey)
	require.Len(t, snapshot.Samples, 1)
	require.Equal(t, Sample{}, base[:2][1], "receiver's old backing array must stay untouched")
}

func TestQualityPersistable(t *testing.T) {
	for q, want := range map[Quality]bool{
		QualityGood: true, QualityStale: false, QualityCommFail: true,
		QualityBadValue: true, QualityConfigError: true, Quality(5): false, Quality(255): false,
	} {
		require.Equal(t, want, q.Persistable(), q.String())
	}
}
