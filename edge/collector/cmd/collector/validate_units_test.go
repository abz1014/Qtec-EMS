package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// validate prints what one register step is saved as, and the template warnings.
func TestValidatePrintsCounterUnits(t *testing.T) {
	var out, errb bytes.Buffer
	require.Equal(t, 0, run([]string{"validate", "-config", devConfig}, &out, &errb), errb.String())
	assert.Contains(t, out.String(), "e_act_del: stored in Wh, register x 1\n")

	// The same config with a template that counts in kWh, one counter with a scale that is surely wrong.
	dir := t.TempDir()
	replace := func(from, to string, pairs ...string) {
		data, err := os.ReadFile(from)
		require.NoError(t, err)
		s := string(data)
		for i := 0; i < len(pairs); i += 2 {
			require.Contains(t, s, pairs[i])
			s = strings.Replace(s, pairs[i], pairs[i+1], 1)
		}
		require.NoError(t, os.WriteFile(to, []byte(s), 0o600))
	}
	replace(devConfig, filepath.Join(dir, "site.yaml"), "templates_dir: ../templates", "templates_dir: .")
	del := "{key: e_act_del,   block: energy, addr: 3204, type: int64, unit: Wh, "
	rec := "{key: e_act_rec,   block: energy, addr: 3208, type: int64, unit: Wh, "
	replace("../../templates/schneider_pm5500.yaml", filepath.Join(dir, "schneider_pm5500.yaml"),
		del, strings.Replace(del, "unit: Wh", "unit: kWh", 1),
		rec, strings.Replace(rec, "unit: Wh", "unit: MWh, scale: 1000", 1))
	out.Reset()
	require.Equal(t, 0, run([]string{"validate", "-config", filepath.Join(dir, "site.yaml")}, &out, &errb), errb.String())
	assert.Contains(t, out.String(), "e_act_del: stored in Wh, register x 1000\n")
	assert.Regexp(t, `WARNING: template schneider_pm5500: tags\[\d+\]\.scale: tag "e_act_rec": `+
		`one register step is 1000000000 Wh; check the scale and unit against the meter`, out.String())
}
