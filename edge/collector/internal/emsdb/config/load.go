package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

func defaultConfig() Config {
	streams := make(map[string]string, len(StreamNames))
	for _, n := range StreamNames {
		streams[n] = ModeReplicate
	}
	return Config{
		Source: Source{
			Engine: EnginePostgres, Host: "localhost", Port: 5432, SSLMode: "prefer",
			ConnectTimeout: DefaultConnectTimeout,
		},
		Target: Target{
			Engine: EngineSQLServer, Host: "localhost", Auth: AuthWindows,
			Encrypt: true, MaxDBSizeGB: DefaultMaxDBSizeGB, ConnectTimeout: DefaultConnectTimeout,
		},
		Sync: Sync{
			Interval: DefaultSyncInterval, BatchRows: DefaultBatchRows,
			MaxRowsPerCycle: DefaultMaxRowsPerCycle, Overlap: DefaultOverlap,
			EventOverlap: DefaultEventOverlap, RangeInterval: DefaultRangeInterval,
			DailyInterval: DefaultDailyInterval, EnergyWindow: DefaultEnergyWindow,
			RollupWindow: DefaultRollupWindow, Streams: streams,
		},
		Reconcile: Reconcile{Enabled: true, HourlyDays: 2, DailyDays: 10, DailyAt: "02:30"},
		Jobs:      Jobs{RetentionAt: "03:30", ReorganizeWeekday: "sunday", SizeCheckInterval: DefaultSizeCheckInterval},
		Health: Health{
			Listen: DefaultHealthListen, MaxLag: DefaultMaxLag, ReconcileMaxAge: DefaultReconcileMaxAge,
			StartupGrace: 5 * time.Minute,
		},
		Logging: Logging{Level: "info", MaxSizeMB: 50, MaxBackups: 5},
	}
}

// Load reads, parses and validates the file at path.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	return Parse(data, path)
}

// Parse decodes and validates YAML. path is used for messages and as the
// base for relative paths; it need not exist.
func Parse(data []byte, path string) (*Config, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	if err := rejectPasswordKeys(data); err != nil {
		return nil, fmt.Errorf("config %s: %w", abs, err)
	}
	cfg := defaultConfig()
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, fmt.Errorf("config %s: file is empty", abs)
		}
		return nil, fmt.Errorf("config %s: %v", abs, err)
	}
	// sync.streams given in the file only overrides the listed streams.
	merged := defaultConfig().Sync.Streams
	for k, v := range cfg.Sync.Streams {
		merged[k] = v
	}
	cfg.Sync.Streams = merged

	cfg.Path = abs
	cfg.Dir = filepath.Dir(abs)
	cfg.Source.PasswordFile = cfg.resolve(cfg.Source.PasswordFile)
	cfg.Target.PasswordFile = cfg.resolve(cfg.Target.PasswordFile)
	cfg.Logging.File = cfg.resolve(cfg.Logging.File)
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (c *Config) resolve(p string) string {
	if p == "" || filepath.IsAbs(p) {
		return p
	}
	return filepath.Clean(filepath.Join(c.Dir, p))
}

// rejectPasswordKeys fails when any mapping key anywhere in the document is
// "password" (or "passwd", "pwd"), so a secret cannot be committed by habit.
func rejectPasswordKeys(data []byte) error {
	var doc yaml.Node
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil // a syntax error is reported by the strict decode
	}
	var bad []string
	var walk func(n *yaml.Node, path string)
	walk = func(n *yaml.Node, path string) {
		switch n.Kind {
		case yaml.DocumentNode, yaml.SequenceNode:
			for i, c := range n.Content {
				walk(c, path+"["+strconv.Itoa(i)+"]")
			}
		case yaml.MappingNode:
			for i := 0; i+1 < len(n.Content); i += 2 {
				k := n.Content[i]
				p := strings.TrimPrefix(path+"."+k.Value, ".")
				switch strings.ToLower(k.Value) {
				case "password", "passwd", "pwd":
					bad = append(bad, fmt.Sprintf("%s (line %d)", p, k.Line))
				}
				walk(n.Content[i+1], p)
			}
		}
	}
	walk(&doc, "")
	if len(bad) == 0 {
		return nil
	}
	return fmt.Errorf("%s: passwords must never be stored in YAML; use password_file", strings.Join(bad, ", "))
}

// ValidationError lists every problem found, not only the first.
type ValidationError struct {
	File   string
	Issues []string
}

func (e *ValidationError) Error() string {
	var b strings.Builder
	fmt.Fprintf(&b, "config %s: %d problem(s)", e.File, len(e.Issues))
	for _, i := range e.Issues {
		b.WriteString("\n  - " + i)
	}
	return b.String()
}

type validator struct{ issues []string }

func (v *validator) add(field, format string, a ...any) {
	v.issues = append(v.issues, field+": "+fmt.Sprintf(format, a...))
}

var (
	hhmmRE    = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	weekdays  = map[string]bool{"monday": true, "tuesday": true, "wednesday": true, "thursday": true, "friday": true, "saturday": true, "sunday": true}
	sslModes  = map[string]bool{"disable": true, "allow": true, "prefer": true, "require": true, "verify-ca": true, "verify-full": true}
	logLevels = map[string]bool{"debug": true, "info": true, "warn": true, "error": true}
)

func (c *Config) validate() error {
	v := &validator{}
	s, t := c.Source, c.Target

	if s.Engine != EnginePostgres {
		v.add("source.engine", "must be %q (got %q)", EnginePostgres, s.Engine)
	}
	if s.Host == "" {
		v.add("source.host", "required")
	}
	if s.Port < 1 || s.Port > 65535 {
		v.add("source.port", "must be 1-65535 (got %d)", s.Port)
	}
	if s.Name == "" {
		v.add("source.name", "required")
	}
	if s.User == "" {
		v.add("source.user", "required")
	}
	if s.PasswordFile == "" {
		v.add("source.password_file", "required (passwords are never stored in the YAML)")
	}
	if !sslModes[s.SSLMode] {
		v.add("source.sslmode", "invalid value %q", s.SSLMode)
	}

	if t.Engine != EngineSQLServer {
		v.add("target.engine", "must be %q (got %q)", EngineSQLServer, t.Engine)
	}
	if t.Host == "" {
		v.add("target.host", "required")
	}
	if t.Port < 0 || t.Port > 65535 {
		v.add("target.port", "must be 0-65535 (got %d)", t.Port)
	}
	if t.Instance != "" && t.Port != 0 {
		v.add("target.instance", "set either instance or port, not both")
	}
	if t.Name == "" {
		v.add("target.name", "required")
	}
	switch t.Auth {
	case AuthWindows:
		if t.User != "" || t.PasswordFile != "" {
			v.add("target.auth", "windows auth uses the service account; remove target.user and target.password_file")
		}
	case AuthSQL:
		if t.User == "" {
			v.add("target.user", "required for auth: sql")
		}
		if t.PasswordFile == "" {
			v.add("target.password_file", "required for auth: sql")
		}
	default:
		v.add("target.auth", "must be %q or %q (got %q)", AuthWindows, AuthSQL, t.Auth)
	}
	if t.TrustServerCertificate && !IsLoopbackHost(t.Host) {
		v.add("target.trust_server_certificate", "may be true only for a loopback host (localhost, 127.0.0.0/8, ::1); host is %q", t.Host)
	}
	if !t.Encrypt && !IsLoopbackHost(t.Host) {
		v.add("target.encrypt", "may be false only for a loopback host; host is %q", t.Host)
	}
	if t.MaxDBSizeGB < 0 {
		v.add("target.max_db_size_gb", "must be >= 0 (0 disables the size alarm)")
	}

	y := c.Sync
	posDur := func(field string, d time.Duration) {
		if d <= 0 {
			v.add(field, "must be > 0")
		}
	}
	posDur("sync.interval", y.Interval)
	posDur("sync.overlap", y.Overlap)
	posDur("sync.event_overlap", y.EventOverlap)
	posDur("sync.range_interval", y.RangeInterval)
	posDur("sync.daily_interval", y.DailyInterval)
	posDur("sync.energy_window", y.EnergyWindow)
	posDur("sync.rollup_window", y.RollupWindow)
	if y.BatchRows < 1 || y.BatchRows > 100000 {
		v.add("sync.batch_rows", "must be 1-100000 (got %d)", y.BatchRows)
	}
	if y.MaxRowsPerCycle < y.BatchRows {
		v.add("sync.max_rows_per_cycle", "must be >= batch_rows (got %d)", y.MaxRowsPerCycle)
	}
	names := make([]string, 0, len(y.Streams))
	for n := range y.Streams {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		known := false
		for _, k := range StreamNames {
			known = known || k == n
		}
		if !known {
			v.add("sync.streams."+n, "unknown stream (known: %s)", strings.Join(StreamNames, ", "))
			continue
		}
		switch y.Streams[n] {
		case ModeReplicate, ModeVerify, ModeOff:
		default:
			v.add("sync.streams."+n, "must be replicate, verify or off (got %q)", y.Streams[n])
		}
	}
	if y.Streams["meta"] == ModeOff {
		for _, n := range names {
			if n != "meta" && y.Streams[n] == ModeReplicate {
				v.add("sync.streams.meta", "meta cannot be off while %s replicates (rows need their site/device/tag)", n)
				break
			}
		}
	}

	r := c.Reconcile
	if r.HourlyDays < 0 || r.DailyDays < 0 || r.WeeklyDays < 0 {
		v.add("reconcile", "day counts must be >= 0")
	}
	if r.Enabled {
		if r.HourlyDays > r.DailyDays && r.DailyDays > 0 {
			v.add("reconcile.hourly_days", "must be <= daily_days")
		}
		if !hhmmRE.MatchString(r.DailyAt) {
			v.add("reconcile.daily_at", "must be HH:MM (got %q)", r.DailyAt)
		}
		longest := max(r.HourlyDays, r.DailyDays, r.WeeklyDays)
		if longest >= MinSourceRetentionDays {
			v.add("reconcile", "lookback of %d days must be shorter than the smallest source retention (%d days), or retention would look like a mismatch", longest, MinSourceRetentionDays)
		}
	}

	j := c.Jobs
	if !hhmmRE.MatchString(j.RetentionAt) {
		v.add("jobs.retention_at", "must be HH:MM (got %q)", j.RetentionAt)
	}
	if !weekdays[strings.ToLower(j.ReorganizeWeekday)] {
		v.add("jobs.reorganize_weekday", "must be a weekday name (got %q)", j.ReorganizeWeekday)
	}
	posDur("jobs.size_check_interval", j.SizeCheckInterval)

	if err := CheckLoopback(c.Health.Listen); err != nil {
		v.add("health.listen", "%v", err)
	}
	posDur("health.max_lag", c.Health.MaxLag)
	posDur("health.reconcile_max_age", c.Health.ReconcileMaxAge)
	if c.Health.StartupGrace < 0 {
		v.add("health.startup_grace", "must be >= 0")
	}

	if !logLevels[strings.ToLower(c.Logging.Level)] {
		v.add("logging.level", "must be debug, info, warn or error (got %q)", c.Logging.Level)
	}
	if c.Logging.MaxSizeMB < 1 {
		v.add("logging.max_size_mb", "must be >= 1")
	}
	if c.Logging.MaxBackups < 0 {
		v.add("logging.max_backups", "must be >= 0")
	}

	if len(v.issues) == 0 {
		return nil
	}
	return &ValidationError{File: c.Path, Issues: v.issues}
}

// IsLoopbackHost reports whether host names this machine only: localhost,
// the SQL Server local aliases "." and "(local)", or a loopback IP.
func IsLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	switch h {
	case "localhost", ".", "(local)":
		return true
	}
	ip := net.ParseIP(strings.Trim(h, "[]"))
	return ip != nil && ip.IsLoopback()
}

// CheckLoopback requires host:port (port 1-65535) where host is localhost or a
// loopback IP. It is the rule for health.listen in the config file.
func CheckLoopback(listen string) error {
	if err := CheckLoopbackAddr(listen); err != nil {
		return err
	}
	if _, port, _ := net.SplitHostPort(listen); port == "0" {
		return fmt.Errorf("invalid port in %q", listen)
	}
	return nil
}

// CheckLoopbackAddr is CheckLoopback that also accepts port 0 (an ephemeral
// port, for tests).
func CheckLoopbackAddr(listen string) error {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return fmt.Errorf("must be host:port (got %q): %v", listen, err)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 0 || n > 65535 {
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
