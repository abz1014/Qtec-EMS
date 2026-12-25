package registry

import (
	"math/big"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

// The PM5500 counts in whole Wh, VARh and VAh already: nothing about its
// counters may change (same factor 1, same unit, same tag meta).
func TestPM5500CountersUnchanged(t *testing.T) {
	cfg := load(t, "site.dev.yaml")
	r, err := Build(cfg)
	require.NoError(t, err)
	d := r.Connections[0].Devices[0]
	n := 0
	for _, b := range d.Blocks {
		for _, tr := range b.Tags {
			if !tr.Counter {
				assert.Nil(t, tr.Spec.Counter, tr.Key)
				continue
			}
			n++
			require.NotNil(t, tr.Spec.Counter, tr.Key)
			assert.Zero(t, tr.Spec.Counter.Cmp(big.NewRat(1, 1)), tr.Key)
		}
	}
	assert.Equal(t, 7, n)
	template := map[string]string{}
	for _, tg := range d.Template.Tags {
		template[tg.Key] = tg.Unit
	}
	for _, ti := range r.AllTags(d.ID) {
		if ti.Derived {
			continue
		}
		assert.Equal(t, template[ti.Key], ti.Unit, ti.Key)
		assert.ElementsMatch(t, []string{"register", "type", "block", "verify"}, keys(ti.Meta), ti.Key)
	}
}

func keys(m map[string]any) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestCounterTagInfoInStoredUnit(t *testing.T) {
	bits := 32
	mk := func(unit string, scale float64) TagInfo {
		tpl := &config.Template{Tags: []config.Tag{
			{Key: "e", Block: "b", Type: "uint32", Unit: unit, Scale: scale, Counter: true, RolloverBits: &bits}}}
		return (&Registry{byID: map[string]*Device{"d1": {ID: "d1", Template: tpl}}}).AllTags("d1")[0]
	}
	ti := mk("kWh", 0)
	assert.Equal(t, "Wh", ti.Unit)
	assert.Equal(t, "1000", ti.Meta[CounterFactorMeta])
	assert.Equal(t, "4294967296000", ti.Meta["rollover_modulus"])

	ti = mk("kvarh", 0.1)
	assert.Equal(t, "VARh", ti.Unit)
	assert.Equal(t, "100", ti.Meta[CounterFactorMeta])
	assert.Equal(t, "429496729600", ti.Meta["rollover_modulus"])

	ti = mk("Wh", 0.1)
	assert.Equal(t, "0.1", ti.Meta[CounterFactorMeta])
	assert.Equal(t, "429496730", ti.Meta["rollover_modulus"]) // 429,496,729.6 rounded

	ti = mk("Wh", 1)
	assert.NotContains(t, ti.Meta, CounterFactorMeta)
	assert.Equal(t, "4294967296", ti.Meta["rollover_modulus"])
}
