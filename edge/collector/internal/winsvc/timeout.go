package winsvc

import (
	"fmt"
	"math"
	"time"
)

// preshutdownMillis checks a pre-shutdown time limit and converts it to the
// unit Windows takes.
func preshutdownMillis(d time.Duration) (uint32, error) {
	if d < time.Second || d.Milliseconds() > math.MaxUint32 {
		return 0, fmt.Errorf("winsvc: pre-shutdown time limit %s is out of range (at least 1s)", d)
	}
	return uint32(d.Milliseconds()), nil
}
