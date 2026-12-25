package config

import (
	"fmt"
	"math"
	"net"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// ValidationError aggregates every problem found in one file.
type ValidationError struct {
	File     string
	Problems []string
}

func (e *ValidationError) add(field, format string, args ...any) {
	e.Problems = append(e.Problems, field+": "+fmt.Sprintf(format, args...))
}

func (e *ValidationError) err() error {
	if len(e.Problems) == 0 {
		return nil
	}
	return e
}

// Error implements error.
func (e *ValidationError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s: %d validation error(s)", e.File, len(e.Problems))
	for _, p := range e.Problems {
		b.WriteString("\n  - ")
		b.WriteString(p)
	}
	return b.String()
}

var (
	idRE  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
	keyRE = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)
	envRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

func (c *Config) validate() error {
	ve := &ValidationError{File: c.Path}

	// site
	if !idRE.MatchString(c.Site.ID) {
		ve.add("site.id", "required, letters/digits/._- only (got %q)", c.Site.ID)
	}
	if c.Site.Timezone == "" {
		ve.add("site.timezone", "must not be empty")
	} else if _, err := time.LoadLocation(c.Site.Timezone); err != nil {
		ve.add("site.timezone", "unknown timezone %q", c.Site.Timezone)
	}

	// database
	db := c.Database
	switch db.Engine {
	case "", EnginePostgres:
	case EngineSQLServer:
		ve.add("database.engine", "%q is not supported yet (only %q)", db.Engine, EnginePostgres)
	default:
		ve.add("database.engine", "invalid value %q (only %q is supported)", db.Engine, EnginePostgres)
	}
	if db.Host == "" {
		ve.add("database.host", "must not be empty")
	}
	if db.Port < 1 || db.Port > 65535 {
		ve.add("database.port", "must be 1-65535 (got %d)", db.Port)
	}
	if db.Name == "" {
		ve.add("database.name", "required")
	}
	if db.User == "" {
		ve.add("database.user", "required")
	}
	if db.PasswordFile == "" && !envRE.MatchString(db.PasswordEnv) {
		ve.add("database.password_env", "must be a valid environment variable name (got %q)", db.PasswordEnv)
	}
	switch db.SSLMode {
	case "disable", "allow", "prefer", "require", "verify-ca", "verify-full":
	default:
		ve.add("database.sslmode", "invalid value %q", db.SSLMode)
	}
	if db.SSLRootCert != "" && db.SSLMode != "verify-ca" && db.SSLMode != "verify-full" {
		ve.add("database.sslrootcert", "only used with sslmode verify-ca or verify-full (sslmode is %q)", db.SSLMode)
	}
	if db.BatchSize < 1 {
		ve.add("database.batch_size", "must be >= 1 (got %d)", db.BatchSize)
	}
	for name, v := range map[string]time.Duration{
		"database.flush_interval":  db.FlushInterval,
		"database.retry_interval":  db.RetryInterval,
		"database.connect_timeout": db.ConnectTimeout,
	} {
		if v <= 0 {
			ve.add(name, "must be > 0 (got %s)", v)
		}
	}

	// buffer
	if c.Buffer.Path == "" {
		ve.add("buffer.path", "must not be empty")
	}
	if c.Buffer.MaxSizeMB < 1 {
		ve.add("buffer.max_size_mb", "must be >= 1 (got %d)", c.Buffer.MaxSizeMB)
	}

	// health
	if err := checkLoopback(c.Health.Listen); err != nil {
		ve.add("health.listen", "%v", err)
	}

	// logging
	switch c.Logging.Level {
	case "debug", "info", "warn", "error":
	default:
		ve.add("logging.level", "must be debug, info, warn or error (got %q)", c.Logging.Level)
	}
	if c.Logging.MaxSizeMB < 1 {
		ve.add("logging.max_size_mb", "must be >= 1 (got %d)", c.Logging.MaxSizeMB)
	}
	if c.Logging.MaxBackups < 0 {
		ve.add("logging.max_backups", "must be >= 0 (got %d)", c.Logging.MaxBackups)
	}

	// polling
	p := c.Polling
	if p.Fast <= 0 {
		ve.add("polling.fast", "must be > 0 (got %s)", p.Fast)
	}
	if p.Slow < p.Fast {
		ve.add("polling.slow", "must be >= polling.fast (got %s < %s)", p.Slow, p.Fast)
	}
	if p.SampleInterval <= 0 {
		ve.add("polling.sample_interval", "must be > 0 (got %s)", p.SampleInterval)
	}
	if p.StaleFactor < 1 {
		ve.add("polling.stale_factor", "must be >= 1 (got %d)", p.StaleFactor)
	}
	if p.WatchdogFactor != 0 && p.WatchdogFactor < 3 {
		ve.add("polling.watchdog_factor", "must be 0 (disabled) or >= 3 (got %d)", p.WatchdogFactor)
	}
	if c.TemplatesDir == "" {
		ve.add("templates_dir", "must not be empty")
	}

	// connections
	if len(c.Connections) == 0 {
		ve.add("connections", "at least one connection is required")
	}
	connSeen := map[string]bool{}
	connType := map[string]string{}
	portSeen := map[string]string{}
	gatewaySeen := map[string]string{}
	for i, cn := range c.Connections {
		f := func(s string) string { return fmt.Sprintf("connections[%d].%s", i, s) }
		if !idRE.MatchString(cn.ID) {
			ve.add(f("id"), "required, letters/digits/._- only (got %q)", cn.ID)
		} else if connSeen[cn.ID] {
			ve.add(f("id"), "duplicate connection id %q", cn.ID)
		}
		connSeen[cn.ID] = true
		connType[cn.ID] = cn.Type
		switch cn.Type {
		case TypeModbusTCP, TypeModbusRTUOverTCP:
			if cn.Host == "" {
				ve.add(f("host"), "required for %s", cn.Type)
			}
			if cn.Port < 1 || cn.Port > 65535 {
				ve.add(f("port"), "must be 1-65535 (got %d)", cn.Port)
			}
			if cn.Host != "" && cn.Port >= 1 && cn.Port <= 65535 {
				k := gatewayKey(cn.Host, cn.Port)
				if other, dup := gatewaySeen[k]; dup {
					ve.add(f("host"), "connection %q uses gateway %s, which connection %q already uses; "+
						"two masters on one line cause collisions, so one gateway must be ONE connection "+
						"(list all its meters as devices of that connection, each with its own unit_id)",
						cn.ID, cn.Address(), other)
				} else {
					gatewaySeen[k] = cn.ID
				}
			}
			if cn.SerialPort != "" || cn.Baud != 0 || cn.DataBits != 0 || cn.Parity != "" || cn.StopBits != 0 {
				ve.add(f("serial_port"), "serial settings (serial_port, baud, data_bits, parity, stop_bits) are not valid on %s", cn.Type)
			}
		case TypeModbusRTU:
			if cn.SerialPort == "" {
				ve.add(f("serial_port"), "required for modbus_rtu (e.g. COM3 or /dev/ttyUSB0)")
			}
			if cn.Baud < 1200 || cn.Baud > 115200 {
				ve.add(f("baud"), "must be 1200-115200 (got %d)", cn.Baud)
			}
			switch cn.Parity {
			case "none", "even", "odd":
			default:
				ve.add(f("parity"), "must be none, even or odd (got %q)", cn.Parity)
			}
			if cn.DataBits != 8 {
				ve.add(f("data_bits"), "must be 8 (got %d)", cn.DataBits)
			}
			if cn.StopBits != 1 && cn.StopBits != 2 {
				ve.add(f("stop_bits"), "must be 1 or 2 (got %d)", cn.StopBits)
			}
			if cn.Host != "" || cn.Port != 0 {
				ve.add(f("host"), "host/port are not valid on modbus_rtu (use serial_port)")
			}
		default:
			ve.add(f("type"), "unknown connection type %q (supported: modbus_tcp, modbus_rtu, modbus_rtu_over_tcp)", cn.Type)
		}
		if cn.Timeout <= 0 {
			ve.add(f("timeout"), "must be > 0 (got %s)", cn.Timeout)
		}
		if cn.Retries < 0 || cn.Retries > 10 {
			ve.add(f("retries"), "must be 0-10 (got %d)", cn.Retries)
		}
		if cn.InterRequestDelay < 0 {
			ve.add(f("inter_request_delay"), "must be >= 0 (got %s)", cn.InterRequestDelay)
		}
		if cn.OfflineProbeInterval < 0 {
			ve.add(f("offline_probe_interval"), "must be >= 0 (got %s)", cn.OfflineProbeInterval)
		}
		if cn.OfflineProbeInterval > MaxSaneOfflineProbeInterval {
			c.warn(f("offline_probe_interval"), "%s is longer than %s: a dead meter that comes back can stay blank for that long",
				cn.OfflineProbeInterval, MaxSaneOfflineProbeInterval)
		}
		if cn.Timeout > 0 && p.Fast > 0 && cn.Timeout >= p.Fast {
			c.warn(f("timeout"), "%s is as long as polling.fast (%s): every retry of a dead meter makes the meters after it miss a cycle",
				cn.Timeout, p.Fast)
		}
		if cn.Type == TypeModbusRTU && cn.SerialPort != "" {
			k := serialPortKey(cn.SerialPort)
			if other, dup := portSeen[k]; dup {
				ve.add(f("serial_port"), "connection %q opens serial port \"%s\", which connection %q already opens; "+
					"one serial line must be ONE connection (list all its meters as devices of that connection, each with its own unit_id)",
					cn.ID, cn.SerialPort, other)
			} else {
				portSeen[k] = cn.ID
			}
		}
	}

	// devices
	if len(c.Devices) == 0 {
		ve.add("devices", "at least one device is required")
	}
	devSeen := map[string]bool{}
	unitSeen := map[string]string{}
	for i, d := range c.Devices {
		f := func(s string) string { return fmt.Sprintf("devices[%d].%s", i, s) }
		if !idRE.MatchString(d.ID) {
			ve.add(f("id"), "required, letters/digits/._- only (got %q)", d.ID)
		} else if devSeen[d.ID] {
			ve.add(f("id"), "duplicate device id %q", d.ID)
		}
		devSeen[d.ID] = true
		ct, ok := connType[d.Connection]
		if !ok {
			ve.add(f("connection"), "device %q references unknown connection %q", d.ID, d.Connection)
		}
		switch {
		case d.UnitID >= 1 && d.UnitID <= 247:
		case d.UnitID == UnitIDDirectTCP:
			if ok && ct != TypeModbusTCP {
				ve.add(f("unit_id"), "device %q: unit_id 255 is only allowed on modbus_tcp connections", d.ID)
			}
		default:
			ve.add(f("unit_id"), "device %q: unit_id must be 1-247 (or 255 on modbus_tcp), got %d", d.ID, d.UnitID)
		}
		if ok {
			k := d.Connection + "/" + strconv.Itoa(d.UnitID)
			if other, dup := unitSeen[k]; dup {
				ve.add(f("unit_id"), "device %q duplicates unit_id %d on connection %q already used by %q", d.ID, d.UnitID, d.Connection, other)
			} else {
				unitSeen[k] = d.ID
			}
		}
		if !templateNameRE.MatchString(d.Template) {
			ve.add(f("template"), "device %q: invalid template name %q", d.ID, d.Template)
		}
	}
	return ve.err()
}

// A counter's register step (scale x unit factor, in Wh, VARh or VAh) outside
// these bounds draws a warning.
const (
	minSaneCounterFactor = 1e-6
	maxSaneCounterFactor = 1e6
)

// MaxSaneOfflineProbeInterval is the longest offline_probe_interval that does
// not draw a warning (owner answer 100).
const MaxSaneOfflineProbeInterval = 5 * time.Minute

// warn records a setting that is legal but probably wrong. It never fails validation.
func (c *Config) warn(field, format string, args ...any) {
	c.Warnings = append(c.Warnings, field+": "+fmt.Sprintf(format, args...))
}

// gatewayKey normalises host:port so two spellings of one network gateway
// compare equal (case, IPv6 forms). Two different names for one address are
// not refused: that needs DNS, so it is only a warning (CheckSharedAddresses).
func gatewayKey(host string, port int) string {
	h := strings.ToLower(strings.TrimSpace(host))
	if ip := net.ParseIP(strings.Trim(h, "[]")); ip != nil {
		h = ip.String()
	}
	return net.JoinHostPort(h, strconv.Itoa(port))
}

// checkLoopback requires host:port where host is localhost or a loopback IP.
func checkLoopback(listen string) error {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return fmt.Errorf("must be host:port (got %q): %v", listen, err)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("invalid port in %q", listen)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return nil
	}
	return fmt.Errorf("%q is not a loopback address; the health server must listen on 127.0.0.0/8, ::1 or localhost only", listen)
}

func (t *Template) validate() error {
	ve := &ValidationError{File: t.Path}
	if !templateNameRE.MatchString(t.Template) {
		ve.add("template", "required, letters/digits/_- only (got %q)", t.Template)
	}
	switch t.Addressing {
	case OneBased, ZeroBased:
	default:
		ve.add("addressing", "must be one_based or zero_based (got %q)", t.Addressing)
	}
	if _, err := model.ParseWordOrder(string(t.WordOrder)); err != nil {
		ve.add("word_order", "%v", err)
	}
	if t.MaxBlock < 1 || t.MaxBlock > MaxBlockRegisters {
		ve.add("max_block", "must be 1-%d (got %d)", MaxBlockRegisters, t.MaxBlock)
	}
	if len(t.Blocks) == 0 {
		ve.add("blocks", "at least one block is required")
	}
	minAddr := 0
	if t.Addressing == OneBased {
		minAddr = 1
	}
	blocks := map[string]*Block{}
	for i := range t.Blocks {
		b := &t.Blocks[i]
		f := func(s string) string { return fmt.Sprintf("blocks[%d].%s", i, s) }
		if !keyRE.MatchString(b.Name) {
			ve.add(f("name"), "required, lowercase letters/digits/_ (got %q)", b.Name)
		} else if blocks[b.Name] != nil {
			ve.add(f("name"), "duplicate block name %q", b.Name)
		}
		blocks[b.Name] = b
		if b.Function != 3 && b.Function != 4 {
			ve.add(f("function"), "block %q: only read functions 3 and 4 are allowed (got %d)", b.Name, b.Function)
		}
		if b.Count < 1 || b.Count > t.MaxBlock {
			ve.add(f("count"), "block %q: count must be 1-%d (max_block) (got %d)", b.Name, t.MaxBlock, b.Count)
		}
		if b.Start < minAddr || b.Start+b.Count-1 > 65535 {
			ve.add(f("start"), "block %q: range %d..%d outside %d..65535", b.Name, b.Start, b.Start+b.Count-1, minAddr)
		}
		if b.Rate != RateFast && b.Rate != RateSlow {
			ve.add(f("rate"), "block %q: must be fast or slow (got %q)", b.Name, b.Rate)
		}
	}
	if len(t.Tags) == 0 {
		ve.add("tags", "at least one tag is required")
	}
	keys := map[string]bool{}
	for _, tg := range t.Tags {
		keys[tg.Key] = true
	}
	seen := map[string]bool{}
	type span struct {
		key        string
		start, end int // end exclusive
	}
	byBlock := map[string][]span{}
	for i, tg := range t.Tags {
		f := func(s string) string { return fmt.Sprintf("tags[%d].%s", i, s) }
		if !keyRE.MatchString(tg.Key) {
			ve.add(f("key"), "required, lowercase letters/digits/_ (got %q)", tg.Key)
		} else if seen[tg.Key] {
			ve.add(f("key"), "duplicate tag key %q", tg.Key)
		}
		seen[tg.Key] = true
		w := tg.Type.Words()
		if w == 0 {
			ve.add(f("type"), "tag %q: unknown data type %q", tg.Key, tg.Type)
		}
		if math.IsNaN(tg.Scale) || math.IsInf(tg.Scale, 0) || tg.Scale < 0 {
			ve.add(f("scale"), "tag %q: must be a finite positive number (got %v)", tg.Key, tg.Scale)
		}
		if tg.Min != nil && tg.Max != nil && *tg.Min > *tg.Max {
			ve.add(f("min"), "tag %q: min %v is greater than max %v", tg.Key, *tg.Min, *tg.Max)
		}
		if tg.Counter {
			switch tg.Type {
			case model.Int16, model.Uint16, model.Int32, model.Uint32, model.Int64:
			default:
				ve.add(f("counter"), "tag %q: counter tags must use an integer type (got %q)", tg.Key, tg.Type)
			}
			if tg.Unit == "" {
				ve.add(f("unit"), "template %q, tag %q: No unit is set; a counter needs Wh, kWh, MWh, VARh, kVARh, MVARh, VAh, kVAh or MVAh", t.Template, tg.Key)
			} else if _, factor, ok := CounterUnit(tg.Unit); ok {
				if per := tg.Scale * float64(factor); per > 0 && (per < minSaneCounterFactor || per > maxSaneCounterFactor) {
					stored, _, _ := CounterUnit(tg.Unit)
					t.Warnings = append(t.Warnings, fmt.Sprintf("%s: tag %q: one register step is %s %s; check the scale and unit against the meter",
						f("scale"), tg.Key, strconv.FormatFloat(per, 'f', -1, 64), stored))
				}
			} else {
				ve.add(f("unit"), "template %q, tag %q: counter unit %q is not known; use Wh, kWh, MWh, VARh, kVARh, MVARh, VAh, kVAh or MVAh "+
					"(the letter case of k and M matters)", t.Template, tg.Key, tg.Unit)
			}
		}
		if tg.RolloverBits != nil {
			switch {
			case !tg.Counter:
				ve.add(f("rollover_bits"), "tag %q: rollover_bits is only valid on counter tags", tg.Key)
			case *tg.RolloverBits != 16 && *tg.RolloverBits != 32 && *tg.RolloverBits != 64:
				ve.add(f("rollover_bits"), "tag %q: rollover_bits must be 16, 32 or 64 (got %d)", tg.Key, *tg.RolloverBits)
			}
		}
		if tg.Type == model.PF4Q {
			switch {
			case tg.LeadTag == "":
				ve.add(f("lead_tag"), "tag %q: pf4q tags require lead_tag", tg.Key)
			case !keyRE.MatchString(tg.LeadTag):
				ve.add(f("lead_tag"), "tag %q: invalid lead_tag %q", tg.Key, tg.LeadTag)
			case keys[tg.LeadTag]:
				ve.add(f("lead_tag"), "tag %q: lead_tag %q collides with a register tag key", tg.Key, tg.LeadTag)
			case seen["lead:"+tg.LeadTag]:
				ve.add(f("lead_tag"), "tag %q: lead_tag %q is already used by another tag", tg.Key, tg.LeadTag)
			}
			seen["lead:"+tg.LeadTag] = true
			if tg.Counter {
				ve.add(f("counter"), "tag %q: a pf4q tag cannot be a counter", tg.Key)
			}
		} else if tg.LeadTag != "" {
			ve.add(f("lead_tag"), "tag %q: lead_tag is only valid on pf4q tags", tg.Key)
		}
		b := blocks[tg.Block]
		if b == nil {
			ve.add(f("block"), "tag %q references unknown block %q", tg.Key, tg.Block)
			continue
		}
		if w == 0 {
			continue
		}
		if tg.Addr < b.Start || tg.Addr+w > b.Start+b.Count {
			ve.add(f("addr"), "tag %q: registers %d..%d are outside block %q (%d..%d)",
				tg.Key, tg.Addr, tg.Addr+w-1, b.Name, b.Start, b.Start+b.Count-1)
			continue
		}
		byBlock[tg.Block] = append(byBlock[tg.Block], span{tg.Key, tg.Addr, tg.Addr + w})
	}
	t.validateIdentity(ve, seen, minAddr)
	names := make([]string, 0, len(byBlock))
	for n := range byBlock {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		sp := byBlock[n]
		sort.Slice(sp, func(i, j int) bool { return sp[i].start < sp[j].start })
		for i := 1; i < len(sp); i++ {
			if sp[i].start < sp[i-1].end {
				ve.add("tags", "tags %q (%d..%d) and %q (%d..%d) overlap in block %q",
					sp[i-1].key, sp[i-1].start, sp[i-1].end-1, sp[i].key, sp[i].start, sp[i].end-1, n)
			}
		}
	}
	return ve.err()
}

// counterUnits maps every accepted counter unit to the unit the collector
// stores and the number of those in one template unit (owner answers 67, 70,
// 71). Only the letter case of "var" is free; k and M are exact because m
// means milli.
var counterUnits = func() map[string]counterUnit {
	m := map[string]counterUnit{}
	for prefix, factor := range map[string]int64{"": 1, "k": 1000, "M": 1000000} {
		m[prefix+"Wh"] = counterUnit{"Wh", factor}
		m[prefix+"VAh"] = counterUnit{"VAh", factor}
		for _, v := range []string{"var", "VAr", "VAR"} {
			m[prefix+v+"h"] = counterUnit{"VARh", factor}
		}
	}
	return m
}()

type counterUnit struct {
	stored string
	factor int64
}

// CounterUnit looks up a counter tag's template unit. stored is the unit the
// collector stores the counter in (Wh, VARh or VAh) and factor is how many of
// them make one template unit. ok is false for an empty or unknown unit.
func CounterUnit(unit string) (stored string, factor int64, ok bool) {
	u, ok := counterUnits[unit]
	return u.stored, u.factor, ok
}

// serialPortKey normalises a serial port name so that two spellings of the
// same port compare equal: COM names are case-insensitive and may carry the
// \\.\ device prefix; Linux device paths are cleaned but stay case-sensitive.
func serialPortKey(p string) string {
	p = strings.TrimSpace(p)
	q := strings.TrimPrefix(p, `\\.\`)
	if u := strings.ToUpper(q); strings.HasPrefix(u, "COM") {
		return u
	}
	return path.Clean(q)
}
