package pg

import "time"

// SetLastGoodPause shortens the pause of the last-good update for a test and returns the undo.
func SetLastGoodPause(d time.Duration) (undo func()) {
	old := lastGoodPause
	lastGoodPause = d
	return func() { lastGoodPause = old }
}

// LastGoodPause is the pause in force.
func LastGoodPause() time.Duration { return lastGoodPause }
