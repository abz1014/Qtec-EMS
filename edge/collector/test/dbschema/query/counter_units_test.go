package query

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// TestCounterUnitsGiveSameKwh is plan item C-8 (gap DB-M6): three meters that count the same physical energy in Wh,
// kWh and MWh must read the same kWh from the one SQL place (ems_counter_to_kwh, used by energy_daily_v), while the
// stored counters and ems_energy stay in each tag's own unit. The Wh meter is the existing behaviour and must not move.
func TestCounterUnitsGiveSameKwh(t *testing.T) {
	ctx, conn := setup(t, 2*time.Minute)
	d0 := time.Date(2025, 3, 10, 0, 0, 0, 0, karachi)
	d1 := d0.Add(24 * time.Hour)

	// tag 3 kWh, tag 4 MWh, tag 5 VARh, tag 6 VAh (tag 2 is the Wh counter from setup)
	for _, q := range []string{
		`INSERT INTO tag(device_id, key, unit, is_counter) VALUES ('d1','energy_kwh','kWh',true)`,
		`INSERT INTO tag(device_id, key, unit, is_counter) VALUES ('d1','energy_mwh','MWh',true)`,
		`INSERT INTO tag(device_id, key, unit, is_counter) VALUES ('d1','react_varh','VARh',true)`,
		`INSERT INTO tag(device_id, key, unit, is_counter) VALUES ('d1','app_vah','VAh',true)`,
	} {
		_, err := conn.Exec(ctx, q)
		require.NoError(t, err, q)
	}
	// One reading a minute for a day (+1 minute so the last interval closes). Counters are stored as whole numbers
	// (counter_reading.value is numeric(20,0)), so the step is 1 MWh a minute = 1000 kWh = 1,000,000 Wh a minute:
	// 1,440,000 kWh over the day for every meter.
	_, err := conn.Exec(ctx, `
INSERT INTO counter_reading(time, tag_id, value, quality)
SELECT $1::timestamptz + k * interval '1 minute', x.id,
       CASE x.id WHEN 2 THEN 5000000 + 1000000 * k     -- Wh
                 WHEN 3 THEN 5000 + 1000 * k           -- kWh
                 WHEN 4 THEN 5 + k                     -- MWh
                 ELSE 5000000 + 1000000 * k END, 0      -- VARh, VAh
  FROM generate_series(0, 1440) k, (VALUES (2),(3),(4),(5),(6)) x(id)`, d0)
	require.NoError(t, err)
	_, err = conn.Exec(ctx, `SELECT ems_compute_energy($1, $2)`, d0, d1.Add(time.Hour))
	require.NoError(t, err)
	_, err = conn.Exec(ctx, `CALL refresh_continuous_aggregate('energy_1d'::regclass, $1::timestamptz, $2::timestamptz)`,
		d0.Add(-24*time.Hour), d1.Add(48*time.Hour))
	require.NoError(t, err)

	read := func(tag int) (energy string, kwh, kvarh *string) {
		t.Helper()
		require.NoError(t, conn.QueryRow(ctx, `SELECT energy::text, energy_kwh::text, energy_kvarh::text
			FROM energy_daily_v WHERE tag_id = $1 AND day = $2`, tag, d0).Scan(&energy, &kwh, &kvarh))
		return
	}
	for _, c := range []struct {
		tag    int
		native string // the day's energy in the tag's own unit
	}{{2, "1440000000"}, {3, "1440000"}, {4, "1440"}} {
		energy, kwh, kvarh := read(c.tag)
		require.Equal(t, numText(c.native), numText(energy), "tag %d keeps its own unit", c.tag)
		require.NotNil(t, kwh, "tag %d", c.tag)
		require.Equal(t, "1440000", numText(*kwh), "tag %d", c.tag)
		require.Nil(t, kvarh)
	}
	// reactive and apparent counters are never turned into kWh
	_, kwh, kvarh := read(5)
	require.Nil(t, kwh)
	require.NotNil(t, kvarh)
	require.Equal(t, "1440000", numText(*kvarh))
	_, kwh, kvarh = read(6)
	require.Nil(t, kwh)
	require.Nil(t, kvarh)

	// the function itself
	for _, c := range []struct{ unit, in, want string }{
		{"Wh", "1500", "1.5"}, {"kWh", "1.5", "1.5"}, {"MWh", "0.0015", "1.5"},
	} {
		var got *string
		require.NoError(t, conn.QueryRow(ctx, `SELECT ems_counter_to_kwh($1, $2::numeric)::text`, c.unit, c.in).Scan(&got))
		require.NotNil(t, got)
		require.Equal(t, c.want, numText(*got), c.unit)
	}
	for _, u := range []string{"VARh", "VAh", "kvarh", "W", ""} {
		var got *string
		require.NoError(t, conn.QueryRow(ctx, `SELECT ems_counter_to_kwh($1, 5::numeric)::text`, u).Scan(&got))
		require.Nil(t, got, u)
	}
	var nul *string
	require.NoError(t, conn.QueryRow(ctx, `SELECT ems_counter_to_kwh(NULL, 5::numeric)::text`).Scan(&nul))
	require.Nil(t, nul)
}

// numText drops trailing zeros of the fraction only (trimZeros would also eat the zeros of a whole number).
func numText(s string) string {
	if !strings.Contains(s, ".") {
		return s
	}
	return trimZeros(s)
}

// TestCounterUnitsMigrationUpDownUp: 0016 down restores the Wh-only view and drops the function; up brings both back.
func TestCounterUnitsMigrationUpDownUp(t *testing.T) {
	ctx, conn := setup(t, 2*time.Minute)
	fn := func() (n int) {
		require.NoError(t, conn.QueryRow(ctx, `SELECT (to_regproc('ems_counter_to_kwh') IS NOT NULL)::int`).Scan(&n))
		return n
	}
	require.Equal(t, 1, fn())
	pgtest.DownFrom(ctx, t, conn, 16)
	require.Equal(t, 0, fn())
	var n int
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM energy_daily_v`).Scan(&n)) // the 0004 view is back
	pgtest.UpFrom(ctx, t, conn, 16)
	require.Equal(t, 1, fn())
	require.NoError(t, conn.QueryRow(ctx, `SELECT count(*) FROM energy_daily_v`).Scan(&n))
}
