package sink

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

// An unchanged certificate problem is logged once, then every 10 minutes; the
// current time in Go's text does not make it a new problem.
func TestSecureProblemRepeats(t *testing.T) {
	var out bytes.Buffer
	s := New(newFake(), nil, Config{}, storage.SyncSpec{}, slog.New(slog.NewTextHandler(&out, nil)))
	expired := func(at string) error {
		return fmt.Errorf("%w: x509: certificate has expired or is not yet valid: current time %s is after 2026-01-01",
			storage.ErrSecureConnection, at)
	}
	logged := func() int { return strings.Count(out.String(), "level=ERROR") }
	assert.True(t, s.logInsecure(expired("10:00:00")))
	assert.True(t, s.logInsecure(expired("10:00:10")))
	assert.Equal(t, 1, logged())
	assert.Equal(t, 10*time.Minute, insecureLogEvery)
	s.insecureLog = time.Now().Add(-9 * time.Minute)
	s.logInsecure(expired("10:09:00"))
	assert.Equal(t, 1, logged())
	s.insecureLog = time.Now().Add(-10 * time.Minute)
	s.logInsecure(expired("10:10:00"))
	assert.Equal(t, 2, logged())
	s.logInsecure(fmt.Errorf("%w: another reason", storage.ErrSecureConnection))
	assert.Equal(t, 3, logged(), "a new reason is logged at once")
	assert.NotContains(t, out.String(), "level=WARN")
	assert.False(t, s.logInsecure(errors.New("connection refused")))
}
