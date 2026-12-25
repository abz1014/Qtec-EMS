package winsvc

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPreshutdownMillis(t *testing.T) {
	ms, err := preshutdownMillis(60 * time.Second)
	require.NoError(t, err)
	assert.EqualValues(t, 60000, ms)
	for _, d := range []time.Duration{-time.Second, 0, 999 * time.Millisecond, 50 * 24 * time.Hour} {
		_, err := preshutdownMillis(d)
		assert.Error(t, err, d)
	}
}
