// Package migrate applies the SQL Server migrations in db/mssql/migrations.
//
// Files follow golang-migrate naming (NNNN_name.up.sql / .down.sql) but are
// GO-batch T-SQL scripts, which golang-migrate's sqlserver driver cannot run.
// The applier splits them on GO lines, runs each file and its state update in
// ONE transaction (unless the first line is "-- ems:no-transaction") and keeps
// golang-migrate's state table dbo.schema_migrations(version bigint PK,
// dirty bit), so the migrate CLI can still read the version.
package migrate

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// NoTransactionMarker as the first line of a file runs it outside a transaction.
const NoTransactionMarker = "-- ems:no-transaction"

const lockResource = "ems_schema_migrate"

var fileRe = regexp.MustCompile(`^(\d+)_(.+)\.(up|down)\.sql$`)

// File is one migration script.
type File struct {
	Version       int64
	Name          string
	Batches       []string
	NoTransaction bool
}

// Migrator applies migrations to one database.
type Migrator struct {
	db       *sql.DB
	up       map[int64]File
	down     map[int64]File
	versions []int64 // ascending, versions that have an up file
	secrets  []string
	// OnApply, when set, is called before each file is applied.
	OnApply func(direction string, f File)
}

// NewFromDir loads the migration files from a directory.
func NewFromDir(db *sql.DB, dir string) (*Migrator, error) {
	return New(db, os.DirFS(dir))
}

// New loads *.up.sql and *.down.sql from fsys (top level).
func New(db *sql.DB, fsys fs.FS) (*Migrator, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("mssql migrate: read migrations: %w", err)
	}
	m := &Migrator{db: db, up: map[int64]File{}, down: map[int64]File{}}
	for _, e := range entries {
		sm := fileRe.FindStringSubmatch(e.Name())
		if e.IsDir() || sm == nil {
			continue
		}
		v, err := strconv.ParseInt(sm[1], 10, 64)
		if err != nil || v <= 0 {
			return nil, fmt.Errorf("mssql migrate: %s: bad version", e.Name())
		}
		raw, err := fs.ReadFile(fsys, e.Name())
		if err != nil {
			return nil, fmt.Errorf("mssql migrate: %w", err)
		}
		text := strings.TrimPrefix(string(raw), "\ufeff")
		first, _, _ := strings.Cut(text, "\n")
		f := File{
			Version:       v,
			Name:          e.Name(),
			Batches:       SplitBatches(text),
			NoTransaction: strings.TrimRight(first, "\r") == NoTransactionMarker,
		}
		target := m.up
		if sm[3] == "down" {
			target = m.down
		}
		if prev, dup := target[v]; dup {
			return nil, fmt.Errorf("mssql migrate: %s and %s have the same version", prev.Name, f.Name)
		}
		target[v] = f
	}
	if len(m.up) == 0 {
		return nil, errors.New("mssql migrate: no *.up.sql files found")
	}
	for v := range m.up {
		m.versions = append(m.versions, v)
	}
	sort.Slice(m.versions, func(i, j int) bool { return m.versions[i] < m.versions[j] })
	return m, nil
}

// WithSecrets registers strings (passwords) that are removed from returned errors.
func (m *Migrator) WithSecrets(secrets ...string) *Migrator {
	m.secrets = append(m.secrets, secrets...)
	return m
}

// Latest is the newest version that has an up file.
func (m *Migrator) Latest() int64 { return m.versions[len(m.versions)-1] }

// Version returns the recorded version (0 = none) and the dirty flag.
func (m *Migrator) Version(ctx context.Context) (int64, bool, error) {
	conn, err := m.db.Conn(ctx)
	if err != nil {
		return 0, false, m.scrub(err)
	}
	defer func() { _ = conn.Close() }()
	if err := ensureTable(ctx, conn); err != nil {
		return 0, false, m.scrub(err)
	}
	v, d, err := readState(ctx, conn)
	return v, d, m.scrub(err)
}

// Up applies every pending migration and returns how many files ran.
func (m *Migrator) Up(ctx context.Context) (int, error) { return m.run(ctx, 1<<30) }

// Down reverts every applied migration and returns how many files ran.
func (m *Migrator) Down(ctx context.Context) (int, error) { return m.run(ctx, -(1 << 30)) }

// Steps applies n migrations up (n > 0) or reverts -n migrations (n < 0).
func (m *Migrator) Steps(ctx context.Context, n int) (int, error) { return m.run(ctx, n) }

func (m *Migrator) run(ctx context.Context, n int) (applied int, err error) {
	if n == 0 {
		return 0, nil
	}
	conn, err := m.db.Conn(ctx)
	if err != nil {
		return 0, m.scrub(err)
	}
	defer func() { _ = conn.Close() }()

	if err := lock(ctx, conn); err != nil {
		return 0, m.scrub(err)
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(),
			"EXEC sp_releaseapplock @Resource = N'"+lockResource+"', @LockOwner = N'Session'")
	}()

	if err := ensureTable(ctx, conn); err != nil {
		return 0, m.scrub(err)
	}
	cur, dirty, err := readState(ctx, conn)
	if err != nil {
		return 0, m.scrub(err)
	}
	if dirty {
		return 0, fmt.Errorf("mssql migrate: schema_migrations is dirty at version %d: a previous migration failed part-way; repair the schema by hand, then fix the state row", cur)
	}

	dir := "up"
	var plan []File
	if n > 0 {
		for _, v := range m.versions {
			if v > cur {
				plan = append(plan, m.up[v])
			}
		}
	} else {
		dir = "down"
		for i := len(m.versions) - 1; i >= 0; i-- {
			v := m.versions[i]
			if v > cur {
				continue
			}
			f, ok := m.down[v]
			if !ok {
				return 0, fmt.Errorf("mssql migrate: no down file for version %d", v)
			}
			plan = append(plan, f)
		}
		n = -n
	}
	if len(plan) > n {
		plan = plan[:n]
	}

	for _, f := range plan {
		after := f.Version
		if dir == "down" {
			after = 0
			for _, v := range m.versions {
				if v < f.Version {
					after = v
				}
			}
		}
		if m.OnApply != nil {
			m.OnApply(dir, f)
		}
		if err := m.apply(ctx, conn, f, after); err != nil {
			return applied, m.scrub(fmt.Errorf("%s %s: %w", dir, f.Name, err))
		}
		applied++
	}
	return applied, nil
}

func (m *Migrator) apply(ctx context.Context, conn *sql.Conn, f File, after int64) error {
	if f.NoTransaction {
		if err := setState(ctx, conn, f.Version, true); err != nil {
			return err
		}
		for _, b := range f.Batches {
			if _, err := conn.ExecContext(ctx, b); err != nil {
				return err // left dirty on purpose
			}
		}
		return setState(ctx, conn, after, false)
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	for _, b := range f.Batches {
		if _, err := tx.ExecContext(ctx, b); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	if err := setStateTx(ctx, tx, after); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func ensureTable(ctx context.Context, e execer) error {
	_, err := e.ExecContext(ctx, `IF OBJECT_ID(N'dbo.schema_migrations', N'U') IS NULL
CREATE TABLE dbo.schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty bit NOT NULL)`)
	return err
}

func readState(ctx context.Context, conn *sql.Conn) (int64, bool, error) {
	var v int64
	var d bool
	err := conn.QueryRowContext(ctx, "SELECT TOP 1 version, dirty FROM dbo.schema_migrations").Scan(&v, &d)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	return v, d, err
}

func setState(ctx context.Context, e execer, v int64, dirty bool) error {
	return writeState(ctx, e, v, dirty)
}

func setStateTx(ctx context.Context, tx *sql.Tx, v int64) error {
	return writeState(ctx, tx, v, false)
}

func writeState(ctx context.Context, e execer, v int64, dirty bool) error {
	if _, err := e.ExecContext(ctx, "DELETE FROM dbo.schema_migrations"); err != nil {
		return err
	}
	if v == 0 {
		return nil
	}
	_, err := e.ExecContext(ctx, "INSERT INTO dbo.schema_migrations (version, dirty) VALUES (@p1, @p2)", v, dirty)
	return err
}

func lock(ctx context.Context, conn *sql.Conn) error {
	var rc int
	err := conn.QueryRowContext(ctx, `DECLARE @r int;
EXEC @r = sp_getapplock @Resource = N'`+lockResource+`', @LockMode = N'Exclusive', @LockOwner = N'Session', @LockTimeout = 60000;
SELECT @r;`).Scan(&rc)
	if err != nil {
		return err
	}
	if rc < 0 {
		return fmt.Errorf("mssql migrate: could not take the migration lock (sp_getapplock returned %d)", rc)
	}
	return nil
}

type scrubbed struct {
	msg string
	err error
}

func (s *scrubbed) Error() string { return s.msg }
func (s *scrubbed) Unwrap() error { return s.err }

func (m *Migrator) scrub(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	changed := false
	for _, s := range m.secrets {
		if s != "" && strings.Contains(msg, s) {
			msg = strings.ReplaceAll(msg, s, "****")
			changed = true
		}
	}
	if !changed {
		return err
	}
	return &scrubbed{msg: msg, err: err}
}
