package main

import (
	"bufio"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
)

// stdinShutdownEnv tells the API to shut down gracefully when its standard
// input is closed (see apps/api/src/common/stdin-shutdown.ts).
const stdinShutdownEnv = "API_EXIT_ON_STDIN_CLOSE"

var envKeyRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// spec is everything needed to start the child process.
type spec struct {
	Node    string
	App     string
	WorkDir string
	Env     []string // full child environment (host environment plus API settings)
	// Settings are the API keys from the env file (values never printed except safe ones).
	Settings map[string]string
}

// parseEnvFile reads KEY=VALUE lines. Blank lines and lines starting with # are
// ignored. Values are taken literally (no quotes, no expansion).
func parseEnvFile(path string) (map[string]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("env file: %w", err)
	}
	defer func() { _ = f.Close() }()
	out := map[string]string{}
	sc := bufio.NewScanner(f)
	n := 0
	for sc.Scan() {
		n++
		line := strings.TrimSpace(strings.TrimPrefix(sc.Text(), "\ufeff"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		k = strings.TrimSpace(k)
		if !ok || !envKeyRe.MatchString(k) {
			return nil, fmt.Errorf("env file line %d: expected KEY=VALUE", n)
		}
		out[k] = strings.TrimSpace(v)
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("env file: %w", err)
	}
	return out, nil
}

// readPasswordFile returns the first line of the file, trimmed. The value is
// never logged or printed.
func readPasswordFile(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("password file: %w", err)
	}
	line, _, _ := strings.Cut(strings.TrimPrefix(string(b), "\ufeff"), "\n")
	pw := strings.TrimSpace(line)
	if pw == "" {
		return "", errors.New("password file is empty")
	}
	return pw, nil
}

// withPassword returns dsn with the password set. dsn must have a user and no
// password (a password inside the env file is refused so it never sits in a
// plain settings file).
func withPassword(dsn, pw string) (string, error) {
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", errors.New("DATABASE_URL is not a valid postgres:// URL")
	}
	if u.User == nil || u.User.Username() == "" {
		return "", errors.New("DATABASE_URL has no user name")
	}
	u.User = url.UserPassword(u.User.Username(), pw)
	return u.String(), nil
}

func fileExists(p string) error {
	st, err := os.Stat(p)
	if err != nil {
		return err
	}
	if st.IsDir() {
		return fmt.Errorf("%s is a folder, not a file", p)
	}
	return nil
}

// loadSpec checks the files and builds the child process spec.
func loadSpec(o options) (*spec, error) {
	for name, p := range map[string]string{"node": o.node, "app": o.app} {
		if err := fileExists(p); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
	}
	settings, err := parseEnvFile(o.envFile)
	if err != nil {
		return nil, err
	}
	dsn := settings["DATABASE_URL"]
	if dsn == "" {
		return nil, errors.New("DATABASE_URL is missing in the env file")
	}
	if u, err := url.Parse(dsn); err == nil && u.User != nil {
		if _, has := u.User.Password(); has {
			return nil, errors.New("DATABASE_URL in the env file must not contain a password; use -password-file")
		}
	}
	if _, set := settings[stdinShutdownEnv]; set {
		return nil, fmt.Errorf("%s is set by apihost; remove it from the env file", stdinShutdownEnv)
	}
	if o.passwordFile != "" {
		pw, err := readPasswordFile(o.passwordFile)
		if err != nil {
			return nil, err
		}
		if dsn, err = withPassword(dsn, pw); err != nil {
			return nil, err
		}
		settings["DATABASE_URL"] = dsn
	}
	env := os.Environ()
	for k, v := range settings {
		env = append(env, k+"="+v)
	}
	env = append(env, stdinShutdownEnv+"=1")
	// the API settings win over the machine environment: later entries override on Windows and POSIX
	// (os/exec removes duplicates keeping the last).
	return &spec{Node: o.node, App: o.app, WorkDir: o.workDir, Env: env, Settings: settings}, nil
}

// describe prints the plan without secrets.
func (s *spec) describe(o options) string {
	var b strings.Builder
	fmt.Fprintf(&b, "node:      %s\napp:       %s\nworkdir:   %s\nenv file:  %s\n", s.Node, s.App, s.WorkDir, o.envFile)
	if o.passwordFile != "" {
		fmt.Fprintf(&b, "password:  from %s (not shown)\n", o.passwordFile)
	}
	fmt.Fprintf(&b, "log:       %s (rotate at %d MB, keep %d)\nstop wait: %s\nsettings:  ", o.logFile, o.logMaxMB, o.logMaxBackups, o.stopWait)
	keys := make([]string, 0, len(s.Settings))
	for k := range s.Settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	b.WriteString(strings.Join(keys, ", ") + "\n")
	return b.String()
}
