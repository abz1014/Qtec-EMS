package model

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestAggregateValid(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	good := Aggregate{
		Bucket: time.Date(2026, 1, 2, 3, 4, 0, 0, time.UTC), DeviceID: "d", TagKey: "k",
		Avg: f(1), Min: f(0), Max: f(2), NGood: 2, NTotal: 3, Quality: QualityGood,
	}
	require.NoError(t, good.Valid())

	empty := good
	empty.Avg, empty.Min, empty.Max, empty.NGood, empty.Quality = nil, nil, nil, 0, QualityCommFail
	require.NoError(t, empty.Valid())

	cases := map[string]func(a *Aggregate){
		"negative":      func(a *Aggregate) { a.NGood = -1 },
		"good>total":    func(a *Aggregate) { a.NGood = 4 },
		"zero but avg":  func(a *Aggregate) { a.NGood = 0 },
		"nil avg":       func(a *Aggregate) { a.Avg = nil },
		"nil min":       func(a *Aggregate) { a.Min = nil },
		"nil max":       func(a *Aggregate) { a.Max = nil },
		"stale quality": func(a *Aggregate) { a.Quality = QualityStale },
		"not minute":    func(a *Aggregate) { a.Bucket = a.Bucket.Add(time.Second) },
		"not utc":       func(a *Aggregate) { a.Bucket = a.Bucket.In(time.FixedZone("x", 3600)) },
	}
	for name, mut := range cases {
		a := good
		mut(&a)
		require.Error(t, a.Valid(), name)
	}
}

func TestBatchAggregates(t *testing.T) {
	a := Batch{Aggregates: make([]Aggregate, 1, 10)}
	var b Batch
	b.Append(a)
	b.Append(Batch{Aggregates: []Aggregate{{TagKey: "x"}}})
	require.Equal(t, 2, b.Len())
	require.Len(t, a.Aggregates, 1)
	a.Aggregates = append(a.Aggregates, Aggregate{TagKey: "y"})
	require.Equal(t, "x", b.Aggregates[1].TagKey)
}
