//go:build race

package sink

import "time"

// enqueueLatency is the worst allowed Enqueue call time; the race detector slows everything down.
const enqueueLatency = 10 * time.Millisecond
