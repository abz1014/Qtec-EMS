package app

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/testutil/pgtest"
)

// Through the real storage.Open: a kWh counter becomes good in the live values,
// also after a restart, and a held counter is not compared with its old value.
func TestKWhCounterWithTheRealBackend(t *testing.T) {
	dsn := pgtest.New(t) // skips without EMS_TEST_DSN
	pc, err := pgx.ParseConfig(dsn)
	require.NoError(t, err)
	cfg := kwhConfig(t)
	cfg.Database.Host = pc.Host
	cfg.Database.Port = int(pc.Port)
	cfg.Database.Name = pc.Database
	cfg.Database.User = pc.User
	cfg.Database.SSLMode = "disable"
	t.Setenv(pwEnvVar, pc.Password)
	dev := cfg.Devices[0].ID

	conn, err := pgx.Connect(context.Background(), dsn)
	require.NoError(t, err)
	defer func() { _ = conn.Close(context.Background()) }()
	stored := func() (n int) {
		_ = conn.QueryRow(context.Background(), `SELECT count(*) FROM counter_reading c JOIN tag t ON t.id = c.tag_id
			WHERE t.key = 'e_act_del' AND t.device_id = $1`, dev).Scan(&n)
		return n
	}
	runUntilGood := func(what string) {
		t.Helper()
		a, err := New(cfg, Options{SkipHealth: true})
		require.NoError(t, err)
		before := stored()
		stop := runApp(t, a)
		defer stop()
		assert.Eventually(t, func() bool {
			e, ok := a.cache.Get(dev, "e_act_del", time.Now())
			return ok && e.Quality == model.QualityGood && stored() > before
		}, 15*time.Second, 20*time.Millisecond, what)
	}
	runUntilGood("first start")
	runUntilGood("after a restart")

	// The template goes back to Wh: the database holds the counter, so its old
	// value must not become the baseline after a restart.
	tpl := *cfg.Templates["schneider_pm5500"]
	tpl.Tags = append([]config.Tag(nil), tpl.Tags...)
	for i := range tpl.Tags {
		if tpl.Tags[i].Key == "e_act_del" {
			tpl.Tags[i].Unit = "Wh"
		}
	}
	cfg.Templates = map[string]*config.Template{"schneider_pm5500": &tpl}
	a, err := New(cfg, Options{SkipHealth: true})
	require.NoError(t, err)
	defer a.closeResources()
	a.seedCounters(context.Background())
	assert.Nil(t, a.counters.Observe(dev, "e_act_del", 1, time.Now()), "held counter was seeded")
	assert.NotNil(t, a.counters.Observe(dev, "e_act_rec", 1, time.Now()), "other counters are seeded")
}
