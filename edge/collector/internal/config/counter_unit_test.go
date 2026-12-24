package config

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

func TestCounterUnit(t *testing.T) {
	for unit, want := range map[string]struct {
		stored string
		factor int64
	}{
		"Wh": {"Wh", 1}, "kWh": {"Wh", 1000}, "MWh": {"Wh", 1000000},
		"VARh": {"VARh", 1}, "varh": {"VARh", 1}, "kVARh": {"VARh", 1000}, "kvarh": {"VARh", 1000},
		"kVArh": {"VARh", 1000}, "MVARh": {"VARh", 1000000},
		"VAh": {"VAh", 1}, "kVAh": {"VAh", 1000}, "MVAh": {"VAh", 1000000},
	} {
		stored, factor, ok := CounterUnit(unit)
		assert.True(t, ok, unit)
		assert.Equal(t, want.stored, stored, unit)
		assert.Equal(t, want.factor, factor, unit)
	}
	for _, unit := range []string{"", "GWh", "mWh", "KWh", "kwh", "KWH", "kW", "Wh ", "kVA"} {
		_, _, ok := CounterUnit(unit)
		assert.False(t, ok, "%q", unit)
	}
}

func TestConfigCheckRefusesUnknownCounterUnit(t *testing.T) {
	for _, unit := range []string{"GWh", ""} {
		tpl := &Template{
			Template: "t", Addressing: ZeroBased, WordOrder: model.BigEndian, MaxBlock: 125,
			Blocks: []Block{{Name: "energy", Function: 3, Start: 0, Count: 2, Rate: RateSlow}},
			Tags:   []Tag{{Key: "e_act_del", Block: "energy", Addr: 0, Type: model.Uint32, Unit: unit, Counter: true}},
		}
		err := tpl.validate()
		if assert.Error(t, err, unit) {
			assert.Contains(t, err.Error(), `tag "e_act_del": counter unit "`+unit+`" is not known; use Wh, kWh, MWh`)
		}
		tpl.Tags[0].Unit = "kWh"
		assert.NoError(t, tpl.validate())
		// A tag that is not a counter may carry any unit.
		tpl.Tags[0].Unit, tpl.Tags[0].Counter = unit, false
		assert.NoError(t, tpl.validate())
	}
}
