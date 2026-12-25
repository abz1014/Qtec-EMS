package commission

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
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
		pt("i_a", "A", 100), pt("i_b", "A", 100), pt("i_c", "A", 100),
		pt("e_act_del", "Wh", 1000), pt("p_total", "kW", 15),
	}
	// The counter is read twice and moves: a pass needs two readings.
	kwh := &pts[len(pts)-2]
	kwh.Samples = append(kwh.Samples, pt("e_act_del", "Wh", 1001).Samples[0])
	for _, m := range mod {
		m(&pts)
	}
	return pts
}

var fullFacts = Facts{NominalLN: f64p(230), NominalLL: f64p(400), Feeder: FeederImporting}

func TestOverallPassWhenEverythingRuns(t *testing.T) {
	v := Judge(full(fullFacts, all()))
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
	r := full(fullFacts, pts)
	v := Judge(r)
	assert.Equal(t, StatusWarn, v.Points["thd_i_a"].Status)
	assert.Equal(t, StatusWarn, check(v, "Current THD").Result)
	assert.Equal(t, StatusPass, check(v, "No impossible values").Result, "not an impossible value")
	assert.Equal(t, StatusPass, v.Overall, "a warning does not change the result")
	assert.Zero(t, v.Failed)
	r.Identity = idents(500, CTPrimaryKey)
	assert.Contains(t, check(Judge(r), "Current THD").Detail, "CT primary not known", "no CT primary: the check is kept and the reason is given")
}

func ctReport(thd, current float64, ct *float64) *Report {
	r := full(fullFacts, all(func(p *[]PointResult) {
		(*p)[13] = pt("i_a", "A", current)
		*p = append(*p, pt("thd_i_a", "%", thd))
	}))
	if ct != nil {
		r.Identity = idents(*ct)
	} else {
		r.Identity = idents(500, CTPrimaryKey)
	}
	return r
}

// F3: below 10 percent of the CT primary the THD-I check is skipped.
func TestTHDCurrentSkippedAtLightLoad(t *testing.T) {
	v := Judge(ctReport(120, 25, f64p(500))) // 5% of 500 A
	assert.Equal(t, StatusNotApplicable, v.Points["thd_i_a"].Status)
	assert.Contains(t, v.Points["thd_i_a"].Detail, "not applicable (light load)")
	c := check(v, "Current THD")
	assert.Equal(t, StatusNotApplicable, c.Result)
	assert.Contains(t, c.Detail, "not applicable (light load)")

	for current, want := range map[float64]Status{49.9: StatusNotApplicable, 50: StatusWarn, 250: StatusWarn} {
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
	r := full(fullFacts, pts)
	r.Identity = idents(500, CTPrimaryKey)
	v := Judge(r)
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
	v = Judge(full(fullFacts, append(all(func(p *[]PointResult) { *p = (*p)[:7] }), pt("p_total", "kW", 0))))
	assert.Equal(t, StatusNotChecked, check(v, "Per-phase kW sign").Result, "no per-phase kW: cannot run")

	// A negative phase is a fail even if the others are zero.
	pts = all(func(p *[]PointResult) { (*p)[8] = pt("p_b", "kW", -1); (*p)[7] = pt("p_a", "kW", 0) })
	assert.Equal(t, StatusFail, Judge(full(fullFacts, pts)).Overall)
}

// idents are the identity values of a meter whose registers are configured;
// drop leaves some of them out.
func idents(ct float64, drop ...string) []PointResult {
	var out []PointResult
next:
	for _, k := range []string{"serial_number", CTPrimaryKey, "ct_secondary", "vt_primary", "vt_secondary", "wiring_mode"} {
		for _, d := range drop {
			if k == d {
				continue next
			}
		}
		v := 1.0
		if k == CTPrimaryKey {
			v = ct
		}
		out = append(out, pt(k, "", v))
	}
	return out
}

func full(f Facts, pts []PointResult) *Report {
	return &Report{Facts: f, Points: pts, Identity: idents(500)}
}

// loaded is a report with all three phase currents, on a 500 A CT (5% = 25 A).
func loaded(ia, ib, ic float64, mod ...func(*[]PointResult)) *Report {
	return full(fullFacts, all(append([]func(*[]PointResult){func(p *[]PointResult) {
		(*p)[13], (*p)[14], (*p)[15] = pt("i_a", "A", ia), pt("i_b", "A", ib), pt("i_c", "A", ic)
	}}, mod...)...))
}

// Answer 13: below 5% of the CT primary a phase proves nothing; exactly 5% does.
func TestLowLoadPhaseIsNotVerified(t *testing.T) {
	v := Judge(loaded(25, 25, 25))
	assert.Equal(t, StatusPass, v.Overall, "exactly 5%% is enough load: %v", v.Checks)

	v = Judge(loaded(24.9, 100, 100))
	for _, name := range []string{"Per-phase kW sign", "Per-phase power factor"} {
		c := check(v, name)
		assert.Equal(t, StatusNotVerified, c.Result, name)
		assert.Contains(t, c.Detail, "not verified (low load)", name)
	}
	assert.Equal(t, StatusNotVerified, v.Points["p_a"].Status)
	assert.Equal(t, StatusNotVerified, v.Points["pf_a"].Status)
	assert.Equal(t, StatusPass, v.Points["p_b"].Status)
	assert.Equal(t, StatusIncomplete, v.Overall)

	// A negative kW on a low-load phase is noise; on a loaded phase it is a fail.
	neg := func(p *[]PointResult) { (*p)[7] = pt("p_a", "kW", -0.1) }
	assert.Equal(t, StatusIncomplete, Judge(loaded(5, 100, 100, neg)).Overall)
	assert.Equal(t, StatusFail, Judge(loaded(100, 100, 100, neg)).Overall)
	// A PF spread between the loaded phases still fails.
	spread := func(p *[]PointResult) { (*p)[11] = pt("pf_b", "", 0.6) }
	assert.Equal(t, StatusFail, Judge(loaded(5, 100, 100, spread)).Overall)

	// With a known CT primary the threshold replaces the exact-zero rule.
	zero := func(p *[]PointResult) {
		(*p)[7], (*p)[8], (*p)[9] = pt("p_a", "kW", 0), pt("p_b", "kW", 0), pt("p_c", "kW", 0)
	}
	assert.Equal(t, StatusNotVerified, check(Judge(loaded(100, 100, 100, zero)), "Per-phase kW sign").Result,
		"exactly 0 kW proves nothing about direction (answer 51), whatever the current")

	// Unknown CT primary: no threshold is guessed, only exactly zero kW.
	r := loaded(0.1, 0.1, 0.1)
	r.Identity = idents(500, CTPrimaryKey)
	assert.Equal(t, StatusPass, check(Judge(r), "Per-phase kW sign").Result)
	r = loaded(100, 100, 100, zero)
	r.Identity = idents(500, CTPrimaryKey)
	assert.Contains(t, check(Judge(r), "Per-phase kW sign").Detail, "not verified (no load)")
}

// Answers 11 and 12: optional checks are shown and never change the result.
func TestOptionalChecksNeverChangeTheResult(t *testing.T) {
	withTHD := func(pts ...PointResult) *Verdict {
		return Judge(full(fullFacts, all(func(p *[]PointResult) { *p = append(*p, pts...) })))
	}
	v := withTHD(pt("thd_i_a", "%", 150), pt("thd_v_an", "%", 60))
	assert.True(t, check(v, "Current THD").Optional)
	assert.Equal(t, StatusWarn, check(v, "Current THD").Result)
	assert.True(t, check(v, "Voltage THD level").Optional)
	assert.Equal(t, StatusInfo, check(v, "Voltage THD level").Result)
	assert.Equal(t, StatusPass, v.Overall, "a high THD level is not judged")

	none := func(p *PointResult) { p.Samples[0].Decoded = &Decoded{Quality: "bad_value"} }
	v = withTHD(pt("thd_i_a", "%", 0, none), pt("thd_v_an", "%", 0, none))
	assert.Equal(t, StatusNotChecked, check(v, "Current THD").Result)
	assert.Equal(t, StatusNotChecked, check(v, "Voltage THD level").Result)
	assert.Equal(t, StatusPass, v.Overall)
	assert.Zero(t, v.NotChecked())

	for _, c := range v.Checks {
		assert.Equal(t, c.Name == "Current THD" || c.Name == "Voltage THD level", c.Optional, c.Name)
	}
}

// Answer 14: THD of voltage above 100% is a reading error.
func TestTHDVoltageAbove100Fails(t *testing.T) {
	v := Judge(full(fullFacts, all(func(p *[]PointResult) { *p = append(*p, pt("thd_v_an", "%", 100.1)) })))
	assert.Equal(t, StatusImpossible, v.Points["thd_v_an"].Status)
	assert.Equal(t, StatusFail, v.Overall)
	v = Judge(full(fullFacts, all(func(p *[]PointResult) { *p = append(*p, pt("thd_v_an", "%", 100)) })))
	assert.Equal(t, StatusPass, v.Overall)
}

// Answers 10 and 11: the identity values are required, and the line at the top
// appears only when register numbers are missing.
func TestMissingRegistersLineAndIdentityChecks(t *testing.T) {
	r := full(fullFacts, all())
	v := Judge(r)
	assert.Empty(t, v.Missing)
	assert.Empty(t, v.MissingLine())
	var md, js bytes.Buffer
	r.Template = loadTemplate(t)
	require.NoError(t, r.WriteMarkdown(&md))
	assert.NotContains(t, md.String(), "register numbers not configured")
	require.NoError(t, r.WriteJSON(&js))
	assert.Contains(t, js.String(), `"missingRegisters": []`)

	for drop, name := range map[string]string{"serial_number": "Serial number", "vt_primary": "CT/PT ratio", "wiring_mode": "Wiring mode"} {
		r := full(fullFacts, all())
		r.Identity = idents(500, drop)
		v := Judge(r)
		assert.Equal(t, StatusNotChecked, check(v, name).Result, drop)
		assert.Equal(t, StatusIncomplete, v.Overall, drop)
		assert.Len(t, v.Missing, 1, drop)
	}

	r = &Report{Facts: fullFacts, Points: all(func(p *[]PointResult) { *p = (*p)[:10] }), Template: loadTemplate(t)}
	line := "INCOMPLETE: register numbers not configured for: serial number, CT ratio, VT/PT ratio, wiring mode, per-phase power factor, phase current, kWh counter, total kW"
	assert.Equal(t, line, Judge(r).MissingLine())
	md.Reset()
	require.NoError(t, r.WriteMarkdown(&md))
	assert.Equal(t, "**"+line+"**", strings.Split(md.String(), "\n")[2], "one line at the top")

	// Configured but not readable as a value: incomplete, but not "not configured".
	r = full(fullFacts, all())
	r.Identity[0].Samples[0].Decoded.Quality = "bad_value"
	v = Judge(r)
	assert.Equal(t, StatusIncomplete, v.Overall)
	assert.Empty(t, v.Missing)
}

// Indexes into all().
const iPA, iPB, iPC, iIA = 7, 8, 9, 13

func without(i int) func(*[]PointResult) {
	return func(p *[]PointResult) { (*p)[i].Tag.Key = "removed_" + (*p)[i].Tag.Key }
}

func noValue(i int) func(*[]PointResult) {
	return func(p *[]PointResult) { (*p)[i].Samples[0].Decoded = &Decoded{Quality: "bad_value"} }
}

func set(i int, key, unit string, v float64) func(*[]PointResult) {
	return func(p *[]PointResult) { (*p)[i] = pt(key, unit, v) }
}

func TestPhaseWithoutKWIsNotAPass(t *testing.T) {
	const name = "Per-phase kW sign"
	for _, mod := range []func(*[]PointResult){without(iPA), noValue(iPB), without(iPC)} {
		v := Judge(full(fullFacts, all(mod)))
		assert.Equal(t, StatusNotChecked, check(v, name).Result)
		assert.Contains(t, check(v, name).Detail, "not read: p_")
		assert.Equal(t, StatusIncomplete, v.Overall)
		// Another phase that fails still fails the check.
		v = Judge(full(fullFacts, all(mod, func(p *[]PointResult) {
			for _, i := range []int{iPA, iPB, iPC} {
				if k := (*p)[i].Tag.Key; !strings.HasPrefix(k, "removed_") && (*p)[i].Samples[0].Decoded.Float != nil {
					(*p)[i] = pt((*p)[i].Tag.Key, "kW", -1)
					return
				}
			}
		})))
		assert.Equal(t, StatusFail, check(v, name).Result)
	}
}

func TestPhaseWithoutVoltageIsNotAPass(t *testing.T) {
	for name, i := range map[string]int{"Voltage L-N against nominal": 0, "Voltage L-L against nominal": 3} {
		assert.Equal(t, StatusNotChecked, check(Judge(full(fullFacts, all(noValue(i)))), name).Result, name)
		assert.Equal(t, StatusNotChecked, check(Judge(full(fullFacts, all(without(i+2)))), name).Result, name)
	}
}

func TestCTOrVTValueOfZeroOrLessIsNotUsable(t *testing.T) {
	for _, key := range []string{"ct_primary", "ct_secondary", "vt_primary", "vt_secondary"} {
		for _, val := range []float64{0, -1} {
			r := full(fullFacts, all())
			for i := range r.Identity {
				if r.Identity[i].Tag.Key == key {
					r.Identity[i] = pt(key, "", val)
				}
			}
			v := Judge(r)
			c := check(v, "CT/PT ratio")
			assert.Equal(t, StatusNotChecked, c.Result, "%s = %v", key, val)
			assert.Contains(t, c.Detail, key)
			assert.NotEqual(t, StatusPass, v.Overall, "%s = %v", key, val)
		}
	}
}

func TestIdentityValueOfBadQualityIsNotUsable(t *testing.T) {
	for key, name := range map[string]string{"serial_number": "Serial number", "ct_secondary": "CT/PT ratio", "wiring_mode": "Wiring mode"} {
		r := full(fullFacts, all())
		for i := range r.Identity {
			if r.Identity[i].Tag.Key == key {
				r.Identity[i].Samples[0].Decoded.Quality = "bad_value"
			}
		}
		v := Judge(r)
		assert.Equal(t, StatusNotChecked, check(v, name).Result, key)
		assert.Equal(t, StatusIncomplete, v.Overall, key)
	}
}

// With the CT primary known, a phase current that was not read proves nothing.
func TestUnknownPhaseCurrentIsNotVerified(t *testing.T) {
	for _, mod := range []func(*[]PointResult){without(iIA), noValue(iIA)} {
		v := Judge(full(fullFacts, all(mod)))
		for _, name := range []string{"Per-phase kW sign", "Per-phase power factor"} {
			c := check(v, name)
			assert.Equal(t, StatusNotVerified, c.Result, name)
			assert.Contains(t, c.Detail, "current not known", name)
		}
		assert.Equal(t, StatusNotVerified, v.Points["p_a"].Status)
		assert.Equal(t, StatusNotVerified, v.Points["pf_a"].Status)
		assert.Equal(t, StatusIncomplete, v.Overall)
		// What failed before still fails: a negative kW, a PF far from the others.
		v = Judge(full(fullFacts, all(mod, set(iPA, "p_a", "kW", -1))))
		assert.Equal(t, StatusFail, check(v, "Per-phase kW sign").Result)
		v = Judge(full(fullFacts, all(mod, set(10, "pf_a", "", 0.5))))
		assert.Equal(t, StatusFail, check(v, "Per-phase power factor").Result)
		assert.Equal(t, StatusFail, v.Points["pf_a"].Status)
	}
	r := full(fullFacts, all(without(iIA)))
	assert.Contains(t, Judge(r).Missing, "phase current")
}

// The no-load rule needs all three phases at zero kW, not just one.
func TestOneIdlePhaseIsNotNoLoad(t *testing.T) {
	for i, key := range map[int]string{iPA: "p_a", iPB: "p_b", iPC: "p_c"} {
		r := full(fullFacts, all(set(i, key, "kW", 0)))
		r.Identity = idents(500, CTPrimaryKey)
		v := Judge(r)
		assert.Equal(t, StatusNotVerified, v.Points[key].Status, key)
		assert.Equal(t, StatusPass, check(v, "Per-phase power factor").Result, key)
	}
}

func TestTHDCurrentOfExactly100IsNotAWarning(t *testing.T) {
	v := Judge(full(fullFacts, all(func(p *[]PointResult) { *p = append(*p, pt("thd_i_a", "%", 100)) })))
	assert.Equal(t, StatusPass, v.Points["thd_i_a"].Status)
	assert.Equal(t, StatusPass, check(v, "Current THD").Result)
}

func TestResultWords(t *testing.T) {
	for s, want := range map[Status]string{StatusInfo: "INFO", StatusWarn: "WARNING", StatusImpossible: "IMPOSSIBLE VALUE", StatusNotChecked: "NOT CHECKED"} {
		assert.Equal(t, want, resultText(s))
	}
}

// readings gives point i of all() a second reading, before or after the good one.
func twoReadings(i int, v float64, first bool) func(*[]PointResult) {
	return func(p *[]PointResult) {
		bad := pt((*p)[i].Tag.Key, (*p)[i].Tag.Unit, v).Samples[0]
		if first {
			(*p)[i].Samples = []Sample{bad, (*p)[i].Samples[0]}
		} else {
			(*p)[i].Samples = append((*p)[i].Samples, bad)
		}
	}
}

// Answer 50: every reading is judged; one bad reading fails that check.
func TestEveryReadingIsJudged(t *testing.T) {
	for _, first := range []bool{true, false} {
		for name, mod := range map[string]func(*[]PointResult){
			"Frequency":                   twoReadings(6, 60, first),
			"Voltage L-N against nominal": twoReadings(0, 300, first),
			"Per-phase kW sign":           twoReadings(iPA, -1, first),
			"Per-phase power factor":      twoReadings(10, 0.5, first),
			"No impossible values":        twoReadings(6, -1, first),
		} {
			v := Judge(full(fullFacts, all(mod)))
			c := check(v, name)
			assert.Equal(t, StatusFail, c.Result, name)
			want := "reading 2 of 2"
			if first {
				want = "reading 1 of 2"
			}
			assert.Contains(t, c.Detail, want, name)
			assert.Equal(t, StatusFail, v.Overall, name)
		}
		v := Judge(full(fullFacts, all(twoReadings(6, 60, first))))
		assert.Equal(t, StatusFail, v.Points["freq"].Status)
		assert.Equal(t, 1, v.Failed)
		// One reading at low load leaves CT polarity not verified.
		v = Judge(full(fullFacts, all(twoReadings(iIA, 1, first))))
		assert.Equal(t, StatusNotVerified, check(v, "Per-phase kW sign").Result)
		assert.Equal(t, StatusIncomplete, v.Overall)
	}
	// A reading without a value is not covered by the other one.
	v := Judge(full(fullFacts, all(func(p *[]PointResult) {
		(*p)[6].Samples = append((*p)[6].Samples, Sample{Outcome: Outcome{Class: ClassOK}, Decoded: &Decoded{Quality: "bad_value"}})
	})))
	assert.Equal(t, StatusNotChecked, check(v, "Frequency").Result)
	// Good readings stay a pass, and say nothing about reading numbers.
	v = Judge(full(fullFacts, all(twoReadings(6, 50, false))))
	assert.Equal(t, StatusPass, v.Overall)
	assert.Empty(t, check(v, "Frequency").Detail)
}

// Answer 51: exactly 0 kW proves nothing about direction, even with 100 A.
func TestExactlyZeroKWIsNotVerifiedWhateverTheCurrent(t *testing.T) {
	zero := func(p *[]PointResult) {
		(*p)[iPA], (*p)[iPB], (*p)[iPC] = pt("p_a", "kW", 0), pt("p_b", "kW", 0), pt("p_c", "kW", 0)
	}
	v := Judge(loaded(100, 100, 100, zero))
	c := check(v, "Per-phase kW sign")
	assert.Equal(t, StatusNotVerified, c.Result)
	assert.Contains(t, c.Detail, "zero kW")
	assert.Equal(t, StatusNotVerified, v.Points["p_b"].Status)
	assert.Equal(t, StatusIncomplete, v.Overall)
	// The 5% rule stays: a small but non-zero kW on a light phase proves nothing either.
	assert.Equal(t, StatusNotVerified, check(Judge(loaded(1, 100, 100)), "Per-phase kW sign").Result)
}

// Answer 52: a zero serial number is not checked; zero is a real wiring setting.
func TestZeroSerialNumberAndZeroWiringMode(t *testing.T) {
	with := func(key string) *Verdict {
		r := full(fullFacts, all())
		for i := range r.Identity {
			if r.Identity[i].Tag.Key == key {
				r.Identity[i] = pt(key, "", 0)
			}
		}
		return Judge(r)
	}
	v := with("serial_number")
	assert.Equal(t, StatusNotChecked, check(v, "Serial number").Result)
	assert.Equal(t, StatusIncomplete, v.Overall)
	v = with("wiring_mode")
	assert.Equal(t, StatusPass, check(v, "Wiring mode").Result)
	assert.Equal(t, StatusPass, v.Overall)
}

// Answers 54 and 55: a failed read of a distortion value fails the report, and
// a FAIL report with registers missing keeps its INCOMPLETE top line.
func TestFailedTHDReadFailsAndKeepsTheTopLine(t *testing.T) {
	r := full(fullFacts, all(func(p *[]PointResult) {
		*p = append(*p, PointResult{Tag: config.Tag{Key: "thd_i_a", Unit: "%"}, Samples: []Sample{{Outcome: Outcome{Class: ClassTimeout}}}})
	}))
	v := Judge(r)
	assert.Equal(t, StatusFail, v.Overall)
	r.Identity = idents(500, "wiring_mode")
	r.Template = loadTemplate(t)
	var md bytes.Buffer
	require.NoError(t, r.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "**INCOMPLETE: register numbers not configured for: wiring mode**")
	assert.Contains(t, md.String(), "- Result: **FAIL**")
}

// A wrong phase is a FAIL also when another phase gave no value.
func TestWrongPhaseWithAnUnreadPhaseFails(t *testing.T) {
	v := Judge(full(fullFacts, all(set(10, "pf_a", "", 0.5), noValue(12))))
	assert.Equal(t, StatusFail, check(v, "Per-phase power factor").Result)
	assert.Equal(t, StatusFail, v.Points["pf_a"].Status)
	v = Judge(full(fullFacts, all(noValue(12))))
	assert.Equal(t, StatusNotChecked, check(v, "Per-phase power factor").Result)

	for hi, want := range map[float64]Status{230: StatusFail, 220.7: StatusFail, 220.6: StatusNotChecked} {
		v = Judge(full(fullFacts, all(set(0, "v_an", "V", hi), set(1, "v_bn", "V", 212), noValue(2))))
		assert.Equal(t, want, check(v, "Voltage balance L-N").Result, "%v and 212 V", hi)
	}
	v = Judge(full(fullFacts, all(set(3, "v_ab", "V", 400), set(4, "v_bc", "V", 370), without(5))))
	assert.Equal(t, StatusFail, check(v, "Voltage balance L-L").Result)
	assert.Equal(t, StatusFail, v.Overall)
}

// A read that works but carries no value is named in the report.
func TestPointsWithNoValueAreNamed(t *testing.T) {
	r := full(fullFacts, all(noValue(6), func(p *[]PointResult) {
		*p = append(*p, PointResult{Tag: config.Tag{Key: "e_act_del"}, Samples: []Sample{
			{Outcome: Outcome{Class: ClassOK}, Decoded: &Decoded{Quality: "bad_value"}}}},
			PointResult{Tag: config.Tag{Key: "not_read"}, Samples: []Sample{{Outcome: Outcome{Class: ClassTimeout}}}})
	}))
	v := Judge(r)
	assert.Equal(t, "2 points gave no value: freq, e_act_del", v.NoValueLine())
	r.Template = loadTemplate(t)
	var md, js bytes.Buffer
	require.NoError(t, r.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "- 2 points gave no value: freq, e_act_del\n")
	require.NoError(t, r.WriteJSON(&js))
	assert.Regexp(t, `"noValue": \[\s+"freq",\s+"e_act_del"\s+\]`, js.String())
	assert.Empty(t, Judge(full(fullFacts, all())).NoValueLine())
	assert.Contains(t, md.String(), "all three CTs moved by one phase")
}

// A value missing in any reading is named, not only in the first.
func TestPointWithNoValueInALaterReadingIsNamed(t *testing.T) {
	val := 50.0
	good := Sample{Outcome: Outcome{Class: ClassOK}, Decoded: &Decoded{Quality: "good", Float: &val}}
	none := Sample{Outcome: Outcome{Class: ClassOK}, Decoded: &Decoded{Quality: "bad_value"}}
	r := &Report{Points: []PointResult{{Tag: config.Tag{Key: "freq"}, Samples: []Sample{good, none, good}}}}
	assert.Equal(t, []string{"freq"}, pointsWithNoValue(r))
}

// No value for the kWh counter or the total kW, or no such point: INCOMPLETE.
func TestNoKWhOrTotalKWValueIsIncomplete(t *testing.T) {
	const name = "kWh and total kW values"
	assert.Equal(t, StatusPass, check(Judge(full(fullFacts, all())), name).Result)
	for key, label := range map[string]string{"e_act_del": "kWh counter", "p_total": "total kW"} {
		at := func(p []PointResult) int {
			return slices.IndexFunc(p, func(x PointResult) bool { return x.Tag.Key == key })
		}
		v := Judge(full(fullFacts, all(func(p *[]PointResult) { noValue(at(*p))(p) })))
		assert.Equal(t, StatusIncomplete, v.Overall, key)
		assert.Contains(t, check(v, name).Detail, "not read: "+key+" (no value read); check the register in the template")
		assert.Equal(t, "both give a value; the kWh counter moves under load (2 or more readings)", check(v, name).Limit)

		v = Judge(full(fullFacts, all(func(p *[]PointResult) { without(at(*p))(p) })))
		assert.Equal(t, StatusIncomplete, v.Overall, key)
		assert.Equal(t, StatusNotChecked, check(v, name).Result)
		assert.Contains(t, v.Missing, label)
	}
}

func TestMeterWithNoValueAtAll(t *testing.T) {
	v := Judge(full(fullFacts, all(func(p *[]PointResult) {
		for i := range *p {
			noValue(i)(p)
		}
	})))
	assert.Equal(t, StatusNotChecked, check(v, "No impossible values").Result)
	assert.Equal(t, StatusIncomplete, v.Overall)
}

// The engineer's copy: a dead phase is named, the identity table has a place
// for what was not read, and the texts that warn him are there.
func TestMarkdownForTheEngineer(t *testing.T) {
	r := full(fullFacts, all(set(1, "v_bn", "V", 0), noValue(6)))
	r.Template, r.Identity = loadTemplate(t), nil
	var md bytes.Buffer
	require.NoError(t, r.WriteMarkdown(&md))
	for _, want := range []string{
		"v_bn 0 V",
		"| Serial number | - | - | - | - | - |  |",
		"| Meter model (exact, from the label) |",
		"| Firmware version |",
		"| Site | ____________ |",
		"Max kW set in the EMS: ____________ kW (required before signing)",
		"a kWh counter that stands still",
		"a kW scale 1000 times too high",
		"A 3-wire meter that gives no phase-to-neutral values can never reach PASS.",
		"is for the engineer to confirm",
	} {
		assert.Contains(t, md.String(), want)
	}
	r = full(fullFacts, all(noValue(6)))
	r.Template = loadTemplate(t)
	md.Reset()
	require.NoError(t, r.WriteMarkdown(&md))
	assert.Contains(t, md.String(), "It is not a pass.")
}

// With two or more readings under load, a kWh counter that does not move is not
// verified; without load, with one reading, or when it moves, nothing changes.
// kwhRun judges a counter with a step of 10 Wh, read with gap between the
// readings: p_total, each phase kW and e_act_del have one value per reading.
func kwhRun(gap time.Duration, unit string, scale float64, kw, phases, kwh []float64) *Verdict {
	return Judge(full(fullFacts, all(func(p *[]PointResult) {
		for i := range *p {
			pnt := &(*p)[i]
			vals := kwh
			switch pnt.Tag.Key {
			case "e_act_del":
				pnt.Tag.Scale, pnt.Tag.Unit = scale, unit
			case "p_total":
				vals = kw
			case "p_a", "p_b", "p_c":
				vals = phases[len(phases)-1:]
				if pnt.Tag.Key == "p_a" {
					vals = phases[:1]
				}
			default:
				continue
			}
			pnt.Samples = nil
			for n := range kwh {
				sm := pt(pnt.Tag.Key, pnt.Tag.Unit, vals[min(n, len(vals)-1)]).Samples[0]
				sm.Outcome.At = time.Unix(0, 0).Add(time.Duration(n) * gap)
				pnt.Samples = append(pnt.Samples, sm)
			}
		}
	})))
}

func TestKWhCounterMovement(t *testing.T) {
	const down = "e_act_del went down between the readings (reset, rollover or fault); read again, and compare the counter with the meter screen"
	const one = "one reading only: a pass needs at least two"
	loaded, idle := []float64{5}, []float64{0}
	for name, c := range map[string]struct {
		gap             time.Duration
		unit            string
		scale           float64
		kw, phases, kwh []float64
		result          Status
		detail          string
	}{
		"lower":                  {time.Hour, "Wh", 10, []float64{15}, loaded, []float64{5000, 4000}, StatusNotVerified, down},
		"lower without load":     {time.Hour, "Wh", 10, idle, idle, []float64{5000, 4000}, StatusNotVerified, down},
		"lower in the third":     {time.Hour, "Wh", 10, []float64{15}, loaded, []float64{10, 20, 15}, StatusNotVerified, down},
		"moves in the third":     {time.Second, "Wh", 10, []float64{15}, loaded, []float64{1000, 1000, 1010}, StatusPass, ""},
		"one reading":            {0, "Wh", 10, []float64{15}, loaded, []float64{1000}, StatusNotVerified, one},
		"one reading, no load":   {0, "Wh", 10, idle, idle, []float64{1000}, StatusNotVerified, one},
		"two readings":           {time.Hour, "Wh", 10, []float64{15}, loaded, []float64{1000, 1000}, StatusNotVerified, "(one register step is 10 Wh)"},
		"three readings":         {time.Hour, "Wh", 10, []float64{15}, loaded, []float64{1000, 1000, 1000}, StatusNotVerified, "did not move"},
		"no load":                {time.Hour, "Wh", 10, idle, idle, []float64{1000, 1000}, StatusPass, "total kW and every phase kW read zero"},
		"load on one phase":      {time.Hour, "Wh", 10, idle, []float64{2, 0}, []float64{1000, 1000}, StatusNotVerified, "did not move"},
		"total 0, loaded phases": {time.Hour, "Wh", 10, idle, []float64{2}, []float64{1000, 1000}, StatusNotVerified, "did not move"},
		"load in one reading":    {time.Hour, "Wh", 10, []float64{15, 0}, idle, []float64{1000, 1000}, StatusNotVerified, "did not move"},
		"export":                 {time.Hour, "Wh", 10, []float64{-15}, []float64{-5}, []float64{1000, 1000}, StatusNotVerified, "did not move"},
		// Two steps of 10 Wh at 15 kW take 4.8 s.
		"just under, 10 Wh": {4700 * time.Millisecond, "Wh", 10, []float64{15}, loaded, []float64{1000, 1000}, StatusNotVerified, "too close together to judge (two register steps of 10 Wh at 15 kW); read again after 1 min"},
		"just over, 10 Wh":  {4900 * time.Millisecond, "Wh", 10, []float64{15}, loaded, []float64{1000, 1000}, StatusNotVerified, "(one register step is 10 Wh); compare"},
		// Whole kWh at 5 kW: 24 minutes. Three readings count from first to last.
		"just under, 1 kWh":      {24*time.Minute - time.Second, "kWh", 0, []float64{5}, loaded, []float64{7, 7}, StatusNotVerified, "read again after 24 min (-samples 2 -interval 24m)"},
		"at the time, 1 kWh":     {24 * time.Minute, "kWh", 0, []float64{5}, loaded, []float64{7, 7}, StatusNotVerified, "(one register step is 1 kWh); compare"},
		"three, over in total":   {13 * time.Minute, "kWh", 0, []float64{5}, loaded, []float64{7, 7, 7}, StatusNotVerified, "; compare"},
		"total 0, phases, under": {11 * time.Minute, "kWh", 0, idle, []float64{2}, []float64{7, 7}, StatusNotVerified, "at 6 kW); read again after 20 min"},
	} {
		v := kwhRun(c.gap, c.unit, c.scale, c.kw, c.phases, c.kwh)
		got := check(v, kwhCheck)
		assert.Equal(t, c.result, got.Result, "%s: %s", name, got.Detail)
		if c.detail == "" {
			assert.Empty(t, got.Detail, name)
		} else {
			assert.Contains(t, got.Detail, c.detail, name)
		}
		if c.result != StatusPass {
			assert.NotEqual(t, StatusPass, v.Overall, name)
		}
	}
}

// A float register states no step size, so no waiting time is computed.
func TestKWhCounterStepOfAFloatRegister(t *testing.T) {
	_, known := stepKWh(config.Tag{Type: model.Float32, Unit: "kWh"})
	assert.False(t, known)
	step, known := stepKWh(config.Tag{Type: model.Int64, Unit: "MWh", Scale: 0.001})
	assert.True(t, known)
	assert.Equal(t, 1.0, step)
}

// A kWh or total kW value the template's range refuses is not checked.
func TestKWhOrTotalKWOutsideTheTemplatesRange(t *testing.T) {
	for _, key := range []string{"e_act_del", "p_total"} {
		v := Judge(full(fullFacts, all(func(p *[]PointResult) {
			i := slices.IndexFunc(*p, func(x PointResult) bool { return x.Tag.Key == key })
			(*p)[i].Samples[0].Decoded = &Decoded{Quality: "bad_value", Text: "5"}
		})))
		assert.Equal(t, StatusNotChecked, check(v, kwhCheck).Result, key)
		prefix := map[string]string{"e_act_del": "reading 1 of 2; "}[key]
		assert.Equal(t, prefix+key+": value outside the template's range; compare with the meter screen and check the unit and scale in the template", check(v, kwhCheck).Detail)
		assert.Equal(t, StatusIncomplete, v.Overall, key)
	}
}
