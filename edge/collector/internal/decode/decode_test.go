package decode

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func fp(v float64) *float64 { return &v }

func TestDecodeGood(t *testing.T) {
	tests := []struct {
		name  string
		spec  TagSpec
		words []uint16
		wo    model.WordOrder
		f     float64
		i     *int64
	}{
		{"f32 big", TagSpec{Type: model.Float32}, []uint16{0x4248, 0x0000}, model.BigEndian, 50, nil},
		{"f32 wordswap", TagSpec{Type: model.Float32}, []uint16{0x0000, 0x4248}, model.WordSwap, 50, nil},
		{"f32 byteswap", TagSpec{Type: model.Float32}, []uint16{0x4842, 0x0000}, model.ByteSwap, 50, nil},
		{"f32 wordbyteswap", TagSpec{Type: model.Float32}, []uint16{0x0000, 0x4842}, model.WordByteSwap, 50, nil},
		{"int64 big", TagSpec{Type: model.Int64}, []uint16{0, 0, 0x0012, 0xD687}, model.BigEndian, 1234567, ptr(1234567)},
		{"int64 wordswap", TagSpec{Type: model.Int64}, []uint16{0xD687, 0x0012, 0, 0}, model.WordSwap, 1234567, ptr(1234567)},
		{"int64 byteswap", TagSpec{Type: model.Int64}, []uint16{0, 0, 0x1200, 0x87D6}, model.ByteSwap, 1234567, ptr(1234567)},
		{"int64 wordbyteswap", TagSpec{Type: model.Int64}, []uint16{0x87D6, 0x1200, 0, 0}, model.WordByteSwap, 1234567, ptr(1234567)},
		{"int64 scaled", TagSpec{Type: model.Int64, Scale: 0.5}, []uint16{0, 0, 0, 10}, model.BigEndian, 5, ptr(10)},
		{"int16 -5", TagSpec{Type: model.Int16}, []uint16{0xFFFB}, model.BigEndian, -5, nil},
		{"int16 byteswap", TagSpec{Type: model.Int16}, []uint16{0xFBFF}, model.ByteSwap, -5, nil},
		{"int16 wbs", TagSpec{Type: model.Int16}, []uint16{0xFBFF}, model.WordByteSwap, -5, nil},
		{"int16 wordswap noop", TagSpec{Type: model.Int16}, []uint16{0xFFFB}, model.WordSwap, -5, nil},
		{"uint16 65000", TagSpec{Type: model.Uint16}, []uint16{65000}, model.BigEndian, 65000, nil},
		{"int32 -100000", TagSpec{Type: model.Int32}, []uint16{0xFFFE, 0x7960}, model.BigEndian, -100000, nil},
		{"uint32 3e9", TagSpec{Type: model.Uint32}, []uint16{0xB2D0, 0x5E00}, model.BigEndian, 3000000000, nil},
		{"uint16 scale", TagSpec{Type: model.Uint16, Scale: 0.1}, []uint16{2305}, model.BigEndian, 230.5, nil},
		{"min/max inside", TagSpec{Type: model.Float32, Min: fp(42), Max: fp(70)}, []uint16{0x4248, 0}, model.BigEndian, 50, nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r, err := Decode(tc.spec, tc.words, tc.wo)
			require.NoError(t, err)
			assert.Equal(t, model.QualityGood, r.Quality)
			require.NotNil(t, r.Float)
			assert.InDelta(t, tc.f, *r.Float, 1e-6)
			if tc.i == nil {
				assert.Nil(t, r.Int)
			} else {
				require.NotNil(t, r.Int)
				assert.Equal(t, *tc.i, *r.Int)
			}
			assert.Nil(t, r.Lead)
		})
	}
}

func ptr(v int64) *int64 { return &v }

func TestDecodeBad(t *testing.T) {
	tests := []struct {
		name  string
		spec  TagSpec
		words []uint16
	}{
		{"int16 sentinel", TagSpec{Type: model.Int16}, []uint16{0x8000}},
		{"uint16 sentinel", TagSpec{Type: model.Uint16}, []uint16{0xFFFF}},
		{"int32 sentinel", TagSpec{Type: model.Int32}, []uint16{0x8000, 0}},
		{"uint32 sentinel", TagSpec{Type: model.Uint32}, []uint16{0xFFFF, 0xFFFF}},
		{"int64 sentinel", TagSpec{Type: model.Int64}, []uint16{0x8000, 0, 0, 0}},
		{"float32 sentinel", TagSpec{Type: model.Float32}, []uint16{0xFFC0, 0}},
		{"pf4q sentinel", TagSpec{Type: model.PF4Q}, []uint16{0xFFC0, 0}},
		{"NaN", TagSpec{Type: model.Float32}, []uint16{0x7FC0, 0}},
		{"+Inf", TagSpec{Type: model.Float32}, []uint16{0x7F80, 0}},
		{"-Inf", TagSpec{Type: model.Float32}, []uint16{0xFF80, 0}},
		{"pf4q NaN", TagSpec{Type: model.PF4Q}, []uint16{0x7FC0, 0}},
		{"pf4q 2.5", TagSpec{Type: model.PF4Q}, []uint16{0x4020, 0}},
		{"pf4q -2.5", TagSpec{Type: model.PF4Q}, []uint16{0xC020, 0}},
		{"freq below min", TagSpec{Type: model.Float32, Min: fp(42)}, []uint16{0x4224, 0}},
		{"above max", TagSpec{Type: model.Float32, Max: fp(40)}, []uint16{0x4248, 0}},
		{"int16 -1 below 0", TagSpec{Type: model.Int16, Min: fp(0)}, []uint16{0xFFFF}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r, err := Decode(tc.spec, tc.words, model.BigEndian)
			require.NoError(t, err)
			assert.Equal(t, model.QualityBadValue, r.Quality)
			assert.Nil(t, r.Float)
			assert.Nil(t, r.Int)
			assert.Nil(t, r.Lead)
		})
	}
}

func TestSentinelAfterWordOrder(t *testing.T) {
	// uint32 sentinel is order independent; int32 0x80000000 in word_swap arrives as [0, 0x8000].
	r, err := Decode(TagSpec{Type: model.Int32}, []uint16{0, 0x8000}, model.WordSwap)
	require.NoError(t, err)
	assert.Equal(t, model.QualityBadValue, r.Quality)
	// and the same words in big_endian are a normal value
	r, err = Decode(TagSpec{Type: model.Int32}, []uint16{0, 0x8000}, model.BigEndian)
	require.NoError(t, err)
	assert.Equal(t, model.QualityGood, r.Quality)
}

func TestPF4Q(t *testing.T) {
	tests := []struct {
		name  string
		words []uint16
		pf    float64
		lead  bool
	}{
		{"0.92 lag", []uint16{0x3F6B, 0x851F}, 0.92, false},
		{"1.05 lead", []uint16{0x3F86, 0x6666}, 0.95, true},
		{"-1.05 lead", []uint16{0xBF86, 0x6666}, -0.95, true},
		{"unity", []uint16{0x3F80, 0}, 1, false},
		{"-unity", []uint16{0xBF80, 0}, -1, false},
		{"-0.5 lag", []uint16{0xBF00, 0}, -0.5, false},
		{"zero", []uint16{0, 0}, 0, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r, err := Decode(TagSpec{Type: model.PF4Q}, tc.words, model.BigEndian)
			require.NoError(t, err)
			require.Equal(t, model.QualityGood, r.Quality)
			require.NotNil(t, r.Float)
			require.NotNil(t, r.Lead)
			assert.Equal(t, tc.lead, *r.Lead)
			assert.InDelta(t, tc.pf, *r.Float, 1e-6)
		})
	}
}

func TestPF4QLeadValues(t *testing.T) {
	// 1.05 = 0x3F866666, -1.05 = 0xBF866666
	r, err := Decode(TagSpec{Type: model.PF4Q}, []uint16{0x3F86, 0x6666}, model.BigEndian)
	require.NoError(t, err)
	assert.InDelta(t, 0.95, *r.Float, 1e-6)
	assert.True(t, *r.Lead)

	r, err = Decode(TagSpec{Type: model.PF4Q}, []uint16{0xBF86, 0x6666}, model.BigEndian)
	require.NoError(t, err)
	assert.InDelta(t, -0.95, *r.Float, 1e-6)
	assert.True(t, *r.Lead)

	// range check applies after transform: PF -1..1
	r, err = Decode(TagSpec{Type: model.PF4Q, Min: fp(-1), Max: fp(1)}, []uint16{0x3F86, 0x6666}, model.BigEndian)
	require.NoError(t, err)
	assert.Equal(t, model.QualityGood, r.Quality)
}

func TestDecodeErrors(t *testing.T) {
	tests := []struct {
		name  string
		spec  TagSpec
		words []uint16
		wo    model.WordOrder
	}{
		{"too few", TagSpec{Type: model.Float32}, []uint16{1}, model.BigEndian},
		{"too many", TagSpec{Type: model.Uint16}, []uint16{1, 2}, model.BigEndian},
		{"nil words", TagSpec{Type: model.Int64}, nil, model.BigEndian},
		{"bad type", TagSpec{Type: "bogus"}, []uint16{1}, model.BigEndian},
		{"bad order", TagSpec{Type: model.Uint16}, []uint16{1}, "nope"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r, err := Decode(tc.spec, tc.words, tc.wo)
			require.Error(t, err)
			assert.Equal(t, model.QualityConfigError, r.Quality)
			assert.Nil(t, r.Float)
			assert.Nil(t, r.Int)
		})
	}
}
