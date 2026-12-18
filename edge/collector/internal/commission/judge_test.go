package commission

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
)

func setF(f *fake, tpl *config.Template, key string, v float32) {
	for _, tg := range tpl.Tags {
		if tg.Key == key {
			hi, lo := f32(v)
			if f.regs == nil {
				f.regs = map[uint16]uint16{}
			}
			f.regs[uint16(tg.Addr-1)], f.regs[uint16(tg.Addr)] = hi, lo
		}
	}
}

func f64p(v float64) *float64 { return &v }

func runJudge(t *testing.T, vals map[string]float32, facts Facts) (*Report, *Verdict) {
	t.Helper()
	tpl := loadTemplate(t)
	f := &fake{}
	for k, v := range map[string]float32{"v_ln_avg": 230, "v_ll_avg": 400} {
		setF(f, tpl, k, v)
	}
	for k, v := range vals {
		setF(f, tpl, k, v)
	}
	rep, err := Commission(context.Background(), &Requester{Reader: f}, tpl, facts)
	require.NoError(t, err)
	return rep, Judge(rep)
}

func check(v *Verdict, name string) Check {
	for _, c := range v.Checks {
		if c.Name == name {
			return c
		}
	}
	return Check{}
}

var good = map[string]float32{"v_an": 230, "v_bn": 231, "v_cn": 229, "v_ab": 400, "v_bc": 401, "v_ca": 399,
	"freq": 50, "p_a": 5, "p_b": 5, "p_c": 5}

func TestJudgePassesGoodValues(t *testing.T) {
	_, v := runJudge(t, good, Facts{NominalLN: f64p(230), NominalLL: f64p(400), Feeder: FeederImporting})
	assert.Equal(t, StatusPass, v.Overall, v.Reasons)
	assert.Equal(t, StatusPass, check(v, "Voltage L-N against nominal").Result)
	assert.Equal(t, StatusPass, check(v, "Voltage balance L-L").Result)
	assert.Equal(t, StatusPass, check(v, "Frequency").Result)
	assert.Equal(t, StatusPass, check(v, "Per-phase kW sign").Result)
	assert.Equal(t, StatusNotChecked, check(v, "Per-phase power factor").Result, "template has no per-phase PF")
	assert.Equal(t, StatusPass, v.Points["v_an"].Status)
}

func TestJudgeNeedsSiteInputs(t *testing.T) {
	_, v := runJudge(t, good, Facts{})
	assert.Equal(t, StatusNotChecked, check(v, "Voltage L-N against nominal").Result)
	assert.Equal(t, StatusNotChecked, check(v, "Per-phase kW sign").Result)
	assert.Equal(t, StatusNotChecked, v.Points["p_a"].Status)
	assert.Equal(t, StatusPass, v.Overall, "balance and frequency still ran")
	assert.GreaterOrEqual(t, v.NotChecked(), 3)
}

func TestJudgeLimitEdges(t *testing.T) {
	cases := []struct {
		name string
		vals map[string]float32
		want Status
		chk  string
	}{
		{"voltage -10% passes", map[string]float32{"v_an": 207, "v_bn": 207, "v_cn": 207}, StatusPass, "Voltage L-N against nominal"},
		{"voltage -11% fails", map[string]float32{"v_an": 204.7, "v_bn": 204.7, "v_cn": 204.7}, StatusFail, "Voltage L-N against nominal"},
		{"phase 3% off fails balance", map[string]float32{"v_an": 230, "v_bn": 230, "v_cn": 237}, StatusFail, "Voltage balance L-N"},
		{"49.5 Hz passes", map[string]float32{"freq": 49.5}, StatusPass, "Frequency"},
		{"50.6 Hz fails", map[string]float32{"freq": 50.6}, StatusFail, "Frequency"},
		{"negative phase kW fails", map[string]float32{"p_a": 5, "p_b": -1, "p_c": 5}, StatusFail, "Per-phase kW sign"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rep, v := runJudge(t, c.vals, Facts{NominalLN: f64p(230), Feeder: FeederImporting})
			assert.Equal(t, c.want, check(v, c.chk).Result)
			if c.want == StatusFail {
				assert.Equal(t, StatusFail, v.Overall)
				assert.Positive(t, v.Failed)
				_ = rep
			}
		})
	}
}

func TestJudgeFlagsImpossibleValues(t *testing.T) {
	tpl := loadTemplate(t)
	f := &fake{regs: map[uint16]uint16{}}
	for _, tg := range tpl.Tags {
		if tg.Key == "e_act_del" {
			for i := 0; i < 4; i++ {
				f.regs[uint16(tg.Addr-1+i)] = 0xFFFF // int64 -1
			}
		}
	}
	rep, err := Commission(context.Background(), &Requester{Reader: f}, tpl, Facts{})
	require.NoError(t, err)
	v := Judge(rep)
	assert.Equal(t, StatusImpossible, v.Points["e_act_del"].Status)
	assert.Contains(t, v.Points["e_act_del"].Detail, "negative energy counter")
	assert.Equal(t, StatusFail, check(v, "No impossible values").Result)
	assert.Equal(t, StatusFail, v.Overall)
}

func TestIdentityIsReadAndJudgedAsRead(t *testing.T) {
	tpl := loadTemplate(t)
	tpl.Identity = []config.IdentityTag{{Key: "serial_number", Label: "Serial number", Function: 3, Addr: 130, Type: "uint32", Scale: 1}}
	f := &fake{regs: map[uint16]uint16{129: 0, 130: 4242}}
	rep, err := Commission(context.Background(), &Requester{Reader: f}, tpl, Facts{Engineer: "E. Engineer", ClientRep: "C. Client"})
	require.NoError(t, err)
	require.Len(t, rep.Identity, 1)
	assert.Equal(t, "4242", rep.Identity[0].Samples[0].Decoded.Text)
	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "| Serial number | 130 |")
	assert.Contains(t, md.String(), "| Engineer | E. Engineer |")
	assert.Contains(t, md.String(), "| Client representative | C. Client |")
}

func TestWriteJSON(t *testing.T) {
	rep, _ := runJudge(t, good, Facts{DeviceID: "mtr-1", NominalLN: f64p(230), Feeder: FeederImporting, Engineer: "E"})
	var b bytes.Buffer
	require.NoError(t, rep.WriteJSON(&b))
	var doc map[string]any
	require.NoError(t, json.Unmarshal(b.Bytes(), &doc))
	assert.EqualValues(t, JSONSchemaVersion, doc["schemaVersion"])
	assert.Equal(t, "pass", doc["overall"])
	assert.Len(t, doc["points"], len(rep.Points))
	assert.Equal(t, "E", doc["signoff"].(map[string]any)["engineer"])
	assert.Equal(t, 230.0, doc["limits"].(map[string]any)["nominalVoltageLN"])
}

func TestDumpRefusesMoreThan2000(t *testing.T) {
	_, err := Dump(context.Background(), &Requester{Reader: &fake{}}, nil, DumpRequest{FC: 3, Start: 0, Count: 2001, Addressing: config.ZeroBased})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "at most 2000")
	_, err = Dump(context.Background(), &Requester{Reader: &fake{}}, nil, DumpRequest{FC: 3, Start: 0, Count: 2000, Addressing: config.ZeroBased})
	require.NoError(t, err)
}
