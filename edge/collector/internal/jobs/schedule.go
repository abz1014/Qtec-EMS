// Package jobs is the DB-neutral job scheduler of emsdb (retention, index maintenance, size check,
// later the energy and rollup jobs). A Schedule says when a job is due, a Locker keeps two runners
// from running the same job at once, and a Recorder logs every run. The SQL Server
// implementations live in package mssqljobs.
package jobs

import (
	"fmt"
	"strings"
	"time"
	_ "time/tzdata" // Asia/Karachi must resolve on Windows hosts without a zoneinfo database
)

// KarachiZone is the time zone of the plant; daily and weekly schedules use it.
const KarachiZone = "Asia/Karachi"

// Karachi returns the Asia/Karachi location (UTC+5, no daylight saving).
func Karachi() *time.Location {
	if loc, err := time.LoadLocation(KarachiZone); err == nil {
		return loc
	}
	return time.FixedZone("PKT", 5*3600)
}

// Schedule computes the next due time.
type Schedule interface {
	// Next returns the first due time strictly after the given instant.
	Next(after time.Time) time.Time
	String() string
}

type daily struct {
	h, m int
	loc  *time.Location
}

type weekly struct {
	day  time.Weekday
	h, m int
	loc  *time.Location
}

type every time.Duration

// ParseHHMM parses "HH:MM" (24 h).
func ParseHHMM(s string) (h, m int, err error) {
	if _, err = fmt.Sscanf(s, "%d:%d", &h, &m); err != nil || len(s) != 5 || s[2] != ':' || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, 0, fmt.Errorf("jobs: %q is not HH:MM", s)
	}
	return h, m, nil
}

// ParseWeekday parses an English weekday name (any case).
func ParseWeekday(s string) (time.Weekday, error) {
	for d := time.Sunday; d <= time.Saturday; d++ {
		if strings.EqualFold(s, d.String()) {
			return d, nil
		}
	}
	return 0, fmt.Errorf("jobs: %q is not a weekday name", s)
}

// Daily is due every day at HH:MM in loc.
func Daily(hhmm string, loc *time.Location) (Schedule, error) {
	h, m, err := ParseHHMM(hhmm)
	if err != nil {
		return nil, err
	}
	return daily{h, m, loc}, nil
}

// Weekly is due once a week on the given weekday at HH:MM in loc.
func Weekly(weekday, hhmm string, loc *time.Location) (Schedule, error) {
	d, err := ParseWeekday(weekday)
	if err != nil {
		return nil, err
	}
	h, m, err := ParseHHMM(hhmm)
	if err != nil {
		return nil, err
	}
	return weekly{d, h, m, loc}, nil
}

// Every is due d after the previous check (d must be positive).
func Every(d time.Duration) (Schedule, error) {
	if d <= 0 {
		return nil, fmt.Errorf("jobs: interval must be positive (got %s)", d)
	}
	return every(d), nil
}

func (s daily) Next(after time.Time) time.Time {
	a := after.In(s.loc)
	t := time.Date(a.Year(), a.Month(), a.Day(), s.h, s.m, 0, 0, s.loc)
	for !t.After(a) {
		t = time.Date(t.Year(), t.Month(), t.Day()+1, s.h, s.m, 0, 0, s.loc)
	}
	return t
}

func (s weekly) Next(after time.Time) time.Time {
	a := after.In(s.loc)
	t := time.Date(a.Year(), a.Month(), a.Day(), s.h, s.m, 0, 0, s.loc)
	for t.Weekday() != s.day || !t.After(a) {
		t = time.Date(t.Year(), t.Month(), t.Day()+1, s.h, s.m, 0, 0, s.loc)
	}
	return t
}

func (s every) Next(after time.Time) time.Time { return after.Add(time.Duration(s)) }

func (s daily) String() string { return fmt.Sprintf("daily at %02d:%02d %s", s.h, s.m, s.loc) }
func (s weekly) String() string {
	return fmt.Sprintf("weekly on %s at %02d:%02d %s", s.day, s.h, s.m, s.loc)
}
func (s every) String() string { return "every " + time.Duration(s).String() }
