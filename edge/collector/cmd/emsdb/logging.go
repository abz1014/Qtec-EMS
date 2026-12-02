package main

import (
	"io"
	"log/slog"
	"os"
	"strings"

	"gopkg.in/natefinch/lumberjack.v2"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/emsdb/redact"
)

// newLogger builds the JSON slog logger: a rotating file (cfg.Logging.File,
// when set) and, when console is true, stdout. Every string, error and
// stringer attribute passes through secrets.ReplaceAttr, so a password that
// reached a log call by mistake is masked. The returned closer closes the file.
func newLogger(cfg *config.Config, console bool, secrets *redact.Set) (*slog.Logger, io.Closer) {
	return buildLogger(cfg, console, secrets, os.Stdout)
}

func buildLogger(cfg *config.Config, console bool, secrets *redact.Set, stdout io.Writer) (*slog.Logger, io.Closer) {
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
		ws = append(ws, stdout)
	}
	h := slog.NewJSONHandler(io.MultiWriter(ws...), &slog.HandlerOptions{
		Level:       parseLevel(cfg.Logging.Level),
		ReplaceAttr: secrets.ReplaceAttr,
	})
	return slog.New(h), closer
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
