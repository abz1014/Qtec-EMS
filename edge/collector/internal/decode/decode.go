// Package decode turns Modbus register words into typed values plus a quality.
// It is pure: no I/O, no shared state.
//
// Pipeline order: word count check, word order, raw value by type, sentinel
// check (bad_value, no value), NaN/Inf check for floats (bad_value), scale,
// pf4q transform, min/max range check (bad_value, value withheld).
//
// Word orders. Registers are W0..Wn-1 as received, each with bytes hi,lo.
// For 32-bit values (W0,W1):
//
//	big_endian     ABCD: W0 then W1
//	word_swap      CDAB: W1 then W0
//	byte_swap      BADC: each word byte-swapped, word order kept
//	word_byte_swap DCBA: both word order reversed and bytes swapped
//
// For 64-bit values (W0..W3) the same rules apply: big_endian keeps W0..W3,
// word_swap reverses the four words, byte_swap swaps bytes within each word,
// word_byte_swap does both. For 16-bit values byte_swap and word_byte_swap swap
// the two bytes; the other orders leave the word unchanged.
package decode

import (
	"fmt"
	"math"
	"math/big"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// TagSpec is the decode-relevant part of a tag definition.
type TagSpec struct {
	Type  model.DataType
	Scale float64  // 0 means 1
	Min   *float64 // optional lower bound on the final value
	Max   *float64 // optional upper bound on the final value
	// Counter, when set, makes this an energy counter: the value is raw x
	// Counter as an exact whole number (half rounds away from zero). Counter
	// is scale x the unit factor. Min and Max still apply in the template unit.
	Counter *big.Rat
}

// Result is the decoded value. Float and Int are nil unless Quality is good.
// Int is set for counters (spec.Counter: the stored whole number, equal to
// Float) and for int64 (raw, unscaled); Lead only for pf4q.
type Result struct {
	Float   *float64
	Int     *int64
	Lead    *bool
	Quality model.Quality
}

const (
	sentinelFloat32 = 0xFFC00000
	sentinelInt64   = 0x8000000000000000
)

func bad() Result { return Result{Quality: model.QualityBadValue} }

func cfgErr(format string, a ...any) (Result, error) {
	return Result{Quality: model.QualityConfigError}, fmt.Errorf("decode: "+format, a...)
}

// Decode decodes words according to spec and word order wo.
// An error is returned only for configuration/programming faults (wrong word
// count, invalid type or word order); the Result then has QualityConfigError.
func Decode(spec TagSpec, words []uint16, wo model.WordOrder) (Result, error) {
	n := spec.Type.Words()
	if n == 0 {
		return cfgErr("invalid data type %q", spec.Type)
	}
	if !wo.Valid() {
		return cfgErr("invalid word order %q", wo)
	}
	if len(words) != n {
		return cfgErr("type %s needs %d words, got %d", spec.Type, n, len(words))
	}
	scale := spec.Scale
	if scale == 0 {
		scale = 1
	}

	raw := assemble(words, wo)

	var res Result
	var f float64
	switch spec.Type {
	case model.Int16:
		if raw == 0x8000 {
			return bad(), nil
		}
		f = float64(int16(raw))
	case model.Uint16:
		if raw == 0xFFFF {
			return bad(), nil
		}
		f = float64(uint16(raw))
	case model.Int32:
		if raw == 0x80000000 {
			return bad(), nil
		}
		f = float64(int32(raw))
	case model.Uint32:
		if raw == 0xFFFFFFFF {
			return bad(), nil
		}
		f = float64(uint32(raw))
	case model.Int64:
		if raw == sentinelInt64 {
			return bad(), nil
		}
		iv := int64(raw)
		res.Int = &iv
		f = float64(iv)
	case model.Float32, model.PF4Q:
		if raw == sentinelFloat32 {
			return bad(), nil
		}
		x := float64(math.Float32frombits(uint32(raw)))
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return bad(), nil
		}
		f = x
	}

	f *= scale

	if spec.Type == model.PF4Q {
		pf, lead, ok := pf4q(f)
		if !ok {
			return bad(), nil
		}
		f = pf
		res.Lead = &lead
	}

	if (spec.Min != nil && f < *spec.Min) || (spec.Max != nil && f > *spec.Max) {
		return bad(), nil
	}
	if spec.Counter != nil {
		v, ok := Whole(signed(spec.Type, raw), spec.Counter)
		if !ok {
			return bad(), nil
		}
		res.Int = &v
		f = float64(v)
	}
	res.Float = &f
	res.Quality = model.QualityGood
	return res, nil
}

// signed reads the raw bit pattern of an integer type as its value.
func signed(t model.DataType, raw uint64) int64 {
	switch t {
	case model.Int16:
		return int64(int16(raw))
	case model.Int32:
		return int64(int32(raw))
	default: // uint16 and uint32 fit; int64 is its own bit pattern
		return int64(raw)
	}
}

// Whole returns v x m rounded to the nearest whole number, half away from
// zero. ok is false when the result does not fit int64.
func Whole(v int64, m *big.Rat) (int64, bool) {
	num := new(big.Int).Mul(big.NewInt(v), m.Num())
	q, r := new(big.Int).QuoRem(num, m.Denom(), new(big.Int))
	if r.Abs(r).Lsh(r, 1).Cmp(m.Denom()) >= 0 {
		q.Add(q, big.NewInt(int64(num.Sign())))
	}
	return q.Int64(), q.IsInt64()
}

// pf4q converts the Schneider four-quadrant encoding to a power factor.
// ok is false when |x| > 2.
func pf4q(x float64) (pf float64, lead, ok bool) {
	switch {
	case x > 2 || x < -2:
		return 0, false, false
	case x > 1:
		return 2 - x, true, true
	case x < -1:
		return -2 - x, true, true
	default:
		return x, false, true
	}
}

// assemble applies the word order and returns the raw bit pattern, right-aligned.
func assemble(words []uint16, wo model.WordOrder) uint64 {
	swapBytes := wo == model.ByteSwap || wo == model.WordByteSwap
	swapWords := wo == model.WordSwap || wo == model.WordByteSwap
	n := len(words)
	var v uint64
	for i := 0; i < n; i++ {
		w := words[i]
		if swapWords {
			w = words[n-1-i]
		}
		if swapBytes {
			w = w<<8 | w>>8
		}
		v = v<<16 | uint64(w)
	}
	return v
}
