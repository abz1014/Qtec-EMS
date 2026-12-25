package decode

import (
	"math"
	"math/big"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func TestWholeRounding(t *testing.T) {
	half := big.NewRat(1, 2)
	for _, c := range []struct {
		v    int64
		m    *big.Rat
		want int64
	}{
		{5, half, 3}, {-5, half, -3}, // half rounds away from zero
		{4, big.NewRat(1, 10), 0}, {5, big.NewRat(1, 10), 1}, {14, big.NewRat(1, 10), 1},
		{1, big.NewRat(2, 3), 1}, {1, big.NewRat(1, 3), 0},
		{123456, big.NewRat(100, 1), 12345600},
		// Above 2^53, where float arithmetic would lose the last digits.
		{9007199254740993, big.NewRat(1000, 1), 9007199254740993000},
		{math.MaxInt64, big.NewRat(1, 1), math.MaxInt64},
	} {
		got, ok := Whole(c.v, c.m)
		assert.True(t, ok)
		assert.Equal(t, c.want, got, "%d x %s", c.v, c.m)
	}
	_, ok := Whole(math.MaxInt64/1000+1, big.NewRat(1000, 1))
	assert.False(t, ok, "overflow")
	_, ok = Whole(math.MinInt64/1000-1, big.NewRat(1000, 1))
	assert.False(t, ok, "negative overflow")
}

func TestDecodeCounter(t *testing.T) {
	spec := TagSpec{Type: model.Int64, Counter: big.NewRat(1000, 1)}
	r, err := Decode(spec, []uint16{0, 0, 0, 12345}, model.BigEndian)
	require.NoError(t, err)
	require.NotNil(t, r.Int)
	assert.Equal(t, int64(12345000), *r.Int)
	assert.Equal(t, float64(12345000), *r.Float)

	// Overflow is a bad value with no number.
	r, err = Decode(spec, []uint16{0x7FFF, 0xFFFF, 0xFFFF, 0xFFFF}, model.BigEndian)
	require.NoError(t, err)
	assert.Equal(t, model.QualityBadValue, r.Quality)
	assert.Nil(t, r.Int)
	assert.Nil(t, r.Float)

	// Signed types keep their sign; Min applies in the template unit.
	spec = TagSpec{Type: model.Int16, Counter: big.NewRat(1000, 1)}
	r, err = Decode(spec, []uint16{0xFFFF}, model.BigEndian)
	require.NoError(t, err)
	assert.Equal(t, int64(-1000), *r.Int)
	zero := 0.0
	spec.Min = &zero
	r, err = Decode(spec, []uint16{0xFFFF}, model.BigEndian)
	require.NoError(t, err)
	assert.Equal(t, model.QualityBadValue, r.Quality)
}
