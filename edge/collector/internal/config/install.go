package config

import (
	"bufio"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// CheckInstall compares a site.yaml with the install it sits in (owner answer
// 191). An install is recognised by api.env next to site.yaml
// (<root>\config, written by tools/install); elsewhere nothing is checked.
// Everything it finds is a warning: none of it stops the collector.
func (c *Config) CheckInstall() []string {
	env := filepath.Join(c.Dir, "api.env")
	dsn, err := envValue(env, "DATABASE_URL")
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	var out []string
	warn := func(format string, a ...any) { out = append(out, fmt.Sprintf(format, a...)) }

	root := filepath.Dir(c.Dir)
	if !samePath(c.TemplatesDir, filepath.Join(root, "templates")) {
		warn(`templates_dir is "%s"; the install's templates are in "%s"`, c.TemplatesDir, filepath.Join(root, "templates"))
	}
	inFolder := func(key, p, folder string) {
		if dir := filepath.Join(root, folder); p != "" && !samePath(filepath.Dir(p), dir) {
			warn(`%s is "%s"; the install uses the folder "%s"`, key, p, dir)
		}
	}
	inFolder("buffer.path", c.Buffer.Path, "data")
	inFolder("logging.file", c.Logging.File, "logs")
	if c.Database.PasswordFile == "" {
		warn(`database.password_file is not set; the install keeps the password in "%s"`, filepath.Join(root, "secrets", "db-password.txt"))
	}
	inFolder("database.password_file", c.Database.PasswordFile, "secrets")
	if p := c.Database.PasswordFile; p != "" {
		if _, err := os.Stat(p); errors.Is(err, fs.ErrNotExist) {
			warn(`database.password_file "%s" does not exist`, p)
		}
	}

	if err != nil {
		warn("the database settings were not compared: %s cannot be read (%v)", env, err)
		return out
	}
	u, err := url.Parse(dsn)
	// Without a user part, or with a piece of it behind the host, the URL was
	// split in the wrong place (a password holding / # or ?): use nothing of it.
	if err != nil || u.User == nil || u.Fragment != "" || strings.Contains(u.Path+u.RawQuery, "@") {
		warn("the database settings were not compared: no usable DATABASE_URL in %s", env)
		return out
	}
	port := u.Port()
	if port == "" {
		port = "5432"
	}
	sameHost := strings.EqualFold(u.Hostname(), c.Database.Host) || (isLocalHost(u.Hostname()) && c.Database.IsLocal())
	name := strings.TrimPrefix(u.Path, "/")
	if !sameHost || port != strconv.Itoa(c.Database.Port) || name != c.Database.Name {
		warn("the collector writes to database %s:%d/%s but the API of this install reads %s:%s/%s",
			c.Database.Host, c.Database.Port, c.Database.Name, u.Hostname(), port, name)
	}
	if user := u.User.Username(); user != "" && user != c.Database.User {
		warn(`database.user is "%s" but the API of this install logs in as "%s"`, c.Database.User, user)
	}
	return out
}

func samePath(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// envValue reads one KEY=value line of an env file.
func envValue(path, key string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		k, v, ok := strings.Cut(strings.TrimSpace(sc.Text()), "=")
		if ok && strings.TrimSpace(k) == key {
			return strings.TrimSpace(v), nil
		}
	}
	return "", sc.Err()
}
