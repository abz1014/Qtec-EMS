// Package live holds the in-memory latest-value cache served at /live.
package live

import (
	"maps"
	"sort"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/quality"
)

// DefaultStaleFactor is the default multiple of Interval after which a good
// entry is reported stale.
const DefaultStaleFactor = 3

// Entry is the latest value of one tag. Time is the time of the last read
// attempt that produced the entry's value. Interval is the tag's block poll
// interval (zero disables staleness).
type Entry struct {
	Value    *float64
	Int      *int64
	Lead     *bool
	Quality  model.Quality
	Time     time.Time
	Interval time.Duration
	Unit     string // stored unit of a counter, empty otherwise: it travels with the live value
}

func (e Entry) clone() Entry {
	if e.Value != nil {
		v := *e.Value
		e.Value = &v
	}
	if e.Int != nil {
		v := *e.Int
		e.Int = &v
	}
	if e.Lead != nil {
		v := *e.Lead
		e.Lead = &v
	}
	return e
}

type device struct {
	online  bool
	entries map[string]Entry
}

// Cache is a goroutine-safe latest-value store. Stale is computed on read and
// never stored.
type Cache struct {
	mu          sync.RWMutex
	staleFactor int
	devs        map[string]*device
	observer    func(dev, key string, e Entry)
	withheld    map[quality.Key]bool
}

// SetWithheld replaces the set of tags whose value must not be published: a
// counter whose saved unit differs from the unit it is read in. Their entries
// read as config_error with no value. The real entry is kept underneath, so a
// released tag shows its latest value at once.
func (c *Cache) SetWithheld(keys map[quality.Key]bool) {
	c.mu.Lock()
	c.withheld = maps.Clone(keys)
	c.mu.Unlock()
}

// mask hides the value of a withheld tag. The caller holds c.mu.
func (c *Cache) mask(dev, key string, e Entry) Entry {
	if c.withheld[quality.Key{Device: dev, Tag: key}] &&
		(e.Quality == model.QualityGood || e.Quality == model.QualityStale) {
		e.Value, e.Int, e.Lead = nil, nil, nil
		e.Quality = model.QualityConfigError
	}
	return e
}

// SetObserver installs fn, called after every Set and, for every entry
// affected by SetDeviceComm, with the new (comm_fail) entry. For SetDeviceComm
// the entry's Time is the "at" argument (the observation time), not the
// stored time of the last good read. fn is called on the caller's goroutine
// after the cache lock is released, so it may read the cache, but it must be
// cheap and must never block: it sits on the poll hot path. The entry passed
// is a private deep copy. nil switches the observer off.
func (c *Cache) SetObserver(fn func(dev, key string, e Entry)) {
	c.mu.Lock()
	c.observer = fn
	c.mu.Unlock()
}

// New returns a Cache. staleFactor <= 0 selects DefaultStaleFactor.
func New(staleFactor int) *Cache {
	if staleFactor <= 0 {
		staleFactor = DefaultStaleFactor
	}
	return &Cache{staleFactor: staleFactor, devs: map[string]*device{}}
}

func (c *Cache) dev(name string) *device {
	d := c.devs[name]
	if d == nil {
		d = &device{entries: map[string]Entry{}}
		c.devs[name] = d
	}
	return d
}

// Set stores an entry (deep-copied). A good entry marks the device online.
func (c *Cache) Set(dev, key string, e Entry) {
	e = e.clone()
	c.mu.Lock()
	d := c.dev(dev)
	d.entries[key] = e
	if e.Quality == model.QualityGood {
		d.online = true
	}
	obs := c.observer
	seen := c.mask(dev, key, e.clone())
	c.mu.Unlock()
	if obs != nil {
		obs(dev, key, seen)
	}
}

// SetDeviceComm marks every existing entry of dev with quality q and clears
// its values; each entry keeps its Time (time of the last good read). The
// "at" argument is not stored on entries (it is only passed to the observer
// as the entry Time, see SetObserver). If q
// is comm_fail the device is marked offline.
func (c *Cache) SetDeviceComm(dev string, q model.Quality, at time.Time) {
	c.mu.Lock()
	d := c.dev(dev)
	obs := c.observer
	var affected map[string]Entry
	if obs != nil {
		affected = make(map[string]Entry, len(d.entries))
	}
	for k, e := range d.entries {
		e.Value, e.Int, e.Lead = nil, nil, nil
		e.Quality = q
		d.entries[k] = e
		if obs != nil {
			if !at.IsZero() {
				e.Time = at
			}
			affected[k] = e
		}
	}
	if q == model.QualityCommFail {
		d.online = false
	}
	c.mu.Unlock()
	for k, e := range affected {
		obs(dev, k, e)
	}
}

// DeviceOnline reports whether dev is online: true after a good Set, false
// after SetDeviceComm(comm_fail) and for unknown devices.
func (c *Cache) DeviceOnline(dev string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	d := c.devs[dev]
	return d != nil && d.online
}

func (c *Cache) applyStale(e Entry, now time.Time) Entry {
	if e.Quality == model.QualityGood && e.Interval > 0 &&
		now.Sub(e.Time) > time.Duration(c.staleFactor)*e.Interval {
		e.Quality = model.QualityStale
	}
	return e
}

// Get returns a copy of the entry with stale applied.
func (c *Cache) Get(dev, key string, now time.Time) (Entry, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	d := c.devs[dev]
	if d == nil {
		return Entry{}, false
	}
	e, ok := d.entries[key]
	if !ok {
		return Entry{}, false
	}
	return c.mask(dev, key, c.applyStale(e.clone(), now)), true
}

// Snapshot returns a deep copy of all entries with stale applied.
func (c *Cache) Snapshot(now time.Time) map[string]map[string]Entry {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make(map[string]map[string]Entry, len(c.devs))
	for name, d := range c.devs {
		m := make(map[string]Entry, len(d.entries))
		for k, e := range d.entries {
			m[k] = c.mask(name, k, c.applyStale(e.clone(), now))
		}
		out[name] = m
	}
	return out
}

// Devices returns the sorted device names known to the cache.
func (c *Cache) Devices() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]string, 0, len(c.devs))
	for n := range c.devs {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}
