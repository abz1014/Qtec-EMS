package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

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
			want := `tag "e_act_del": counter unit "GWh" is not known; use Wh, kWh, MWh`
			if unit == "" {
				want = `tag "e_act_del": No unit is set; a counter needs Wh, kWh, MWh`
			}
			assert.Contains(t, err.Error(), want)
			assert.Contains(t, err.Error(), `template "t"`)
			if unit != "" {
				assert.Contains(t, err.Error(), "(the letter case of k and M matters)")
			}
		}
		tpl.Tags[0].Unit = "kWh"
		assert.NoError(t, tpl.validate())
		// A tag that is not a counter may carry any unit.
		tpl.Tags[0].Unit, tpl.Tags[0].Counter = unit, false
		assert.NoError(t, tpl.validate())
	}
}

func TestCounterScaleWarnings(t *testing.T) {
	tpl := func(scale string) []string {
		x, err := ParseTemplate([]byte(`
template: t
addressing: zero_based
blocks: [{name: energy, function: 3, start: 0, count: 2, rate: slow}]
tags: [{key: e, block: energy, addr: 0, type: uint32, unit: kWh, counter: true`+scale+`}]
`), "t.yaml")
		require.NoError(t, err)
		return x.Warnings
	}
	assert.Empty(t, tpl(""))
	assert.Empty(t, tpl(", scale: 0.1"))
	assert.Contains(t, strings.Join(tpl(", scale: 0"), ""), "scale 0 is read as 1")
	assert.Contains(t, strings.Join(tpl(", scale: 100000"), ""), "check the scale and unit against the meter")
	assert.Contains(t, strings.Join(tpl(", scale: 0.0000000001"), ""), "check the scale and unit against the meter")
}

// A broken template shared by several meters is reported once.
func TestBrokenTemplateReportedOnce(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "bad.yaml"), []byte(`
template: bad
addressing: zero_based
blocks: [{name: energy, function: 3, start: 0, count: 2, rate: slow}]
tags: [{key: e, block: energy, addr: 0, type: uint32, unit: GWh, counter: true}]
`), 0o600))
	c := &Config{TemplatesDir: dir, Devices: []Device{{ID: "a", Template: "bad"}, {ID: "b", Template: "bad"}}}
	err := c.loadTemplates()
	require.Error(t, err)
	assert.Equal(t, 1, strings.Count(err.Error(), "is not known"), err.Error())
}
