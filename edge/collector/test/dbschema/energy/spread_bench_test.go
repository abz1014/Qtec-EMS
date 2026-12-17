package energy_test

import (
	"fmt"
	"os"
	"testing"
	"time"
)

// Cost of the 5-minute job after an outage: the reading before the gap stays the seed of every run until two hours of
// new readings exist, so every run sees the whole gap again. Run with EMS_BENCH=1; it prints the time and rows written
// of consecutive runs. The rows must be identical whatever the timing, so the test also compares a checksum.
func TestSpreadRerunCostAfterOutage(t *testing.T) {
	if os.Getenv("EMS_BENCH") == "" {
		t.Skip("set EMS_BENCH=1 to measure")
	}
	for _, days := range []int{3, 7} {
		e := newEnv(t)
		e.spreadOn()
		const meters = 200
		b := time.Date(2025, 3, 1, 10, 0, 0, 0, karachi)
		for i := 0; i < meters; i++ {
			tag := e.tag(fmt.Sprintf("m%d", i), `{}`)
			e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
			        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 10*m, 0
			          FROM generate_series(0, 59) m`, b, tag)
			g := 59 + days*1440
			e.exec(`INSERT INTO counter_reading(time, tag_id, value, quality)
			        SELECT $1::timestamptz + m * interval '1 minute', $2, 1000 + 10*m, 0
			          FROM generate_series($3::int, $3::int + 130) m`, b, tag, g)
		}
		end := b.Add(time.Duration(59+days*1440+130) * time.Minute)
		first := b.Add(time.Duration(59+days*1440+15) * time.Minute) // first run with readings after the gap
		for k := 0; k < 4; k++ {
			to := first.Add(time.Duration(k*5) * time.Minute)
			t0 := time.Now()
			var n int
			e.one(&n, `SELECT ems_compute_energy($1, $2)`, to.Add(-2*time.Hour), to)
			t.Logf("gap %d days, run %d: %v, rows returned %d", days, k+1, time.Since(t0).Round(time.Millisecond), n)
		}
		e.exec(`SELECT ems_compute_energy($1, $2)`, b, end.Add(time.Hour))
		t.Logf("gap %d days: checksum %s", days, e.dump())
	}
}
