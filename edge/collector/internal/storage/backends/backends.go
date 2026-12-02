// Package backends links every storage backend this build supports. Import it
// for its side effect wherever storage.Open is used.
package backends

import (
	_ "github.com/abz1014/Qtec-EMS/edge/collector/internal/storage/pg"
)
