package app

import (
	"context"
	"time"
)

// heartbeatEvery is how often the collector writes its sign of life to the database (plan item F-17). The API calls
// the collector connected while the last beat is recent, so it can tell "no collector" from "collector running, no
// meter replies".
const heartbeatEvery = 15 * time.Second

// heartbeatTimeout bounds one write so a slow database cannot pile writes up.
const heartbeatTimeout = 5 * time.Second

// beater is implemented by backends that keep a collector heartbeat (PostgreSQL). Others simply have none.
type beater interface {
	Beat(ctx context.Context, version string, started bool) error
}

// runHeartbeat writes a "started" beat at once, then one beat every interval until ctx is done. A failed write is
// logged (once per run of failures) and never affects polling or buffering.
func (a *App) runHeartbeat(ctx context.Context, b beater, every time.Duration) {
	failing := false
	// The first beat of this run carries "started"; if it cannot be stored it is repeated until it is, so a database
	// that was down at start still gets this run's start time.
	pendingStart := true
	beat := func() {
		started := pendingStart
		bctx, cancel := context.WithTimeout(ctx, heartbeatTimeout)
		defer cancel()
		err := b.Beat(bctx, a.opts.Version, started)
		if err == nil {
			pendingStart = false
		}
		switch {
		case err != nil && ctx.Err() == nil && !failing:
			failing = true
			a.log.Warn("collector heartbeat not stored", "err", err)
		case err == nil && failing:
			failing = false
			a.log.Info("collector heartbeat stored again")
		}
	}
	beat()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			beat()
		}
	}
}
