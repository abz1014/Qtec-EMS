package redact

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"testing"

	"github.com/stretchr/testify/require"
)

const sentinel = "SENTINEL-PW-123"

type stringer struct{}

func (stringer) String() string { return "dsn=" + sentinel }

func TestErrMasksSecret(t *testing.T) {
	err := fmt.Errorf("login failed for password %s: %w", sentinel, errors.New("boom"))
	got := Err(err, sentinel)
	require.NotContains(t, got.Error(), sentinel)
	require.Contains(t, got.Error(), Mask)

	clean := errors.New("fine")
	require.Same(t, clean, Err(clean, sentinel), "untouched errors keep identity")
	require.NoError(t, Err(nil, sentinel))
	require.Equal(t, clean, Err(clean, ""), "empty secret is ignored")
}

func TestSetMaskAndErr(t *testing.T) {
	var s Set
	s.Add("")
	s.Add(sentinel)
	s.Add(sentinel)
	require.Equal(t, "a ***", s.Mask("a "+sentinel))
	require.NotContains(t, s.Err(errors.New(sentinel)).Error(), sentinel)
	var nilSet *Set
	require.Equal(t, "x", nilSet.Mask("x"))
}

func TestReplaceAttrMasksLogRecords(t *testing.T) {
	var s Set
	s.Add(sentinel)
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{ReplaceAttr: s.ReplaceAttr}))
	log.Info("pw "+sentinel, "a", sentinel, "err", errors.New("x "+sentinel), "s", stringer{}, "n", 3)
	require.NotContains(t, buf.String(), sentinel)
	require.Contains(t, buf.String(), Mask)
}
