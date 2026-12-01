package integration

import (
	"net"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/metrics"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/test/rtubridge"
)

// crcErrors sums ems_poll_errors_total{type="crc"} over all devices.
func crcErrors(t *testing.T) float64 {
	t.Helper()
	mfs, err := metrics.Registry().Gather()
	require.NoError(t, err)
	total := 0.0
	for _, mf := range mfs {
		if mf.GetName() != "ems_poll_errors_total" {
			continue
		}
		for _, m := range mf.GetMetric() {
			for _, l := range m.GetLabel() {
				if l.GetName() == "type" && l.GetValue() == "crc" {
					total += m.GetCounter().GetValue()
				}
			}
		}
	}
	return total
}

// Scenario (phase 2b): four meters behind an RTU-over-TCP gateway (rtubridge in
// front of the simulator). Values decode correctly end to end, injected CRC
// errors are retried transparently (counted in ems_poll_errors_total{type=crc},
// no comm_fail), and no write ever reaches the bridge or the device.
func TestRTUOverTCPEndToEnd(t *testing.T) {
	// Not parallel: asserts a delta of a process-global metric.
	e := newEnv(t)
	units := unitRange(10, 4)
	sim := e.startSim(units...)
	for _, u := range units {
		sim.SetFloat32(u, regIA, float32(u))
		sim.SetInt64(u, regEActDel, 2_000_000*int64(u)+3)
	}
	br, err := rtubridge.Start("127.0.0.1:0", sim.Addr())
	require.NoError(t, err)
	t.Cleanup(func() {
		br.Close()
		assert.Zero(t, br.WriteAttempts(), "the collector must never write through the bridge")
	})

	cfg := e.baseConfig(sim)
	host, portStr, err := net.SplitHostPort(br.Addr())
	require.NoError(t, err)
	port, err := strconv.Atoi(portStr)
	require.NoError(t, err)
	cfg.Connections[0].Type = config.TypeModbusRTUOverTCP
	cfg.Connections[0].Host, cfg.Connections[0].Port = host, port
	cfg.Connections[0].Retries = 6 // more than the 5 injected CRC errors in a row

	devs := deviceIDs(cfg)
	r := e.start(cfg)
	e.waitLive(40*time.Second, devs, 2)

	for i, u := range units {
		got, ok := e.latestSample(devs[i], "i_a")
		require.True(t, ok, "%s/i_a", devs[i])
		require.NotNil(t, got.Value)
		assert.InDelta(t, float64(u), *got.Value, 1e-4, "%s/i_a", devs[i])
		v, q, ok := e.latestCounter(devs[i], "e_act_del")
		require.True(t, ok)
		require.NotNil(t, v)
		assert.Equal(t, 2_000_000*int64(u)+3, *v, "%s/e_act_del", devs[i])
		assert.EqualValues(t, model.QualityGood, q)
		cached, ok := r.app.Live().Get(devs[i], "i_a", time.Now())
		if assert.True(t, ok, "%s/i_a not in live cache", devs[i]) && assert.NotNil(t, cached.Value) {
			assert.InDelta(t, float64(u), *cached.Value, 1e-4)
		}
	}

	before := crcErrors(t)
	br.CorruptNext(5)
	eventually(t, 20*time.Second, "5 CRC errors counted", func() bool { return crcErrors(t)-before >= 5 })
	assert.InDelta(t, 5, crcErrors(t)-before, 0.5, "exactly the injected CRC errors are counted")

	// Keep polling for a few more cycles: data stays good, nothing failed.
	rows := e.totalRows()
	eventually(t, 15*time.Second, "polling continues", func() bool { return e.totalRows() > rows+50 })
	assert.Zero(t, e.badRows(), "CRC errors must be absorbed by retries")
	assert.Empty(t, e.events(model.EventCommFail, ""), "no comm_fail events")
	r.stop()
	assert.Zero(t, br.WriteAttempts())
	assert.Positive(t, br.Requests())
}
