// Package registry resolves configured devices and their templates into
// per-connection poll plans: blocks with wire addresses and tag offsets.
// The result is immutable after Build and safe for concurrent reads.
package registry

import (
	"fmt"
	"math"
	"math/big"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/decode"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// DerivedType is the Meta["type"] value of tags derived from another tag
// (for example pf_total_lead from pf_total).
const DerivedType = "derived"

// TagRef locates one tag inside a block.
type TagRef struct {
	Key     string
	Offset  uint16 // registers from the block start
	Words   uint16
	Spec    decode.TagSpec
	Unit    string
	Counter bool
	Verify  bool
	LeadTag string // key of the derived lead tag, if any
}

// Block is one contiguous read.
type Block struct {
	Name      string
	FC        uint8 // 3 or 4
	Rate      config.Rate
	Start1    uint16 // start as written in the template
	WireStart uint16 // address sent on the wire
	Count     uint16
	Tags      []TagRef
}

// Device is one meter with its resolved blocks.
type Device struct {
	ID        string
	Name      string
	UnitID    uint8
	Template  *config.Template
	WordOrder model.WordOrder
	Blocks    []*Block
	Enabled   bool
}

// Connection is one transport with the enabled devices polled over it.
type Connection struct {
	Config  config.Connection
	Devices []*Device
}

// TagInfo describes a tag for DB sync.
type TagInfo struct {
	Key       string
	Unit      string
	IsCounter bool
	Derived   bool
	Meta      map[string]any // register, type, block, verify (derived: derived_from)
}

// Registry is the resolved plan for a whole site.
type Registry struct {
	// Connections lists connections that have at least one enabled device,
	// in config order, each with its enabled devices only.
	Connections []Connection

	all   []*Device
	byID  map[string]*Device
	conns map[string]int
}

// Build resolves cfg into a Registry.
func Build(cfg *config.Config) (*Registry, error) {
	if cfg == nil {
		return nil, fmt.Errorf("registry: nil config")
	}
	r := &Registry{byID: map[string]*Device{}, conns: map[string]int{}}
	byConn := map[string][]*Device{}

	for _, dc := range cfg.Devices {
		if _, dup := r.byID[dc.ID]; dup {
			return nil, fmt.Errorf("registry: duplicate device id %q", dc.ID)
		}
		if cfg.Connection(dc.Connection) == nil {
			return nil, fmt.Errorf("registry: device %q: unknown connection %q", dc.ID, dc.Connection)
		}
		if dc.UnitID < 0 || dc.UnitID > math.MaxUint8 {
			return nil, fmt.Errorf("registry: device %q: unit_id %d does not fit uint8", dc.ID, dc.UnitID)
		}
		tpl := cfg.Template(dc.Template)
		if tpl == nil {
			return nil, fmt.Errorf("registry: device %q: unknown template %q", dc.ID, dc.Template)
		}
		blocks, err := buildBlocks(tpl)
		if err != nil {
			return nil, fmt.Errorf("registry: device %q: %w", dc.ID, err)
		}
		d := &Device{
			ID: dc.ID, Name: dc.Name, UnitID: uint8(dc.UnitID), Template: tpl,
			WordOrder: tpl.WordOrder, Blocks: blocks, Enabled: dc.Enabled,
		}
		r.all = append(r.all, d)
		r.byID[d.ID] = d
		if d.Enabled {
			byConn[dc.Connection] = append(byConn[dc.Connection], d)
		}
	}
	for _, cc := range cfg.Connections {
		if devs := byConn[cc.ID]; len(devs) > 0 {
			r.conns[cc.ID] = len(r.Connections)
			r.Connections = append(r.Connections, Connection{Config: cc, Devices: devs})
		}
	}
	return r, nil
}

func buildBlocks(tpl *config.Template) ([]*Block, error) {
	oneBased := tpl.Addressing == config.OneBased
	idx := map[string]*Block{}
	var blocks []*Block
	for _, b := range tpl.Blocks {
		if b.Start < 0 || b.Start > math.MaxUint16 {
			return nil, fmt.Errorf("block %q: start %d out of range", b.Name, b.Start)
		}
		if oneBased && b.Start < 1 {
			return nil, fmt.Errorf("block %q: one_based start %d would underflow wire address", b.Name, b.Start)
		}
		if b.Function != 3 && b.Function != 4 {
			return nil, fmt.Errorf("block %q: unsupported function %d", b.Name, b.Function)
		}
		if b.Count < 1 || b.Count > config.MaxBlockRegisters {
			return nil, fmt.Errorf("block %q: count %d out of range", b.Name, b.Count)
		}
		wire := b.Start
		if oneBased {
			wire--
		}
		if wire+b.Count > math.MaxUint16+1 {
			return nil, fmt.Errorf("block %q: range exceeds address space", b.Name)
		}
		blk := &Block{
			Name: b.Name, FC: uint8(b.Function), Rate: b.Rate,
			Start1: uint16(b.Start), WireStart: uint16(wire), Count: uint16(b.Count),
		}
		idx[b.Name] = blk
		blocks = append(blocks, blk)
	}
	for _, t := range tpl.Tags {
		blk := idx[t.Block]
		if blk == nil {
			return nil, fmt.Errorf("tag %q: unknown block %q", t.Key, t.Block)
		}
		words := t.Words()
		off := t.Addr - int(blk.Start1)
		if off < 0 || off+words > int(blk.Count) {
			return nil, fmt.Errorf("tag %q: addr %d (+%d words) outside block %q", t.Key, t.Addr, words, t.Block)
		}
		blk.Tags = append(blk.Tags, TagRef{
			Key: t.Key, Offset: uint16(off), Words: uint16(words),
			Spec: decode.TagSpec{Type: t.Type, Scale: t.Scale, Min: t.Min, Max: t.Max},
			Unit: t.Unit, Counter: t.Counter, Verify: t.Verify, LeadTag: t.LeadTag,
		})
	}
	return blocks, nil
}

// AllDevices returns every configured device, enabled or not, in config order.
func (r *Registry) AllDevices() []*Device { return r.all }

// Device returns the device with the given ID, or nil.
func (r *Registry) Device(id string) *Device { return r.byID[id] }

// AllTags returns every tag of the device for DB sync, including derived lead
// tags, in template order (a derived tag directly follows its source). It
// returns nil for an unknown device.
func (r *Registry) AllTags(deviceID string) []TagInfo {
	d := r.byID[deviceID]
	if d == nil {
		return nil
	}
	var out []TagInfo
	for _, t := range d.Template.Tags {
		meta := map[string]any{
			"register": t.Addr, "type": string(t.Type),
			"block": t.Block, "verify": t.Verify,
		}
		if t.RolloverBits != nil && t.Counter {
			// 2^bits as decimal digits; the DB energy function parses digits only.
			meta["rollover_modulus"] = new(big.Int).Lsh(big.NewInt(1), uint(*t.RolloverBits)).String()
		}
		out = append(out, TagInfo{
			Key: t.Key, Unit: t.Unit, IsCounter: t.Counter, Meta: meta,
		})
		if t.LeadTag != "" {
			out = append(out, TagInfo{
				Key: t.LeadTag, Unit: "", IsCounter: false, Derived: true,
				Meta: map[string]any{
					"register": t.Addr, "type": DerivedType, "block": t.Block,
					"verify": t.Verify, "derived_from": t.Key,
				},
			})
		}
	}
	return out
}

func (d *Device) blockByName(name string) *Block {
	for _, b := range d.Blocks {
		if b.Name == name {
			return b
		}
	}
	return nil
}
