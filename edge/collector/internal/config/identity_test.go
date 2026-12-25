package config

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const identityTpl = baseTpl + `
identity:
  - {key: serial_number, label: Serial number, addr: 130, type: uint32}
`

func TestIdentityValid(t *testing.T) {
	tpl, err := ParseTemplate([]byte(identityTpl), "t1.yaml")
	require.NoError(t, err)
	require.Len(t, tpl.Identity, 1)
	assert.Equal(t, 3, tpl.Identity[0].Function, "function defaults to 3")
	assert.Equal(t, 1.0, tpl.Identity[0].Scale, "scale defaults to 1")
	tag := tpl.Identity[0].AsTag()
	assert.Equal(t, "serial_number", tag.Key)
	assert.Equal(t, 130, tag.Addr)
}

func TestIdentityValidation(t *testing.T) {
	const line = "{key: serial_number, label: Serial number, addr: 130, type: uint32}"
	tests := []struct {
		name, to, want string
	}{
		{"bad key", "{key: Serial-1, label: S, addr: 130, type: uint32}", "identity[0].key"},
		{"key used by a tag", "{key: a, label: S, addr: 130, type: uint32}", "already used"},
		{"duplicate identity key", line + "\n  - " + line, "already used"},
		{"no label", "{key: serial_number, addr: 130, type: uint32}", "label is required"},
		{"write function", "{key: serial_number, label: S, function: 6, addr: 130, type: uint32}", "only read functions 3 and 4"},
		{"unknown type", "{key: serial_number, label: S, addr: 130, type: int128}", "unsupported data type"},
		{"pf4q type", "{key: serial_number, label: S, addr: 130, type: pf4q}", "unsupported data type"},
		{"address below the first register", "{key: serial_number, label: S, addr: 0, type: uint32}", "outside"},
		{"address past 65535", "{key: serial_number, label: S, addr: 65535, type: uint32}", "outside"},
		{"negative scale", "{key: serial_number, label: S, addr: 130, type: uint32, scale: -1}", "scale"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			y := strings.Replace(identityTpl, line, tc.to, 1)
			_, err := ParseTemplate([]byte(y), "/tpl/t1.yaml")
			require.Error(t, err)
			assert.Contains(t, err.Error(), tc.want)
		})
	}
	_, err := ParseTemplate([]byte(strings.Replace(identityTpl, "addr: 130, type: uint32", "addr: 130, function: 4, type: uint32", 1)), "t1.yaml")
	assert.NoError(t, err, "function 4 is allowed")
}
