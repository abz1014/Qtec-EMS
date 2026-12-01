// Package model holds the shared row, event, quality and data-type types used
// by every other collector package. It is a leaf package.
package model

import "fmt"

// Quality describes the trustworthiness of a stored or cached value.
type Quality uint8

// Quality values. QualityStale exists only in the live cache and is never persisted.
const (
	// QualityGood is a normally read, in-range value.
	QualityGood Quality = 0
	// QualityStale marks a cached value older than stale_factor times its interval (cache only).
	QualityStale Quality = 1
	// QualityCommFail marks a value that could not be read because of a communication failure.
	QualityCommFail Quality = 2
	// QualityBadValue marks a sentinel, NaN/Inf or out-of-range value.
	QualityBadValue Quality = 3
	// QualityConfigError marks a tag that cannot be read because of configuration (e.g. illegal address).
	QualityConfigError Quality = 4
)

// String returns the lower-case name of the quality.
func (q Quality) String() string {
	switch q {
	case QualityGood:
		return "good"
	case QualityStale:
		return "stale"
	case QualityCommFail:
		return "comm_fail"
	case QualityBadValue:
		return "bad_value"
	case QualityConfigError:
		return "config_error"
	default:
		return fmt.Sprintf("quality(%d)", uint8(q))
	}
}

// Persistable reports whether rows with this quality may be written to the
// database or buffer: good, comm_fail, bad_value and config_error. Stale
// (cache only) and unknown values are not persistable.
func (q Quality) Persistable() bool {
	switch q {
	case QualityGood, QualityCommFail, QualityBadValue, QualityConfigError:
		return true
	default:
		return false
	}
}
