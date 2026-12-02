package jobs

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"testing"

	"github.com/stretchr/testify/require"
)

const gb = int64(1) << 30

func fakeSize(b int64) func(context.Context) (int64, error) {
	return func(context.Context) (int64, error) { return b, nil }
}

func TestSizeAlarmFiresAtThreshold(t *testing.T) {
	max := 10 * gb
	for _, tc := range []struct {
		name  string
		bytes int64
		alarm bool
	}{
		{"well below", gb, false},
		{"just below 80 percent", 8*gb - 1, false},
		{"exactly 80 percent", 8 * gb, true},
		{"above", 9 * gb, true},
		{"at the cap", 10 * gb, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			log := slog.New(slog.NewTextHandler(&buf, nil))
			r, err := SizeCheck{Source: fakeSize(tc.bytes), MaxBytes: max, Log: log}.Check(context.Background())
			require.NoError(t, err)
			require.Equal(t, tc.alarm, r.Alarm)
			require.Equal(t, float64(tc.bytes), metricValue(t, "ems_mssql_data_bytes", "", ""))
			want := 0.0
			if tc.alarm {
				want = 1
			}
			require.Equal(t, want, metricValue(t, "ems_mssql_size_alarm", "", ""))
			require.Equal(t, tc.alarm, bytes.Contains(buf.Bytes(), []byte("SIZE ALARM")), buf.String())
			require.Equal(t, tc.alarm, bytes.Contains(buf.Bytes(), []byte("level=WARN")))
		})
	}
}

func TestSizeAlarmDisabledAndErrors(t *testing.T) {
	r, err := SizeCheck{Source: fakeSize(100 * gb), MaxBytes: 0}.Check(context.Background())
	require.NoError(t, err)
	require.False(t, r.Alarm, "max_db_size_gb 0 disables the alarm")

	// custom threshold
	r, _ = SizeCheck{Source: fakeSize(5 * gb), MaxBytes: 10 * gb, Threshold: 0.5}.Check(context.Background())
	require.True(t, r.Alarm)

	_, err = SizeCheck{Source: func(context.Context) (int64, error) { return 0, errors.New("nope") }, MaxBytes: gb}.Check(context.Background())
	require.Error(t, err)
	rows, err := SizeCheck{Source: fakeSize(1), MaxBytes: gb}.Run(context.Background())
	require.NoError(t, err)
	require.Zero(t, rows)
}
