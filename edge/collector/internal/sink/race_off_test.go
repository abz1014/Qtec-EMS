//go:build !race

package sink

import "time"

// enqueueLatency is the worst allowed Enqueue call time.
const enqueueLatency = time.Millisecond
