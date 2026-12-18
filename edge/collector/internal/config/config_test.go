package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const baseSite = `
site: {id: s1, name: S, timezone: UTC}
database: {name: ems, user: ems}
connections:
  - {id: gw, type: modbus_tcp, host: 10.0.0.1, port: 502}
devices:
  - {id: d1, connection: gw, unit_id: 10, template: t1}
`

func TestShippedFilesLoad(t *testing.T) {
	for _, f := range []string{"site.dev.yaml", "site.example.yaml", "site.direct.example.yaml"} {
		t.Run(f, func(t *testing.T) {
			cfg, err := Load(filepath.Join("..", "..", "config", f))
			require.NoError(t, err)
			tpl := cfg.Template("schneider_pm5500")
			require.NotNil(t, tpl)
			assert.Len(t, tpl.Tags, 43)
			assert.Len(t, tpl.Blocks, 4)
			assert.Equal(t, 125, tpl.MaxBlock)
			for _, tg := range tpl.Tags {
				assert.True(t, tg.Verify, tg.Key)
			}
		})
	}
	cfg, err := Load(filepath.Join("..", "..", "config", "site.dev.yaml"))
	require.NoError(t, err)
	assert.Equal(t, "bench-dev-01", cfg.Site.ID)
	assert.Len(t, cfg.Devices, 4)
	assert.Len(t, cfg.Connections, 1)
	assert.Equal(t, "127.0.0.1:502", cfg.Connections[0].Address())
	assert.True(t, cfg.Devices[0].Enabled)
	assert.Equal(t, 2, cfg.Connections[0].Retries)
	assert.Equal(t, 20*time.Millisecond, cfg.Connections[0].InterRequestDelay)
	assert.Equal(t, time.Second, cfg.Connections[0].Timeout)
	assert.Equal(t, filepath.Join(cfg.Dir, "data", "buffer.db"), cfg.Buffer.Path)
	assert.Equal(t, filepath.Join(cfg.Dir, "..", "templates"), cfg.TemplatesDir)
	assert.Equal(t, filepath.Join(cfg.Dir, "logs", "collector.log"), cfg.Logging.File)
	assert.Equal(t, "127.0.0.1:9108", cfg.Health.Listen)

	direct, err := Load(filepath.Join("..", "..", "config", "site.direct.example.yaml"))
	require.NoError(t, err)
	assert.Len(t, direct.Connections, 4)
	assert.Equal(t, 255, direct.Devices[2].UnitID)
}

func TestDefaultsAndExplicitZero(t *testing.T) {
	y := baseSite + "\n"
	cfg, err := Parse([]byte(y), filepath.Join(t.TempDir(), "s.yaml"))
	require.NoError(t, err)
	assert.Equal(t, 500, cfg.Database.BatchSize)
	assert.Equal(t, 2*time.Second, cfg.Polling.Fast)
	assert.Equal(t, 3, cfg.Polling.StaleFactor)
	assert.Equal(t, 10, cfg.Polling.WatchdogFactor)
	assert.Equal(t, 2048, cfg.Buffer.MaxSizeMB)
	assert.Equal(t, "EMS_DB_PASSWORD", cfg.Database.PasswordEnv)

	y = strings.Replace(baseSite, "port: 502}", "port: 502, retries: 0, inter_request_delay: 0s}", 1)
	y = strings.Replace(y, "template: t1}", "template: t1, enabled: false}", 1)
	cfg, err = Parse([]byte(y), filepath.Join(t.TempDir(), "s.yaml"))
	require.NoError(t, err)
	assert.Equal(t, 0, cfg.Connections[0].Retries)
	assert.Equal(t, time.Duration(0), cfg.Connections[0].InterRequestDelay)
	assert.False(t, cfg.Devices[0].Enabled)
}

func TestSiteValidation(t *testing.T) {
	tests := []struct {
		name, from, to, want string
	}{
		{"missing site id", "id: s1", "id: ''", "site.id"},
		{"bad timezone", "timezone: UTC", "timezone: Mars/Base", "site.timezone"},
		{"missing db name", "name: ems, user", "name: '', user", "database.name"},
		{"missing db user", "user: ems", "user: ''", "database.user"},
		{"duplicate connection", "devices:", "  - {id: gw, type: modbus_tcp, host: h, port: 1}\ndevices:", "duplicate connection id"},
		{"duplicate device", "template: t1}", "template: t1}\n  - {id: d1, connection: gw, unit_id: 11, template: t1}", "duplicate device id"},
		{"unknown connection", "connection: gw", "connection: nope", "unknown connection"},
		{"duplicate unit on connection", "template: t1}", "template: t1}\n  - {id: d2, connection: gw, unit_id: 10, template: t1}", "duplicates unit_id"},
		{"unit 0", "unit_id: 10", "unit_id: 0", "unit_id must be 1-247"},
		{"unit 248", "unit_id: 10", "unit_id: 248", "unit_id must be 1-247"},
		{"unit 256", "unit_id: 10", "unit_id: 256", "unit_id must be 1-247"},
		{"bad template name", "template: t1", "template: ../x", "invalid template name"},
		{"tcp missing host", "host: 10.0.0.1, ", "", "connections[0].host"},
		{"tcp bad port", "port: 502", "port: 70000", "connections[0].port"},
		{"serial fields on tcp", "port: 502}", "port: 502, baud: 9600}", "serial settings"},
		{"unknown conn type", "type: modbus_tcp", "type: carrier_pigeon", "unknown connection type"},
		{"negative retries", "port: 502}", "port: 502, retries: -1}", "retries"},
		{"timeout negative", "port: 502}", "port: 502, timeout: -1s}", "timeout"},
		{"bad sslmode", "database: {", "database: {sslmode: maybe, ", "database.sslmode"},
		{"sslrootcert without verify mode", "database: {", "database: {sslmode: require, sslrootcert: /x/ca.pem, ", "database.sslrootcert"},
		{"bad batch size", "database: {", "database: {batch_size: 0, ", "database.batch_size"},
		{"bad flush interval", "database: {", "database: {flush_interval: 0s, ", "database.flush_interval"},
		{"bad db port", "database: {", "database: {port: 0, ", "database.port"},
		{"empty password_env", "database: {", "database: {password_env: '', ", "database.password_env"},
		{"bad log level", "devices:", "logging: {level: loud}\ndevices:", "logging.level"},
		{"slow < fast", "devices:", "polling: {fast: 5s, slow: 1s}\ndevices:", "polling.slow"},
		{"stale factor 0", "devices:", "polling: {stale_factor: 0}\ndevices:", "polling.stale_factor"},
		{"watchdog factor 2", "devices:", "polling: {watchdog_factor: 2}\ndevices:", "polling.watchdog_factor"},
		{"buffer size 0", "devices:", "buffer: {max_size_mb: 0}\ndevices:", "buffer.max_size_mb"},
		{"duration as integer", "port: 502}", "port: 502, timeout: 1000}", "time.Duration"},
		{"unknown key", "devices:", "bogus: 1\ndevices:", "bogus"},
		{"no connections", "connections:\n  - {id: gw, type: modbus_tcp, host: 10.0.0.1, port: 502}", "connections: []", "at least one connection"},
		{"no devices", "devices:\n  - {id: d1, connection: gw, unit_id: 10, template: t1}", "devices: []", "at least one device"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			require.Contains(t, baseSite, tc.from, "fixture mutation must apply")
			y := strings.Replace(baseSite, tc.from, tc.to, 1)
			_, err := Parse([]byte(y), "/etc/ems/site.yaml")
			require.Error(t, err)
			assert.Contains(t, err.Error(), tc.want)
			assert.Contains(t, err.Error(), "site.yaml", "error must name the file")
		})
	}
}

func TestHealthListenLoopbackOnly(t *testing.T) {
	ok := []string{"127.0.0.1:9108", "127.5.5.5:1", "localhost:9108", "[::1]:9108"}
	bad := []string{"0.0.0.0:9108", ":9108", "192.168.1.5:9108", "[::]:9108", "example.com:80", "127.0.0.1", "127.0.0.1:0"}
	for _, l := range ok {
		y := baseSite + "health: {listen: '" + l + "'}\n"
		_, err := Parse([]byte(y), "s.yaml")
		assert.NoError(t, err, l)
	}
	for _, l := range bad {
		y := baseSite + "health: {listen: '" + l + "'}\n"
		_, err := Parse([]byte(y), "s.yaml")
		require.Error(t, err, l)
		assert.Contains(t, err.Error(), "health.listen", l)
	}
}

func TestUnitID255(t *testing.T) {
	y := strings.Replace(baseSite, "unit_id: 10", "unit_id: 255", 1)
	_, err := Parse([]byte(y), "s.yaml")
	assert.NoError(t, err, "255 allowed on modbus_tcp")
	_, err = Parse([]byte(strings.Replace(baseSite, "unit_id: 10", "unit_id: 247", 1)), "s.yaml")
	assert.NoError(t, err)
}

const rtuConn = "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, parity: none, stop_bits: 1"

func withConn(conn string) string {
	return strings.Replace(baseSite, "type: modbus_tcp, host: 10.0.0.1, port: 502", conn, 1)
}

func TestRTUAccepted(t *testing.T) {
	for _, conn := range []string{
		rtuConn,
		"type: modbus_rtu, serial_port: /dev/ttyUSB0, baud: 115200, data_bits: 8, parity: even, stop_bits: 1",
		"type: modbus_rtu, serial_port: COM12, baud: 1200, data_bits: 8, parity: odd, stop_bits: 2",
		"type: modbus_rtu_over_tcp, host: 10.0.0.9, port: 4001",
	} {
		_, err := Parse([]byte(withConn(conn)), "s.yaml")
		require.NoError(t, err, conn)
	}
	cfg, err := Parse([]byte(withConn(rtuConn)), "s.yaml")
	require.NoError(t, err)
	cn := cfg.Connections[0]
	assert.Equal(t, TypeModbusRTU, cn.Type)
	assert.Equal(t, "COM3", cn.SerialPort)
	assert.Equal(t, 9600, cn.Baud)
	assert.Equal(t, "none", cn.Parity)
	assert.Equal(t, 8, cn.DataBits)
	assert.Equal(t, 1, cn.StopBits)
}

func TestRTURejected(t *testing.T) {
	cases := []struct{ name, conn, want string }{
		{"no serial_port", "type: modbus_rtu, baud: 9600, data_bits: 8, parity: none, stop_bits: 1", "serial_port"},
		{"baud low", "type: modbus_rtu, serial_port: COM3, baud: 600, data_bits: 8, parity: none, stop_bits: 1", "baud"},
		{"baud high", "type: modbus_rtu, serial_port: COM3, baud: 230400, data_bits: 8, parity: none, stop_bits: 1", "baud"},
		{"baud missing", "type: modbus_rtu, serial_port: COM3, data_bits: 8, parity: none, stop_bits: 1", "baud"},
		{"parity N", "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, parity: N, stop_bits: 1", "parity"},
		{"parity missing", "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, stop_bits: 1", "parity"},
		{"data bits 7", "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 7, parity: none, stop_bits: 1", "data_bits"},
		{"stop bits 3", "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, parity: none, stop_bits: 3", "stop_bits"},
		{"stop bits 0", "type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, parity: none", "stop_bits"},
		{"rtu with host", rtuConn + ", host: 10.0.0.1, port: 502", "host/port"},
		{"rtu_over_tcp no host", "type: modbus_rtu_over_tcp, port: 4001", "host"},
		{"rtu_over_tcp bad port", "type: modbus_rtu_over_tcp, host: gw, port: 0", "port"},
		{"rtu_over_tcp with serial", "type: modbus_rtu_over_tcp, host: gw, port: 4001, baud: 9600", "serial settings"},
		{"tcp with serial", "type: modbus_tcp, host: gw, port: 502, serial_port: COM3", "serial settings"},
		{"unknown type", "type: modbus_udp, host: gw, port: 502", "unknown connection type"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Parse([]byte(withConn(c.conn)), "s.yaml")
			require.Error(t, err)
			assert.Contains(t, err.Error(), c.want)
			assert.NotContains(t, err.Error(), "Phase 2b")
		})
	}
}

func TestUnitIDRangeOnRTUVariants(t *testing.T) {
	for _, conn := range []string{rtuConn, "type: modbus_rtu_over_tcp, host: gw, port: 4001"} {
		for _, id := range []string{"1", "247"} {
			_, err := Parse([]byte(strings.Replace(withConn(conn), "unit_id: 10", "unit_id: "+id, 1)), "s.yaml")
			assert.NoError(t, err, conn+" unit "+id)
		}
		for _, id := range []string{"0", "248", "255"} {
			_, err := Parse([]byte(strings.Replace(withConn(conn), "unit_id: 10", "unit_id: "+id, 1)), "s.yaml")
			require.Error(t, err, conn+" unit "+id)
			assert.Contains(t, err.Error(), "unit_id")
		}
	}
	_, err := Parse([]byte(strings.Replace(withConn(rtuConn), "unit_id: 10", "unit_id: 255", 1)), "s.yaml")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "only allowed on modbus_tcp")
}

func TestPasswordKeyRejected(t *testing.T) {
	y := strings.Replace(baseSite, "database: {name: ems, user: ems}", "database: {name: ems, user: ems, password: hunter2-fake}", 1)
	_, err := Parse([]byte(y), "s.yaml")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "password")
	assert.Contains(t, err.Error(), "never be stored in YAML")
	assert.NotContains(t, err.Error(), "hunter2-fake")
}

func TestEmptyFile(t *testing.T) {
	_, err := Parse([]byte(""), "s.yaml")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "empty")
}

func TestPasswordSources(t *testing.T) {
	const fake = "fake-pw-Zx81!"
	t.Setenv("EMS_TEST_PW", "  "+fake+"\n")
	db := Database{PasswordEnv: "EMS_TEST_PW"}
	pw, err := db.Password()
	require.NoError(t, err)
	assert.Equal(t, fake, pw)

	t.Setenv("EMS_TEST_PW_EMPTY", "")
	_, err = Database{PasswordEnv: "EMS_TEST_PW_EMPTY"}.Password()
	assert.Error(t, err)
	_, err = Database{}.Password()
	assert.Error(t, err)

	f := filepath.Join(t.TempDir(), "dir with space", "pw.txt")
	require.NoError(t, os.MkdirAll(filepath.Dir(f), 0o700))
	require.NoError(t, os.WriteFile(f, []byte("file-pw\r\n"), 0o600))
	pw, err = Database{PasswordEnv: "EMS_TEST_PW", PasswordFile: f}.Password()
	require.NoError(t, err)
	assert.Equal(t, "file-pw", pw, "file wins over env")
	_, err = Database{PasswordFile: f + ".missing"}.Password()
	assert.Error(t, err)
	require.NoError(t, os.WriteFile(f, []byte(" \n"), 0o600))
	_, err = Database{PasswordFile: f}.Password()
	assert.Error(t, err)
}

func TestPasswordRedaction(t *testing.T) {
	const fake = "s3cr3t-FAKE-pw-12345"
	t.Setenv("EMS_DB_PASSWORD", fake)
	cfg, err := Load(filepath.Join("..", "..", "config", "site.dev.yaml"))
	require.NoError(t, err)
	pw, err := cfg.Database.Password()
	require.NoError(t, err)
	require.Equal(t, fake, pw)

	var outs []string
	for _, v := range []any{cfg, *cfg, cfg.Database, &cfg.Database} {
		outs = append(outs,
			fmt.Sprintf("%v", v), fmt.Sprintf("%+v", v), fmt.Sprintf("%#v", v), fmt.Sprint(v), fmt.Sprintf("%s", v)) //nolint:gosimple
	}
	var buf bytes.Buffer
	lg := slog.New(slog.NewJSONHandler(&buf, nil))
	lg.Info("config loaded", "config", cfg, "db", cfg.Database)
	lg.Info("again", slog.Any("database", &cfg.Database))
	outs = append(outs, buf.String())
	js, _ := json.Marshal(cfg)
	outs = append(outs, string(js))
	for i, o := range outs {
		assert.NotContains(t, o, fake, "output %d leaks password", i)
	}
	assert.Contains(t, buf.String(), "[REDACTED]")
	assert.Contains(t, fmt.Sprintf("%#v", cfg.Database), "REDACTED")
}

// --- templates ---

const baseTpl = `
template: t1
vendor: V
model: M
max_block: 125
blocks:
  - {name: b1, function: 3, start: 100, count: 20, rate: fast}
  - {name: b2, function: 4, start: 200, count: 8, rate: slow}
tags:
  - {key: a, block: b1, addr: 100, type: float32, unit: A}
  - {key: b, block: b1, addr: 102, type: int64, unit: Wh, counter: true}
  - {key: c, block: b1, addr: 106, type: pf4q, lead_tag: c_lead}
`

func TestTemplateBaseOK(t *testing.T) {
	tpl, err := ParseTemplate([]byte(baseTpl), "t1.yaml")
	require.NoError(t, err)
	assert.Equal(t, OneBased, tpl.Addressing)
	assert.Equal(t, "big_endian", string(tpl.WordOrder))
	assert.Equal(t, 1.0, tpl.Tags[0].Scale)
	assert.NotNil(t, tpl.Block("b2"))
	assert.Nil(t, tpl.Block("zz"))
}

func TestTemplateValidation(t *testing.T) {
	tests := []struct {
		name, from, to, want string
	}{
		{"bad addressing", "max_block: 125", "max_block: 125\naddressing: two_based", "addressing"},
		{"bad word order", "max_block: 125", "max_block: 125\nword_order: sideways", "word_order"},
		{"max_block 126", "max_block: 125", "max_block: 126", "max_block"},
		{"count over max_block", "max_block: 125", "max_block: 10", "count must be"},
		{"count over 125 with big max", "count: 20", "count: 126", "count must be"},
		{"count 0", "count: 20", "count: 0", "count must be"},
		{"function 6", "function: 3", "function: 6", "functions 3 and 4"},
		{"function 16", "function: 3", "function: 16", "functions 3 and 4"},
		{"bad rate", "rate: fast", "rate: medium", "fast or slow"},
		{"one_based start 0", "start: 100", "start: 0", "outside"},
		{"duplicate block", "name: b2", "name: b1", "duplicate block name"},
		{"duplicate tag key", "key: b,", "key: a,", "duplicate tag key"},
		{"unknown block", "block: b1, addr: 102", "block: nope, addr: 102", "unknown block"},
		{"unknown type", "type: int64", "type: int128", "unknown data type"},
		{"tag past block end", "addr: 106", "addr: 119", "outside block"},
		{"tag before block start", "addr: 100, type: float32", "addr: 99, type: float32", "outside block"},
		{"tags overlap", "addr: 102, type: int64", "addr: 101, type: int64", "overlap"},
		{"counter float", "type: int64, unit: Wh, counter: true", "type: float32, unit: Wh, counter: true", "integer type"},
		{"rollover on non-counter", "type: float32, unit: A", "type: float32, unit: A, rollover_bits: 32", "only valid on counter"},
		{"rollover 12 bits", "type: int64, unit: Wh, counter: true", "type: int64, unit: Wh, counter: true, rollover_bits: 12", "must be 16, 32 or 64"},
		{"counter pf4q", "type: pf4q, lead_tag: c_lead", "type: pf4q, counter: true, lead_tag: c_lead", "cannot be a counter"},
		{"pf4q without lead_tag", ", lead_tag: c_lead", "", "require lead_tag"},
		{"lead_tag on float", "type: float32, unit: A", "type: float32, unit: A, lead_tag: x", "only valid on pf4q"},
		{"lead_tag collides", "lead_tag: c_lead", "lead_tag: a", "collides"},
		{"min > max", "type: float32, unit: A", "type: float32, unit: A, min: 5, max: 1", "greater than max"},
		{"negative scale", "type: float32, unit: A", "type: float32, unit: A, scale: -1", "scale"},
		{"bad key", "key: a,", "key: A-1,", "tags[0].key"},
		{"missing template name", "template: t1", "template: ''", "template"},
		{"unknown field", "vendor: V", "vendor: V\nwat: 1", "wat"},
		{"no blocks", "blocks:\n  - {name: b1, function: 3, start: 100, count: 20, rate: fast}\n  - {name: b2, function: 4, start: 200, count: 8, rate: slow}", "blocks: []", "at least one block"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			require.Contains(t, baseTpl, tc.from, "fixture mutation must apply")
			y := strings.Replace(baseTpl, tc.from, tc.to, 1)
			_, err := ParseTemplate([]byte(y), "/tpl/t1.yaml")
			require.Error(t, err)
			assert.Contains(t, err.Error(), tc.want)
			assert.Contains(t, err.Error(), "t1.yaml", "error must name the file")
		})
	}
}

func TestTemplateZeroBasedAllowsStart0(t *testing.T) {
	y := strings.Replace(baseTpl, "max_block: 125", "max_block: 125\naddressing: zero_based", 1)
	y = strings.Replace(y, "start: 100, count: 20", "start: 0, count: 20", 1)
	y = strings.Replace(y, "addr: 100", "addr: 0", 1)
	y = strings.Replace(y, "addr: 102", "addr: 2", 1)
	y = strings.Replace(y, "addr: 106", "addr: 6", 1)
	_, err := ParseTemplate([]byte(y), "t.yaml")
	assert.NoError(t, err)
}

func TestTemplateTagAdjacentNotOverlap(t *testing.T) {
	// float32 at 100..101 and int64 at 102..105 are adjacent; baseTpl already covers this.
	_, err := ParseTemplate([]byte(baseTpl), "t.yaml")
	assert.NoError(t, err)
}

// --- Load cross-validation ---

func writeSite(t *testing.T, dir, site string, tpls map[string]string) string {
	t.Helper()
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "templates"), 0o755))
	for n, c := range tpls {
		require.NoError(t, os.WriteFile(filepath.Join(dir, "templates", n+".yaml"), []byte(c), 0o644))
	}
	p := filepath.Join(dir, "site.yaml")
	require.NoError(t, os.WriteFile(p, []byte(site), 0o644))
	return p
}

func TestLoadCrossValidation(t *testing.T) {
	site := baseSite + "templates_dir: templates\n"
	dir := filepath.Join(t.TempDir(), "with space")

	p := writeSite(t, dir, site, map[string]string{"t1": baseTpl})
	cfg, err := Load(p)
	require.NoError(t, err)
	assert.NotNil(t, cfg.Template("t1"))
	assert.Equal(t, filepath.Join(dir, "templates"), cfg.TemplatesDir)

	// missing template file
	p = writeSite(t, filepath.Join(t.TempDir(), "x"), site, nil)
	_, err = Load(p)
	require.Error(t, err)
	assert.Contains(t, err.Error(), `template "t1"`)
	assert.Contains(t, err.Error(), "devices[0].template")

	// template name mismatch
	p = writeSite(t, filepath.Join(t.TempDir(), "y"), site, map[string]string{"t1": strings.Replace(baseTpl, "template: t1", "template: other", 1)})
	_, err = Load(p)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "declares template")

	// invalid template propagates
	p = writeSite(t, filepath.Join(t.TempDir(), "z"), site, map[string]string{"t1": strings.Replace(baseTpl, "function: 3", "function: 6", 1)})
	_, err = Load(p)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "functions 3 and 4")

	_, err = Load(filepath.Join(dir, "nope.yaml"))
	assert.Error(t, err)
}

func TestTemplateRolloverBitsAccepted(t *testing.T) {
	for _, bits := range []int{16, 32, 64} {
		y := strings.Replace(baseTpl, "type: int64, unit: Wh, counter: true", fmt.Sprintf("type: int64, unit: Wh, counter: true, rollover_bits: %d", bits), 1)
		tpl, err := ParseTemplate([]byte(y), "t.yaml")
		require.NoError(t, err)
		require.NotNil(t, tpl.Tags[1].RolloverBits)
		assert.Equal(t, bits, *tpl.Tags[1].RolloverBits)
	}
}

func TestDatabaseEngineValidation(t *testing.T) {
	for engine, want := range map[string]string{"": "", "postgres": "", "sqlserver": "not supported yet", "oracle": "invalid value"} {
		cfg, err := Load("../../config/site.dev.yaml")
		if err != nil {
			t.Fatal(err)
		}
		cfg.Database.Engine = engine
		err = cfg.validate()
		if want == "" {
			if err != nil {
				t.Errorf("engine %q: %v", engine, err)
			}
		} else if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("engine %q: err = %v, want %q", engine, err, want)
		}
	}
}

func TestDuplicateSerialPortRefused(t *testing.T) {
	mk := func(a, b string) string {
		s := withConn(a)
		i := strings.Index(s, "connections:")
		j := strings.Index(s[i:], "\n")
		return s[:i+j] + "\n  - {id: bus2, " + b + ", timeout: 1s}" + s[i+j:]
	}
	const rest = ", baud: 9600, data_bits: 8, parity: none, stop_bits: 1"
	for _, c := range []struct{ a, b string }{
		{"type: modbus_rtu, serial_port: COM3" + rest, "type: modbus_rtu, serial_port: COM3" + rest},
		{"type: modbus_rtu, serial_port: COM3" + rest, "type: modbus_rtu, serial_port: com3" + rest},
		{"type: modbus_rtu, serial_port: COM3" + rest, "type: modbus_rtu, serial_port: '\\\\.\\COM3'" + rest},
		{"type: modbus_rtu, serial_port: /dev/ttyUSB0" + rest, "type: modbus_rtu, serial_port: /dev//ttyUSB0" + rest},
		{"type: modbus_rtu, serial_port: CNCA0" + rest, "type: modbus_rtu, serial_port: '\\\\.\\CNCA0'" + rest},
	} {
		_, err := Parse([]byte(mk(c.a, c.b)), "s.yaml")
		require.Error(t, err, c.b)
		assert.Contains(t, err.Error(), "already opens")
		assert.Contains(t, err.Error(), "ONE connection")
		assert.NotContains(t, err.Error(), `\\`, "port printed without Go escaping")
	}
	// Different serial ports stay accepted. (The same TCP host:port is refused: TestDuplicateGatewayRefused.)
	for _, c := range []struct{ a, b string }{
		{"type: modbus_rtu, serial_port: COM3" + rest, "type: modbus_rtu, serial_port: COM4" + rest},
		{"type: modbus_rtu, serial_port: /dev/ttyUSB0" + rest, "type: modbus_rtu, serial_port: /dev/ttyusb0" + rest},
	} {
		_, err := Parse([]byte(mk(c.a, c.b)), "s.yaml")
		require.NoError(t, err, c.b)
	}
}

func TestOfflineProbeInterval(t *testing.T) {
	// F-12a, answer 94: 30 s by default on an RS-485 line, every cycle on direct TCP.
	cfg, err := Parse([]byte(withConn(rtuConn)), "s.yaml")
	require.NoError(t, err)
	assert.Equal(t, 30*time.Second, cfg.Connections[0].OfflineProbeInterval, "RS-485 default")
	cfg, err = Parse([]byte(withConn("type: modbus_rtu_over_tcp, host: 10.0.0.9, port: 4001, timeout: 500ms")), "s.yaml")
	require.NoError(t, err)
	assert.Equal(t, 30*time.Second, cfg.Connections[0].OfflineProbeInterval, "RTU over TCP is an RS-485 line too")
	cfg, err = Parse([]byte(baseSite), "s.yaml")
	require.NoError(t, err)
	assert.Zero(t, cfg.Connections[0].OfflineProbeInterval, "direct TCP keeps the every-cycle default")
	cfg, err = Parse([]byte(withConn(rtuConn+", offline_probe_interval: 10s")), "s.yaml")
	require.NoError(t, err)
	assert.Equal(t, 10*time.Second, cfg.Connections[0].OfflineProbeInterval)
	cfg, err = Parse([]byte(withConn(rtuConn+", offline_probe_interval: 0s")), "s.yaml")
	require.NoError(t, err)
	assert.Zero(t, cfg.Connections[0].OfflineProbeInterval, "an explicit 0 keeps probing every cycle")
	_, err = Parse([]byte(withConn(rtuConn+", offline_probe_interval: -1s")), "s.yaml")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "offline_probe_interval")
}

func TestDuplicateGatewayRefused(t *testing.T) {
	mk := func(a, b string) string {
		return `
site: {id: s1, name: S, timezone: UTC}
database: {name: ems, user: ems}
connections:
  - {id: gw1, ` + a + `}
  - {id: gw2, ` + b + `}
devices:
  - {id: d1, connection: gw1, unit_id: 10, template: t1}
  - {id: d2, connection: gw2, unit_id: 10, template: t1}
`
	}
	for _, c := range []struct{ a, b string }{
		{"type: modbus_tcp, host: 10.0.0.1, port: 502", "type: modbus_tcp, host: 10.0.0.1, port: 502"},
		{"type: modbus_rtu_over_tcp, host: 10.0.0.1, port: 4001", "type: modbus_rtu_over_tcp, host: 10.0.0.1, port: 4001"},
		{"type: modbus_tcp, host: GW.local, port: 502", "type: modbus_tcp, host: gw.LOCAL, port: 502"},
		{"type: modbus_tcp, host: 10.0.0.1", "type: modbus_tcp, host: 10.0.0.1, port: 502"},
		{"type: modbus_tcp, host: '::1', port: 502", "type: modbus_tcp, host: '0:0:0:0:0:0:0:1', port: 502"},
		{"type: modbus_tcp, host: 10.0.0.1, port: 502", "type: modbus_rtu_over_tcp, host: 10.0.0.1, port: 502"},
	} {
		_, err := Parse([]byte(mk(c.a, c.b)), "s.yaml")
		require.Error(t, err, c.b)
		assert.Contains(t, err.Error(), "already uses", c.b)
		assert.Contains(t, err.Error(), "ONE connection", c.b)
	}
	// A different host, or a different port on the same converter, is a different line.
	for _, c := range []struct{ a, b string }{
		{"type: modbus_tcp, host: 10.0.0.1, port: 502", "type: modbus_tcp, host: 10.0.0.2, port: 502"},
		{"type: modbus_rtu_over_tcp, host: 10.0.0.1, port: 4001", "type: modbus_rtu_over_tcp, host: 10.0.0.1, port: 4002"},
	} {
		_, err := Parse([]byte(mk(c.a, c.b)), "s.yaml")
		require.NoError(t, err, c.b)
	}
}

func TestConfigWarnings(t *testing.T) {
	cfg, err := Parse([]byte(withConn(rtuConn)), "s.yaml")
	require.NoError(t, err)
	assert.Empty(t, cfg.Warnings, "defaults draw no warning")

	// Answer 100: warn above 5 minutes (exactly 5 minutes is fine).
	cfg, err = Parse([]byte(withConn(rtuConn+", offline_probe_interval: 5m")), "s.yaml")
	require.NoError(t, err)
	assert.Empty(t, cfg.Warnings)
	cfg, err = Parse([]byte(withConn(rtuConn+", offline_probe_interval: 6m")), "s.yaml")
	require.NoError(t, err, "a warning never stops the collector")
	require.Len(t, cfg.Warnings, 1)
	assert.Contains(t, cfg.Warnings[0], "offline_probe_interval")

	// Answer 106: warn when the read timeout is as long as the update cycle (polling.fast, 2 s).
	cfg, err = Parse([]byte(withConn("type: modbus_rtu, serial_port: COM3, baud: 9600, data_bits: 8, parity: none, stop_bits: 1, timeout: 2s")), "s.yaml")
	require.NoError(t, err)
	require.Len(t, cfg.Warnings, 1)
	assert.Contains(t, cfg.Warnings[0], "timeout")
	assert.Contains(t, cfg.Warnings[0], "polling.fast")
}

func TestSSLRootCertResolvedAgainstConfigDir(t *testing.T) {
	dir := t.TempDir()
	y := strings.Replace(baseSite, "database: {", "database: {sslmode: verify-full, sslrootcert: certs/ca.pem, ", 1)
	cfg, err := Parse([]byte(y), filepath.Join(dir, "s.yaml"))
	require.NoError(t, err)
	require.Equal(t, filepath.Join(dir, "certs", "ca.pem"), cfg.Database.SSLRootCert)

	abs := filepath.Join(dir, "abs-ca.pem")
	y = strings.Replace(baseSite, "database: {", "database: {sslmode: verify-ca, sslrootcert: '"+strings.ReplaceAll(abs, `\`, `/`)+"', ", 1)
	cfg, err = Parse([]byte(y), filepath.Join(t.TempDir(), "s.yaml"))
	require.NoError(t, err)
	require.Equal(t, filepath.FromSlash(strings.ReplaceAll(abs, `\`, `/`)), filepath.FromSlash(cfg.Database.SSLRootCert))
}
