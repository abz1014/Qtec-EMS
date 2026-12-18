package config

import (
	"fmt"
	"math"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// IdentityTag is one meter setup value read once by the commissioning report.
// It stands alone (no block): the report reads exactly Type.Words() registers
// at Addr with Function (3 or 4; 3 when unset).
type IdentityTag struct {
	Key      string         `yaml:"key"`
	Label    string         `yaml:"label"`
	Function int            `yaml:"function"`
	Addr     int            `yaml:"addr"`
	Type     model.DataType `yaml:"type"`
	Unit     string         `yaml:"unit"`
	Scale    float64        `yaml:"scale"`
	Note     string         `yaml:"note"`
}

// AsTag returns the identity value as a plain tag, so the report decodes it
// with the same decoder as every other point.
func (t IdentityTag) AsTag() Tag {
	return Tag{Key: t.Key, Addr: t.Addr, Type: t.Type, Unit: t.Unit, Scale: t.Scale, Note: t.Note}
}

// defaultIdentity fills the defaults of the identity values (scale 1, function 3).
func (t *Template) defaultIdentity() {
	for i := range t.Identity {
		if t.Identity[i].Scale == 0 {
			t.Identity[i].Scale = 1
		}
		if t.Identity[i].Function == 0 {
			t.Identity[i].Function = 3
		}
	}
}

// validateIdentity checks the identity values; seen holds the tag keys.
func (t *Template) validateIdentity(ve *ValidationError, seen map[string]bool, minAddr int) {
	idSeen := map[string]bool{}
	for i, it := range t.Identity {
		f := func(s string) string { return fmt.Sprintf("identity[%d].%s", i, s) }
		if !keyRE.MatchString(it.Key) {
			ve.add(f("key"), "required, lowercase letters/digits/_ (got %q)", it.Key)
		} else if idSeen[it.Key] || seen[it.Key] {
			ve.add(f("key"), "identity key %q is already used", it.Key)
		}
		idSeen[it.Key] = true
		if it.Label == "" {
			ve.add(f("label"), "identity %q: label is required", it.Key)
		}
		if it.Function != 0 && it.Function != 3 && it.Function != 4 {
			ve.add(f("function"), "identity %q: only read functions 3 and 4 are allowed (got %d)", it.Key, it.Function)
		}
		w := it.Type.Words()
		switch {
		case w == 0 || it.Type == model.PF4Q:
			ve.add(f("type"), "identity %q: unsupported data type %q", it.Key, it.Type)
		case it.Addr < minAddr || it.Addr+w-1 > 65535:
			ve.add(f("addr"), "identity %q: registers %d..%d outside %d..65535", it.Key, it.Addr, it.Addr+w-1, minAddr)
		}
		if math.IsNaN(it.Scale) || math.IsInf(it.Scale, 0) || it.Scale < 0 {
			ve.add(f("scale"), "identity %q: must be a finite positive number (got %v)", it.Key, it.Scale)
		}
	}
}
