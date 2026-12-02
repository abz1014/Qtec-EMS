package replicate

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

var t0 = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func mkRows(n int, val string) []Row {
	rows := make([]Row, n)
	for i := range rows {
		rows[i] = Row{t0.Add(time.Duration(i) * time.Minute), int32(1), val}
	}
	return rows
}

func appendStream() *FakeStream {
	return &FakeStream{StreamName: StreamSample1m, TableName: "sample_1m", StreamMode: ModeAppend,
		Cols: []string{"bucket", "tag_id", "v"}, Every: time.Minute, Overlap: 15 * time.Minute}
}

// copyAll is the minimal append loop H4 will replace: it shows how the
// interfaces fit together and exercises the fakes.
func copyAll(ctx context.Context, src Source, dst Target, s Stream, limit int) error {
	st, err := dst.LoadState(ctx, s.Name())
	if err != nil {
		return err
	}
	snap, err := src.Snapshot(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = snap.Close() }()
	w, ok := s.Plan(st, snap.Now())
	if !ok {
		return nil
	}
	after := ""
	for {
		pg, err := snap.ReadPage(ctx, PageRequest{Stream: s, Window: w, After: after, Limit: limit})
		if err != nil {
			return err
		}
		adv := Advance{Cursor: pg.Next}
		if pg.Done {
			adv = Advance{Watermark: w.To}
		}
		if _, err := dst.Append(ctx, s, pg.Batch, adv); err != nil {
			return err
		}
		if pg.Done {
			return nil
		}
		after = pg.Next
	}
}

func TestFakeAppendPagesAndIdempotentReplay(t *testing.T) {
	ctx := context.Background()
	src := NewFakeSource(func() time.Time { return t0.Add(time.Hour) })
	src.Put("sample_1m", mkRows(25, "a")...)
	dst := NewFakeTarget()
	s := appendStream()

	require.NoError(t, copyAll(ctx, src, dst, s, 10))
	require.Len(t, dst.Rows("sample_1m"), 25)
	st, _ := dst.LoadState(ctx, s.Name())
	require.Equal(t, t0.Add(time.Hour), st.Watermark)

	// Replay (overlap re-reads rows): no duplicates.
	require.NoError(t, copyAll(ctx, src, dst, s, 10))
	require.Len(t, dst.Rows("sample_1m"), 25)
}

func TestFakeTargetFailureLeavesStateAndRowsUnchanged(t *testing.T) {
	ctx := context.Background()
	src := NewFakeSource(func() time.Time { return t0.Add(time.Hour) })
	src.Put("sample_1m", mkRows(25, "a")...)
	dst := NewFakeTarget()
	s := appendStream()

	dst.FailAfterWrite = 1
	require.ErrorIs(t, copyAll(ctx, src, dst, s, 10), ErrInjected)
	require.Empty(t, dst.Rows("sample_1m"))
	st, _ := dst.LoadState(ctx, s.Name())
	require.True(t, st.Watermark.IsZero())

	require.NoError(t, copyAll(ctx, src, dst, s, 10)) // resume
	require.Len(t, dst.Rows("sample_1m"), 25)
}

func TestFakeRangeReplaceMirrorsChangesAndDeletes(t *testing.T) {
	ctx := context.Background()
	s := &FakeStream{StreamName: StreamEnergy1m, TableName: "energy_1m", StreamMode: ModeRangeReplace,
		Cols: []string{"bucket", "tag_id", "delta"}, Every: 5 * time.Minute}
	dst := NewFakeTarget()
	w := Window{From: t0, To: t0.Add(10 * time.Minute)}

	_, err := dst.Append(ctx, &FakeStream{StreamName: "x", TableName: "energy_1m"}, Batch{Rows: mkRows(10, "old")}, Advance{})
	require.NoError(t, err)

	require.NoError(t, dst.Stage(ctx, s, "run1", Batch{Rows: []Row{{t0.Add(time.Minute), int32(1), "new"}}}))
	del, ins, err := dst.Apply(ctx, s, "run1", w, Advance{Watermark: w.To})
	require.NoError(t, err)
	require.Equal(t, 10, del)
	require.Equal(t, 1, ins)
	rows := dst.Rows("energy_1m")
	require.Len(t, rows, 1)
	require.Equal(t, "new", rows[0][2])
	require.Zero(t, dst.StagedRuns())
}

func TestFingerprintMatchesAfterCopy(t *testing.T) {
	ctx := context.Background()
	src := NewFakeSource(func() time.Time { return t0.Add(time.Hour) })
	src.Put("sample_1m", mkRows(5, "a")...)
	dst := NewFakeTarget()
	require.NoError(t, copyAll(ctx, src, dst, appendStream(), 100))

	snap, err := src.Snapshot(ctx)
	require.NoError(t, err)
	r := Range{Table: "sample_1m", From: t0, To: t0.Add(24 * time.Hour)}
	a, err := snap.Fingerprint(ctx, r)
	require.NoError(t, err)
	b, err := dst.Fingerprint(ctx, r)
	require.NoError(t, err)
	require.Equal(t, a, b)
}
