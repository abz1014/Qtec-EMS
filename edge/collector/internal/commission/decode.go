package commission

import (
	"fmt"
	"strconv"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/decode"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// Decoded is a template point decoded from raw words.
type Decoded struct {
	Quality string   // model quality name: good, bad_value, config_error
	Float   *float64 // final value when quality is good
	Text    string   // value as text ("" when no value)
	Lead    *bool    // pf4q only: true = leading
	Reason  string   // why the quality is not good, from the decoder and template only
}

// DecodeTag decodes words with the template's own rules (the same decoder the
// collector uses). When the decoder rejects the value because it is outside
// the template's own min/max, Reason says so and Text still shows the value
// that was read.
func DecodeTag(t config.Tag, words []uint16, wo model.WordOrder) Decoded {
	spec := decode.TagSpec{Type: t.Type, Scale: t.Scale, Min: t.Min, Max: t.Max}
	res, err := decode.Decode(spec, words, wo)
	d := Decoded{Quality: res.Quality.String(), Float: res.Float, Lead: res.Lead}
	switch {
	case err != nil:
		d.Reason = err.Error()
	case res.Quality == model.QualityGood:
		d.Text = formatValue(t, res)
	default:
		free := spec
		free.Min, free.Max = nil, nil
		if r2, e2 := decode.Decode(free, words, wo); e2 == nil && r2.Quality == model.QualityGood {
			d.Text = formatValue(t, r2)
			d.Reason = "outside the template's own range " + rangeText(t.Min, t.Max)
		} else if t.Type == model.PF4Q {
			d.Reason = "not a valid number (sentinel, NaN or Inf) or outside the pf4q encoding"
		} else {
			d.Reason = "not a valid number (sentinel, NaN or Inf)"
		}
	}
	return d
}

func rangeText(min, max *float64) string {
	lo, hi := "-inf", "+inf"
	if min != nil {
		lo = strconv.FormatFloat(*min, 'g', -1, 64)
	}
	if max != nil {
		hi = strconv.FormatFloat(*max, 'g', -1, 64)
	}
	return "[" + lo + " .. " + hi + "]"
}

func formatValue(t config.Tag, r decode.Result) string {
	if r.Float == nil {
		return ""
	}
	scale := t.Scale
	if scale == 0 {
		scale = 1
	}
	if r.Int != nil && scale == 1 {
		return strconv.FormatInt(*r.Int, 10)
	}
	switch t.Type {
	case model.Float32, model.PF4Q:
		return strconv.FormatFloat(*r.Float, 'g', 7, 64)
	}
	// Whole-number types are never written with an exponent: a serial number of
	// 1,234,567 is "1234567", not "1.234567e+06".
	return strconv.FormatFloat(*r.Float, 'f', -1, 64)
}

// ScaleOf is the effective scale of a tag (the template's 0 means 1).
func ScaleOf(t config.Tag) float64 {
	if t.Scale == 0 {
		return 1
	}
	return t.Scale
}

// WireAddr converts a template register number to the wire address.
func WireAddr(a config.Addressing, reg int) (uint16, error) {
	w := reg
	if a == config.OneBased {
		w--
	}
	if w < 0 || w > 0xFFFF {
		return 0, fmt.Errorf("register %d is outside the Modbus address space (%s)", reg, a)
	}
	return uint16(w), nil
}

// RegFromWire converts a wire address back to the register number.
func RegFromWire(a config.Addressing, wire int) int {
	if a == config.OneBased {
		return wire + 1
	}
	return wire
}
