package commission

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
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
	assert.Equal(t, StatusIncomplete, v.Overall, "the template has no per-phase PF: not checked, so not a pass (F2)")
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
	assert.Equal(t, StatusIncomplete, v.Overall, "balance and frequency still ran, but checks were not run")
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
	assert.Equal(t, "incomplete", doc["overall"])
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

// pt builds a read point with one good sample, for tests of Judge itself
// (the PM5500 template has no per-phase PF points).
func pt(key, unit string, v float64, mod ...func(*PointResult)) PointResult {
	p := PointResult{
		Tag:     config.Tag{Key: key, Unit: unit},
		Samples: []Sample{{Outcome: Outcome{Class: ClassOK}, Decoded: &Decoded{Quality: "good", Float: &v}}},
	}
	for _, m := range mod {
		m(&p)
	}
	return p
}

func judgeOf(f Facts, pts ...PointResult) *Verdict {
	return Judge(&Report{Facts: f, Points: pts})
}

func TestPFSpreadLimit(t *testing.T) {
	pf := func(a, b, c float64) *Verdict {
		return judgeOf(Facts{}, pt("pf_a", "", a), pt("pf_b", "", b), pt("pf_c", "", c))
	}
	const name = "Per-phase power factor"
	assert.Equal(t, StatusPass, check(pf(0.95, 0.92, 0.88), name).Result, "spread 0.07")
	assert.Equal(t, StatusFail, check(pf(0.95, 0.80, 0.88), name).Result, "spread 0.15")
	assert.Equal(t, StatusFail, check(pf(0.95, 0.45, 0.90), name).Result, "spread 0.5: one phase very different")
	v := pf(0.95, 0.45, 0.90)
	assert.Equal(t, StatusFail, v.Points["pf_b"].Status)
	assert.Equal(t, StatusFail, v.Overall)
	assert.Equal(t, StatusNotChecked, check(judgeOf(Facts{}, pt("pf_a", "", 0.9)), name).Result)
}

func TestVoltageLimitBothEnds(t *testing.T) {
	three := func(v float64) *Verdict {
		return judgeOf(Facts{NominalLN: f64p(230)}, pt("v_an", "V", v), pt("v_bn", "V", v), pt("v_cn", "V", v))
	}
	const name = "Voltage L-N against nominal"
	for v, want := range map[float64]Status{206.9: StatusFail, 207: StatusPass, 253: StatusPass, 253.1: StatusFail, 260: StatusFail, 299: StatusFail} {
		assert.Equal(t, want, check(three(v), name).Result, "%v V", v)
	}
}

func TestImpossibleRules(t *testing.T) {
	status := func(p PointResult) Status { return judgeOf(Facts{}, p).Points[p.Tag.Key].Status }
	pf4q := func(p *PointResult) { p.Tag.Type = "pf4q" }
	counter := func(p *PointResult) { p.Tag.Counter = true }
	assert.Equal(t, StatusImpossible, status(pt("thd_v_an", "%", 120)), "THD of voltage above 100")
	assert.Equal(t, StatusImpossible, status(pt("thd_i_a", "%", -1)), "negative THD")
	assert.Equal(t, StatusPass, status(pt("thd_i_a", "%", 8)), "THD of current within 0..100 passes the THD check")
	assert.Equal(t, StatusImpossible, status(pt("pf_total", "", 1.5, pf4q)), "PF beyond 1")
	assert.Equal(t, StatusImpossible, status(pt("pf_total", "", -1.01, pf4q)))
	assert.Equal(t, StatusInfo, status(pt("pf_total", "", 1, pf4q)))
	assert.Equal(t, StatusImpossible, status(pt("e", "Wh", -1, counter)))
	assert.Equal(t, StatusInfo, status(pt("e", "Wh", 0, counter)))
	assert.Equal(t, StatusImpossible, status(pt("i_a", "A", -0.5)))
	assert.Equal(t, StatusImpossible, status(pt("freq", "Hz", -1)))
}

func TestZeroKWIsNotNegative(t *testing.T) {
	f := Facts{Feeder: FeederImporting}
	v := judgeOf(f, pt("p_a", "kW", 0), pt("p_b", "kW", 0), pt("p_c", "kW", 0))
	assert.NotEqual(t, StatusFail, check(v, "Per-phase kW sign").Result, "zero kW is not negative")
	v = judgeOf(f, pt("p_a", "kW", 0), pt("p_b", "kW", -0.001), pt("p_c", "kW", 1))
	assert.Equal(t, StatusFail, check(v, "Per-phase kW sign").Result)
}

func TestFrequencyBothLimits(t *testing.T) {
	freq := func(hz float64) Status { return check(judgeOf(Facts{}, pt("freq", "Hz", hz)), "Frequency").Result }
	for hz, want := range map[float64]Status{49.4: StatusFail, 49.5: StatusPass, 50: StatusPass, 50.5: StatusPass, 50.6: StatusFail} {
		assert.Equal(t, want, freq(hz), "%v Hz", hz)
	}
	v := judgeOf(Facts{}, pt("freq", "Hz", 49.4))
	assert.Equal(t, StatusFail, v.Points["freq"].Status)
	assert.Equal(t, StatusFail, v.Overall)
}

func TestVoltageLLAgainstNominal(t *testing.T) {
	ll := func(nominal *float64, v float64) *Verdict {
		return judgeOf(Facts{NominalLL: nominal}, pt("v_ab", "V", v), pt("v_bc", "V", v), pt("v_ca", "V", v))
	}
	const name = "Voltage L-L against nominal"
	assert.Equal(t, StatusNotChecked, check(ll(nil, 400), name).Result, "no nominal, no check")
	for v, want := range map[float64]Status{359: StatusFail, 360: StatusPass, 440: StatusPass, 441: StatusFail} {
		assert.Equal(t, want, check(ll(f64p(400), v), name).Result, "%v V", v)
	}
	bad := ll(f64p(400), 441)
	assert.Equal(t, StatusFail, bad.Points["v_bc"].Status)
	assert.Equal(t, StatusFail, bad.Overall)
	// the L-N nominal does not judge L-L values
	assert.Equal(t, StatusNotChecked, check(judgeOf(Facts{NominalLN: f64p(230)}, pt("v_ab", "V", 400)), name).Result)
}

func TestNegativeVoltageIsImpossible(t *testing.T) {
	v := judgeOf(Facts{}, pt("v_an", "V", -5))
	assert.Equal(t, StatusImpossible, v.Points["v_an"].Status)
	assert.Contains(t, v.Points["v_an"].Detail, "negative value for a V reading")
	assert.Equal(t, StatusFail, check(v, "No impossible values").Result)
	assert.NotEqual(t, StatusImpossible, judgeOf(Facts{}, pt("v_an", "V", 0)).Points["v_an"].Status, "zero volts is not impossible")
}

// The pf_ prefix rule works on the key alone, without the pf4q data type.
func TestPFKeyRuleWithoutPF4QType(t *testing.T) {
	status := func(key string, v float64) Status { return judgeOf(Facts{}, pt(key, "", v)).Points[key].Status }
	assert.Equal(t, StatusImpossible, status("pf_a", 1.5))
	assert.Equal(t, StatusImpossible, status("pf_b", -1.2))
	assert.Equal(t, StatusInfo, status("pf_c", 1))
	assert.Equal(t, StatusInfo, status("pf_c", -1))
	assert.Equal(t, StatusInfo, status("cos_phi", 1.5), "no pf_ key and no pf4q type: no rule applies")
}

// An identity register that cannot be read makes the overall result FAIL.
func TestIdentityReadFailureFailsTheReport(t *testing.T) {
	tpl := loadTemplate(t)
	tpl.Identity = []config.IdentityTag{{Key: "serial_number", Label: "Serial number", Function: 3, Addr: 130, Type: "uint32", Scale: 1}}
	rep, err := Commission(context.Background(), &Requester{Reader: &fake{reject: [][2]uint16{{129, 130}}}}, tpl, Facts{})
	require.NoError(t, err)
	require.True(t, rep.Points[0].okCount() == len(rep.Points[0].Samples), "the points themselves were read")
	assert.False(t, rep.AllReadsOK())
	v := Judge(rep)
	assert.Equal(t, StatusFail, v.Overall)
	assert.Contains(t, v.Reasons, "at least one block or point could not be read")
	var md bytes.Buffer
	require.NoError(t, rep.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "| Serial number | 130 | - | - |  | exception 0x02 (illegal data address) |")
	assert.Contains(t, md.String(), "Exit code of this command is 1")

	rep, err = Commission(context.Background(), &Requester{Reader: &fake{}}, tpl, Facts{})
	require.NoError(t, err)
	assert.True(t, rep.AllReadsOK())
}

// all is a set of readings under load where every check can run.
func all(mod ...func(*[]PointResult)) []PointResult {
	pts := []PointResult{
		pt("v_an", "V", 230), pt("v_bn", "V", 230), pt("v_cn", "V", 230),
		pt("v_ab", "V", 400), pt("v_bc", "V", 400), pt("v_ca", "V", 400),
		pt("freq", "Hz", 50), pt("p_a", "kW", 5), pt("p_b", "kW", 5), pt("p_c", "kW", 5),
		pt("pf_a", "", 0.95), pt("pf_b", "", 0.95), pt("pf_c", "", 0.95),
	}
	for _, m := range mod {
		m(&pts)
	}
	return pts
}

var fullFacts = Facts{NominalLN: f64p(230), NominalLL: f64p(400), Feeder: FeederImporting}

func TestOverallPassWhenEverythingRuns(t *testing.T) {
	v := Judge(&Report{Facts: fullFacts, Points: all()})
	assert.Equal(t, StatusPass, v.Overall, v.Reasons)
	assert.Zero(t, v.NotChecked())
}

// F2: NOT CHECKED with nothing failed is INCOMPLETE, not PASS.
func TestOverallIncompleteWhenACheckIsNotChecked(t *testing.T) {
	v := Judge(&Report{Facts: Facts{NominalLN: f64p(230), Feeder: FeederImporting}, Points: all()})
	assert.Equal(t, StatusNotChecked, check(v, "Voltage L-L against nominal").Result)
	assert.Equal(t, StatusIncomplete, v.Overall)
	assert.Equal(t, "INCOMPLETE", strings.ToUpper(string(v.Overall)))
}

// F2: FAIL wins over INCOMPLETE.
func TestFailWinsOverIncomplete(t *testing.T) {
	pts := all(func(p *[]PointResult) { (*p)[6] = pt("freq", "Hz", 60) })
	v := Judge(&Report{Facts: Facts{NominalLN: f64p(230), Feeder: FeederImporting}, Points: pts})
	assert.Positive(t, v.NotChecked(), "something is still not checked")
	assert.Equal(t, StatusFail, v.Overall)
}

// F3: THD of current above 100 percent is a warning only.
func TestTHDCurrentAbove100IsAWarning(t *testing.T) {
	pts := all(func(p *[]PointResult) { *p = append(*p, pt("thd_i_a", "%", 120)) })
	v := Judge(&Report{Facts: fullFacts, Points: pts})
	assert.Equal(t, StatusWarn, v.Points["thd_i_a"].Status)
	assert.Equal(t, StatusWarn, check(v, "Current THD").Result)
	assert.Equal(t, StatusPass, check(v, "No impossible values").Result, "not an impossible value")
	assert.Equal(t, StatusPass, v.Overall, "a warning does not change the result")
	assert.Zero(t, v.Failed)
	assert.Contains(t, check(v, "Current THD").Detail, "CT primary not known", "no CT primary: the check is kept and the reason is given")
}

func ctReport(thd, current float64, ct *float64) *Report {
	r := &Report{Facts: fullFacts, Points: all(func(p *[]PointResult) {
		*p = append(*p, pt("thd_i_a", "%", thd), pt("i_a", "A", current))
	})}
	if ct != nil {
		r.Identity = []PointResult{pt(CTPrimaryKey, "A", *ct)}
	}
	return r
}

// F3: below 10 percent of the CT primary the THD-I check is skipped.
func TestTHDCurrentSkippedAtLightLoad(t *testing.T) {
	v := Judge(ctReport(120, 25, f64p(500))) // 5% of 500 A
	assert.Equal(t, StatusNotChecked, v.Points["thd_i_a"].Status)
	assert.Contains(t, v.Points["thd_i_a"].Detail, "not checked: light load")
	c := check(v, "Current THD")
	assert.Equal(t, StatusNotChecked, c.Result)
	assert.Contains(t, c.Detail, "not checked: light load")
	assert.Equal(t, StatusIncomplete, v.Overall)

	for current, want := range map[float64]Status{49.9: StatusNotChecked, 50: StatusWarn, 250: StatusWarn} {
		assert.Equal(t, want, Judge(ctReport(120, current, f64p(500))).Points["thd_i_a"].Status, "%v A of 500 A", current)
	}
	// An unknown CT primary never skips.
	assert.Equal(t, StatusWarn, Judge(ctReport(120, 25, nil)).Points["thd_i_a"].Status)
}

// F6: at zero kW the CT polarity and PF checks prove nothing.
func TestZeroKWIsNotVerifiedAndIncomplete(t *testing.T) {
	pts := all(func(p *[]PointResult) {
		(*p)[7], (*p)[8], (*p)[9] = pt("p_a", "kW", 0), pt("p_b", "kW", 0), pt("p_c", "kW", 0)
	})
	v := Judge(&Report{Facts: fullFacts, Points: pts})
	for _, name := range []string{"Per-phase kW sign", "Per-phase power factor"} {
		c := check(v, name)
		assert.Equal(t, StatusNotVerified, c.Result, name)
		assert.Contains(t, c.Detail, "not verified (no load)", name)
	}
	assert.Equal(t, StatusNotVerified, v.Points["p_a"].Status)
	assert.Equal(t, StatusNotVerified, v.Points["pf_b"].Status)
	assert.Equal(t, StatusIncomplete, v.Overall)
	assert.Equal(t, "NOT VERIFIED", resultText(StatusNotVerified))

	// Only the total is read: zero total is no load as well.
	v = Judge(&Report{Facts: fullFacts, Points: append(all(func(p *[]PointResult) { *p = (*p)[:7] }), pt("p_total", "kW", 0))})
	assert.Equal(t, StatusNotChecked, check(v, "Per-phase kW sign").Result, "no per-phase kW: cannot run")

	// A negative phase is a fail even if the others are zero.
	pts = all(func(p *[]PointResult) { (*p)[8] = pt("p_b", "kW", -1); (*p)[7] = pt("p_a", "kW", 0) })
	assert.Equal(t, StatusFail, Judge(&Report{Facts: fullFacts, Points: pts}).Overall)
}
