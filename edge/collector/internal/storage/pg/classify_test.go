package pg

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/storage"
)

func TestClassify(t *testing.T) {
	pe := func(code string) error { return fmt.Errorf("wrap: %w", &pgconn.PgError{Code: code}) }
	cases := []struct {
		err      error
		wantTran bool
		wantCode string
	}{
		{errors.New("fake: database down"), true, ""},
		{context.DeadlineExceeded, true, ""},
		{fmt.Errorf("x: %w", context.Canceled), true, ""},
		{pe("08006"), true, "08006"}, {pe("53300"), true, "53300"}, {pe("57P01"), true, "57P01"},
		{pe("58030"), true, "58030"}, {pe("40001"), true, "40001"},
		{pe("22003"), false, "22003"}, {pe("23505"), false, "23505"}, {pe("42P01"), false, "42P01"}, {pe("22P02"), false, "22P02"},
		{fmt.Errorf("%w: sample 0 (d/t) has non-persistable quality stale", storage.ErrInvalidBatch), false, ""},
		{fmt.Errorf("store: write events: event x detail: %w: json: unsupported type", storage.ErrInvalidEventDetail), false, ""},
		{errors.New("store: sample 0 (d/t) has non-persistable quality stale"), true, ""},
		{errors.New("store: write: event x detail: json: unsupported type"), true, ""},
	}
	var s *Store
	for _, c := range cases {
		tr, code := s.Classify(c.err)
		if tr != c.wantTran || code != c.wantCode {
			t.Errorf("Classify(%v) = %v,%q want %v,%q", c.err, tr, code, c.wantTran, c.wantCode)
		}
	}
}
