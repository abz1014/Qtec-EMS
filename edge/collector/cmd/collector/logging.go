package main

import (
	"io"
	"log/slog"
	"os"
	"strings"

	"gopkg.in/natefinch/lumberjack.v2"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

// newLogger builds the JSON slog logger: a rotating file (cfg.Logging.File,
// when set) and, when console is true, stdout. The returned closer closes the
// log file. Secrets are never logged: callers log *config.Config, which
// redacts the database password.
func newLogger(cfg *config.Config, console bool) (*slog.Logger, io.Closer) {
	var ws []io.Writer
	var closer io.Closer = nopCloser{}
	if cfg.Logging.File != "" {
		lj := &lumberjack.Logger{
			Filename:   cfg.Logging.File,
			MaxSize:    cfg.Logging.MaxSizeMB,
			MaxBackups: cfg.Logging.MaxBackups,
		}
		ws = append(ws, lj)
		closer = lj
	}
	if console || len(ws) == 0 {
		ws = append(ws, os.Stdout)
	}
	h := slog.NewJSONHandler(io.MultiWriter(ws...), &slog.HandlerOptions{Level: parseLevel(cfg.Logging.Level)})
	return slog.New(h).With("site", cfg.Site.ID), closer
}

func parseLevel(s string) slog.Level {
	switch strings.ToLower(s) {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

type nopCloser struct{}

func (nopCloser) Close() error { return nil }
