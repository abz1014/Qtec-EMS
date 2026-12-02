// Package config loads and validates emsdb.yaml, the configuration of the
// PostgreSQL to SQL Server replicator. Passwords never live in the file: a
// "password:" key is rejected and secrets are read from password_file.
package config

import "time"

// Defaults applied when a key is omitted.
const (
	DefaultHealthListen      = "127.0.0.1:9109"
	DefaultSyncInterval      = 60 * time.Second
	DefaultBatchRows         = 5000
	DefaultMaxRowsPerCycle   = 200000
	DefaultOverlap           = 15 * time.Minute
	DefaultEventOverlap      = 60 * time.Minute
	DefaultRangeInterval     = 5 * time.Minute
	DefaultDailyInterval     = 15 * time.Minute
	DefaultEnergyWindow      = 2*time.Hour + 15*time.Minute
	DefaultRollupWindow      = 3 * time.Hour
	DefaultMaxLag            = 15 * time.Minute
	DefaultReconcileMaxAge   = 26 * time.Hour
	DefaultConnectTimeout    = 5 * time.Second
	DefaultMaxDBSizeGB       = 10
	DefaultSizeCheckInterval = time.Hour

	// MinSourceRetentionDays is the shortest PG retention of any replicated
	// table (sample is 90 d but is not replicated; sample_1m is 730 d). The
	// reconcile lookback must stay below it, or PG retention would look like
	// a mismatch.
	MinSourceRetentionDays = 90
)

// Engines and modes.
const (
	EnginePostgres  = "postgres"
	EngineSQLServer = "sqlserver"

	AuthWindows = "windows"
	AuthSQL     = "sql"

	ModeReplicate = "replicate"
	ModeVerify    = "verify"
	ModeOff       = "off"
)

// StreamNames are the stream keys accepted under sync.streams.
var StreamNames = []string{
	"meta", "counter_reading", "sample_1m", "event",
	"energy_1m", "sample_1h", "sample_1d", "energy_1h", "energy_1d",
}

// Config is the whole emsdb.yaml.
type Config struct {
	Source    Source    `yaml:"source"`
	Target    Target    `yaml:"target"`
	Sync      Sync      `yaml:"sync"`
	Reconcile Reconcile `yaml:"reconcile"`
	Jobs      Jobs      `yaml:"jobs"`
	Health    Health    `yaml:"health"`
	Logging   Logging   `yaml:"logging"`

	// Path is the absolute path of the file; Dir its directory.
	Path string `yaml:"-"`
	Dir  string `yaml:"-"`
}

// Source is the PostgreSQL/TimescaleDB database that is read.
type Source struct {
	Engine         string        `yaml:"engine"`
	Host           string        `yaml:"host"`
	Port           int           `yaml:"port"`
	Name           string        `yaml:"name"`
	User           string        `yaml:"user"`
	PasswordFile   string        `yaml:"password_file"`
	SSLMode        string        `yaml:"sslmode"`
	ConnectTimeout time.Duration `yaml:"connect_timeout"`
}

// Target is the SQL Server database that is written.
type Target struct {
	Engine                 string `yaml:"engine"`
	Host                   string `yaml:"host"`
	Instance               string `yaml:"instance"`
	Port                   int    `yaml:"port"`
	Name                   string `yaml:"name"`
	Auth                   string `yaml:"auth"` // windows | sql
	User                   string `yaml:"user"`
	PasswordFile           string `yaml:"password_file"`
	Encrypt                bool   `yaml:"encrypt"`
	TrustServerCertificate bool   `yaml:"trust_server_certificate"`
	MaxDBSizeGB            int    `yaml:"max_db_size_gb"`

	ConnectTimeout time.Duration `yaml:"connect_timeout"`
}

// Sync controls the replication cycle.
type Sync struct {
	Interval        time.Duration     `yaml:"interval"`
	BatchRows       int               `yaml:"batch_rows"`
	MaxRowsPerCycle int               `yaml:"max_rows_per_cycle"`
	Overlap         time.Duration     `yaml:"overlap"`
	EventOverlap    time.Duration     `yaml:"event_overlap"`
	RangeInterval   time.Duration     `yaml:"range_interval"` // energy_1m, hourly rollups
	DailyInterval   time.Duration     `yaml:"daily_interval"` // daily rollups
	EnergyWindow    time.Duration     `yaml:"energy_window"`
	RollupWindow    time.Duration     `yaml:"rollup_window"`
	Streams         map[string]string `yaml:"streams"` // replicate | verify | off
}

// Reconcile controls the fingerprint comparison of recent history.
type Reconcile struct {
	Enabled    bool   `yaml:"enabled"`
	HourlyDays int    `yaml:"hourly_days"`
	DailyDays  int    `yaml:"daily_days"`
	DailyAt    string `yaml:"daily_at"` // HH:MM source-local (PKT) time
	WeeklyDays int    `yaml:"weekly_days"`
}

// Jobs controls the maintenance scheduler.
type Jobs struct {
	RetentionAt       string        `yaml:"retention_at"`
	ReorganizeWeekday string        `yaml:"reorganize_weekday"`
	SizeCheckInterval time.Duration `yaml:"size_check_interval"`
}

// Health is the loopback-only HTTP endpoint.
type Health struct {
	Listen          string        `yaml:"listen"`
	MaxLag          time.Duration `yaml:"max_lag"`
	ReconcileMaxAge time.Duration `yaml:"reconcile_max_age"`
	StartupGrace    time.Duration `yaml:"startup_grace"`
}

// Logging is the rotating JSON log file.
type Logging struct {
	File       string `yaml:"file"`
	Level      string `yaml:"level"`
	MaxSizeMB  int    `yaml:"max_size_mb"`
	MaxBackups int    `yaml:"max_backups"`
}

// EnabledStreams returns the stream names whose mode is replicate or verify,
// in StreamNames order.
func (c *Config) EnabledStreams() []string {
	var out []string
	for _, n := range StreamNames {
		if c.Sync.Streams[n] != ModeOff {
			out = append(out, n)
		}
	}
	return out
}
