// Package redact masks secrets (passwords) in error text and log records.
// emsdb registers every secret it reads and routes errors and slog attributes
// through a Set, so a password cannot reach a log file or a returned error
// even if a driver echoes it back.
package redact

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
)

// Mask replaces a secret in text.
const Mask = "***"

// Set is a concurrency-safe collection of secrets.
type Set struct {
	mu      sync.RWMutex
	secrets []string
}

// Add registers a secret. Empty values are ignored.
func (s *Set) Add(secret string) {
	if secret == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.secrets {
		if x == secret {
			return
		}
	}
	s.secrets = append(s.secrets, secret)
}

// Mask returns text with every registered secret replaced.
func (s *Set) Mask(text string) string {
	if s == nil {
		return text
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return maskAll(text, s.secrets)
}

// Err returns err unchanged unless its text contains a secret, in which case
// it returns an error with the secret masked. The original error chain is
// not preserved in that case, on purpose: it would still carry the secret.
func (s *Set) Err(err error) error {
	if err == nil || s == nil {
		return err
	}
	msg := err.Error()
	if m := s.Mask(msg); m != msg {
		return errors.New(m)
	}
	return err
}

// ReplaceAttr is a slog.HandlerOptions.ReplaceAttr that masks secrets in
// string, error and stringer attribute values.
func (s *Set) ReplaceAttr(_ []string, a slog.Attr) slog.Attr {
	if s == nil {
		return a
	}
	switch a.Value.Kind() {
	case slog.KindString:
		a.Value = slog.StringValue(s.Mask(a.Value.String()))
	case slog.KindAny:
		switch v := a.Value.Any().(type) {
		case error:
			a.Value = slog.StringValue(s.Mask(v.Error()))
		case fmt.Stringer:
			a.Value = slog.StringValue(s.Mask(v.String()))
		}
	}
	return a
}

// Err masks the given secrets in err without needing a Set.
func Err(err error, secrets ...string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if m := maskAll(msg, secrets); m != msg {
		return errors.New(m)
	}
	return err
}

func maskAll(text string, secrets []string) string {
	for _, sec := range secrets {
		if sec != "" {
			text = strings.ReplaceAll(text, sec, Mask)
		}
	}
	return text
}
