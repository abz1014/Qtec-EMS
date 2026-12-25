package commission

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/internal/config"
	"github.com/abz1014/Qtec-EMS/edge/collector/internal/model"
)

// The sign-off limits are the owner's (answer 126, F-13). They are constants on
// purpose: nothing here is a default someone else chose. The values that depend
// on the site (nominal voltage, feeder direction) have no default; without
// them the check is reported as "not checked".
const (
	VoltageTolerancePct = 10.0 // voltage within +/-10% of nominal
	PhaseBalancePct     = 2.0  // phases within 2% of each other
	FrequencyMinHz      = 49.5
	FrequencyMaxHz      = 50.5
	PFSpread            = 0.1 // per-phase PF within about 0.1

	// FeederImporting is the only feeder direction the kW check is defined for.
	FeederImporting = "importing"
)

// Status is the result of one check or one point.
type Status string

// Statuses. NotChecked is never a pass: it says a limit could not be applied.
const (
	StatusPass       Status = "pass"
	StatusFail       Status = "fail"
	StatusImpossible Status = "impossible" // a value no meter can show (answer 131)
	StatusNotChecked Status = "not_checked"
	StatusInfo       Status = "info" // no limit applies to this point

	// StatusWarn is a value worth a look that is not a fail (owner F3: THD of
	// current above 100 percent). It never changes the overall result.
	StatusWarn Status = "warn"
	// StatusNotVerified is a check that ran but cannot prove anything, because
	// there is no load (owner F6). Like NotChecked it makes the result INCOMPLETE.
	StatusNotVerified Status = "not_verified"
	// StatusNotApplicable is a check that does not apply to this run (THD of
	// current at light load, owner answer 11). It never changes the result.
	StatusNotApplicable Status = "not_applicable"
	// StatusIncomplete is only an overall result: nothing failed, but at least one
	// required check was not checked or not verified (owner F2, answer 11).
	StatusIncomplete Status = "incomplete"
)

// LightLoadPct is the share of the CT primary below which the THD-of-current
// check is skipped: at light load THD-I is high and meaningless (owner F3).
const LightLoadPct = 10.0

// LowLoadPct is the share of the CT primary below which a phase proves nothing
// about CT polarity or power factor (owner answer 13).
const LowLoadPct = 5.0

// CTPrimaryKey is the identity key the report looks for to know the CT primary.
// No template lists it yet (the register numbers come from the owner, F1); until
// one does, the light-load skip is not applied.
const CTPrimaryKey = "ct_primary"

// Limits are the site inputs of the pass/fail checks. A nil nominal voltage or
// an empty Feeder means the matching checks are not run.
type Limits struct {
	NominalLN *float64 // nominal line-to-neutral voltage, volts
	NominalLL *float64 // nominal line-to-line voltage, volts
	Feeder    string   // "importing" or ""
}

// PointVerdict is the judgement of one point.
type PointVerdict struct {
	Status Status
	Limit  string // the limit applied, as text; "" when none
	Detail string // why it failed or was not checked
}

// Check is one named check across several points.
type Check struct {
	Name   string
	Limit  string
	Result Status
	Detail string
	// Optional checks (power quality) are shown but never change the overall
	// result (owner answer 11).
	Optional bool
}

// Verdict is the judgement of a whole report.
type Verdict struct {
	Checks  []Check
	Points  map[string]PointVerdict // by point key
	Failed  int                     // points that failed or have an impossible value
	Overall Status                  // pass, fail or incomplete
	Reasons []string                // what made the overall result fail
	// Missing names the required items whose register numbers the template does
	// not configure; empty when nothing is missing (owner answer 10).
	Missing []string
	// NoValue names the points for which the meter answered a read with no
	// usable value (a "not available" sentinel, NaN or Inf).
	NoValue []string
}

// NoValueLine says which points gave no value, or "".
func (v *Verdict) NoValueLine() string {
	switch n := len(v.NoValue); n {
	case 0:
		return ""
	case 1:
		return "1 point gave no value: " + v.NoValue[0]
	default:
		return fmt.Sprintf("%d points gave no value: %s", n, strings.Join(v.NoValue, ", "))
	}
}

// pointsWithNoValue lists the points with a read that worked but carried no value.
func pointsWithNoValue(r *Report) []string {
	var out []string
	for _, p := range r.Points {
		for _, sm := range p.Samples {
			if _, ok := valueOf(PointResult{Samples: []Sample{sm}}); sm.Outcome.OK() && !ok {
				out = append(out, p.Tag.Key)
				break
			}
		}
	}
	return out
}

// MissingLine is the line printed at the top of a report, or "" when no
// register number is missing (owner answer 10).
func (v *Verdict) MissingLine() string {
	if len(v.Missing) == 0 {
		return ""
	}
	return "INCOMPLETE: register numbers not configured for: " + strings.Join(v.Missing, ", ")
}

// valueOf is the decoded value of the point's last good read; when the decoder
// refused the value (outside the template's own range) the text that was read
// is used, so an impossible value is still seen.
func valueOf(p PointResult) (float64, bool) {
	s, ok := p.lastGood()
	if !ok || s.Decoded == nil {
		return 0, false
	}
	if s.Decoded.Float != nil {
		return *s.Decoded.Float, true
	}
	if s.Decoded.Text != "" {
		if v, err := strconv.ParseFloat(s.Decoded.Text, 64); err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
			return v, true
		}
	}
	return 0, false
}

func fnum(v float64) string { return strconv.FormatFloat(v, 'g', 6, 64) }

// isCurrentTHD reports whether key is a THD-of-current point (thd_i_a, ...).
func isCurrentTHD(key string) bool { return strings.HasPrefix(key, "thd_i_") }

// impossible says why a value cannot be real, or "". It needs no limit set by
// anyone: a negative energy counter, negative voltage, current, frequency or
// THD, a power factor beyond 1, THD of voltage above 100 percent (THD of current above 100 percent is a warning).
func impossible(p PointResult, v float64) string {
	t := p.Tag
	switch {
	case t.Counter && v < 0:
		return "negative energy counter"
	case (t.Unit == "V" || t.Unit == "A" || t.Unit == "Hz") && v < 0:
		return fmt.Sprintf("negative value for a %s reading", t.Unit)
	case t.Unit == "%" && v < 0:
		return "a negative percentage"
	case t.Unit == "%" && v > 100 && !isCurrentTHD(t.Key):
		// THD of current above 100 percent is possible (a warning, owner F3).
		return "a percentage above 100"
	case t.Type == "pf4q" || strings.HasPrefix(t.Key, "pf_"):
		if math.Abs(v) > 1 {
			return "power factor beyond +/-1"
		}
	}
	return ""
}

// Judge applies the owner's limits to a finished report. It never changes the
// report and never invents a limit: with a missing input the check is NotChecked.
// Every reading is judged, not only the last one: the worst result of a check or
// point over all readings is its result (owner answer 50 of 24 December).
func Judge(r *Report) *Verdict {
	n := 1
	for _, p := range r.Points {
		n = max(n, len(p.Samples))
	}
	all := make([]*Verdict, n)
	for i := range all {
		all[i] = judgeReading(sampleOf(r, i))
	}
	v := all[0]
	// Every reading gives the same checks in the same order.
	for j := range v.Checks {
		worst, differ := 0, false
		for i := range all {
			differ = differ || all[i].Checks[j].Result != all[0].Checks[j].Result
			if severity[all[i].Checks[j].Result] > severity[all[worst].Checks[j].Result] {
				worst = i
			}
		}
		c := all[worst].Checks[j]
		if differ {
			c.Detail = join2(fmt.Sprintf("reading %d of %d", worst+1, n), c.Detail)
		}
		v.Checks[j] = c
	}
	for k := range v.Points {
		first, worst, differ := v.Points[k], 0, false
		for i := 1; i < n; i++ {
			differ = differ || all[i].Points[k].Status != first.Status
			if severity[all[i].Points[k].Status] > severity[all[worst].Points[k].Status] {
				worst = i
			}
		}
		pv := all[worst].Points[k]
		if differ {
			pv.Detail = join2(fmt.Sprintf("reading %d of %d", worst+1, n), pv.Detail)
		}
		v.Points[k] = pv
	}
	// The kWh counter's movement between the readings (answer 11 of 25 December).
	for j := range v.Checks {
		if c := &v.Checks[j]; c.Name == kwhCheck && c.Result == StatusPass {
			c.Result, c.Detail = counterMovement(r)
		}
	}
	conclude(r, v)
	return v
}

const kwhCheck = "kWh and total kW values"

// counterMovement compares every reading of e_act_del with the one before. It
// never fails. A pass needs at least two readings (owner, 25 December, number
// 60). There is load when the total or any phase kW is not zero (58), and a
// counter that stands still under load is judged only after enough time for two
// register steps at that load (59).
func counterMovement(r *Report) (Status, string) {
	// samples holds the readings of a point that carry a value.
	samples := func(key string) (tag config.Tag, at []time.Time, out []float64) {
		for _, p := range r.Points {
			if p.Tag.Key != key {
				continue
			}
			tag = p.Tag
			for _, sm := range p.Samples {
				if val, ok := valueOf(PointResult{Samples: []Sample{sm}}); ok && sm.Outcome.OK() {
					at, out = append(at, sm.Outcome.At), append(out, val)
				}
			}
		}
		return tag, at, out
	}
	// mean is the mean size of a kW point over its readings, 0 without any.
	mean := func(key string) (m float64) {
		_, _, vals := samples(key)
		for _, val := range vals {
			m += math.Abs(val) / float64(len(vals))
		}
		return m
	}
	tag, at, kwh := samples("e_act_del")
	if len(kwh) < 2 {
		return StatusNotVerified, "one reading only: a pass needs at least two; read again with -samples 2 -interval 60s under load"
	}
	for i := 1; i < len(kwh); i++ {
		if kwh[i] < kwh[i-1] {
			return StatusNotVerified, "e_act_del went down between the readings (reset, rollover or fault); read again, and compare the counter with the meter screen"
		}
	}
	if slices.Max(kwh) != kwh[0] {
		return StatusPass, ""
	}
	// The measured load: the total, or the phases where the total reads zero.
	load := mean("p_total")
	if load == 0 {
		load = mean("p_a") + mean("p_b") + mean("p_c")
	}
	if load == 0 {
		return StatusPass, "counter movement not checked: total kW and every phase kW read zero; compare the counter with the meter screen"
	}
	const still = "e_act_del did not move between the readings under load"
	step, known := stepKWh(tag)
	if !known {
		return StatusNotVerified, still + " (the template does not give the size of one register step); read again further apart (-interval)"
	}
	size := fmt.Sprintf("%s %s", fnum(ScaleOf(tag)), tag.Unit)
	need := time.Duration(2 * step / load * float64(time.Hour))
	if at[len(at)-1].Sub(at[0]) < need {
		minutes := int(math.Ceil(need.Minutes() - 1e-6))
		return StatusNotVerified, fmt.Sprintf("%s, but they are too close together to judge (two register steps of %s at %s kW); read again after %d min (-samples 2 -interval %dm)",
			still, size, fnum(math.Round(load*1000)/1000), minutes, minutes)
	}
	return StatusNotVerified, fmt.Sprintf("%s (one register step is %s); compare the counter with the meter screen and check the register in the template", still, size)
}

// stepKWh is the size of one register step of an energy counter. An integer
// register steps by 1, so the step is the scale in the unit; a float register
// states no step.
func stepKWh(t config.Tag) (float64, bool) {
	if t.Type == model.Float32 {
		return 0, false
	}
	perUnit, known := map[string]float64{"Wh": 0.001, "kWh": 1, "MWh": 1000}[t.Unit]
	return ScaleOf(t) * perUnit, known
}

// severity orders results from harmless to worst, to keep the worst reading.
var severity = map[Status]int{StatusNotApplicable: 0, StatusInfo: 1, StatusPass: 2, StatusNotVerified: 3,
	StatusNotChecked: 4, StatusWarn: 5, StatusFail: 6, StatusImpossible: 7}

// sampleOf is r with only reading i of each point (a point with fewer readings,
// after an early stop, keeps its last one).
func sampleOf(r *Report, i int) *Report {
	one := *r
	one.Points = make([]PointResult, len(r.Points))
	for j, p := range r.Points {
		if len(p.Samples) > 0 {
			k := min(i, len(p.Samples)-1)
			p.Samples = p.Samples[k : k+1]
		}
		one.Points[j] = p
	}
	return &one
}

// judgeReading judges a report that holds one reading of each point.
func judgeReading(r *Report) *Verdict {
	lim := Limits{NominalLN: r.Facts.NominalLN, NominalLL: r.Facts.NominalLL, Feeder: r.Facts.Feeder}
	v := &Verdict{Points: map[string]PointVerdict{}}
	byKey := map[string]PointResult{}
	for _, p := range r.Points {
		byKey[p.Tag.Key] = p
		v.Points[p.Tag.Key] = PointVerdict{Status: StatusInfo}
	}
	rank := map[Status]int{StatusInfo: 0, StatusNotChecked: 1, StatusNotVerified: 1, StatusNotApplicable: 1, StatusPass: 2, StatusWarn: 3, StatusFail: 4, StatusImpossible: 4}
	join := func(a, b string) string {
		switch {
		case a == "" || a == b:
			return b
		case b == "":
			return a
		}
		return a + "; " + b
	}
	// set records a result for a point. The worst result wins (impossible and
	// fail over warn over pass over not checked or not verified over info); equal results are merged.
	set := func(key string, s Status, limit, detail string) {
		cur := v.Points[key]
		switch {
		case rank[s] > rank[cur.Status]:
			v.Points[key] = PointVerdict{Status: s, Limit: limit, Detail: detail}
		case rank[s] == rank[cur.Status]:
			if s == StatusImpossible || cur.Status == StatusImpossible {
				cur.Status = StatusImpossible
			}
			cur.Limit, cur.Detail = join(cur.Limit, limit), join(cur.Detail, detail)
			v.Points[key] = cur
		}
	}
	add := func(c Check) { v.Checks = append(v.Checks, c) }

	// Impossible values (answer 131).
	nImp := 0
	for _, p := range r.Points {
		if val, ok := valueOf(p); ok {
			if why := impossible(p, val); why != "" {
				set(p.Tag.Key, StatusImpossible, "", why)
				nImp++
			}
		}
	}
	impChk := Check{Name: "No impossible values", Limit: "no negative energy counter, voltage, current, frequency or THD; |PF| at most 1; THD of voltage at most 100 %", Result: StatusPass}
	if !slices.ContainsFunc(r.Points, func(p PointResult) bool { _, ok := valueOf(p); return ok }) {
		impChk.Result, impChk.Detail = StatusNotChecked, "the meter gave no value"
	}
	if nImp > 0 {
		impChk.Result, impChk.Detail = StatusFail, fmt.Sprintf("%d point(s) have an impossible value", nImp)
	}
	add(impChk)

	// readings gathers the values of keys; missing means the template has no
	// such point or the read failed.
	readings := func(keys ...string) (map[string]float64, []string) {
		out := map[string]float64{}
		var missing []string
		for _, k := range keys {
			p, ok := byKey[k]
			if !ok {
				missing = append(missing, k+" (not in template)")
				continue
			}
			val, ok := valueOf(p)
			if !ok {
				missing = append(missing, k+" (no value read)")
				continue
			}
			out[k] = val
		}
		return out, missing
	}
	notChecked := func(name, limit, why string, keys ...string) {
		for _, k := range keys {
			if _, ok := byKey[k]; ok {
				set(k, StatusNotChecked, limit, why)
			}
		}
		add(Check{Name: name, Limit: limit, Result: StatusNotChecked, Detail: why})
	}

	v.Missing = missingRegisters(r, byKey)
	identityChecks(r, add)

	// noLoad is true when the meter shows zero kW: on all three phases when they
	// are read, else on the total. Without a kW reading the load is unknown.
	noLoad := func() bool {
		if ph, _ := readings("p_a", "p_b", "p_c"); len(ph) == 3 {
			return ph["p_a"] == 0 && ph["p_b"] == 0 && ph["p_c"] == 0
		}
		if tot, _ := readings("p_total"); len(tot) == 1 {
			return tot["p_total"] == 0
		}
		return false
	}
	const noLoadWhy = "not verified (no load): CT polarity and phase order can only be proven under load"
	// unproven says why phase ph ("a") proves nothing about CT polarity and power
	// factor, or "". With a known CT primary the rule is a phase current below 5%
	// of it (answer 13); a current that was not read cannot prove the load, so it
	// is not verified either (currentUnknown: a fail found on such a phase still
	// counts). Without a CT primary no threshold is guessed: only a meter at
	// exactly zero kW is not verified.
	ct, ctKnown := ctPrimary(r)
	unproven := func(ph string) (why string, currentUnknown bool) {
		if ctKnown {
			cur, miss := readings("i_" + ph)
			switch {
			case len(miss) > 0:
				return "not verified (current not known): no phase current to compare with the CT primary", true
			case cur["i_"+ph] < ct*LowLoadPct/100:
				return fmt.Sprintf("not verified (low load): current below %s%% of the CT primary; CT polarity and phase order can only be proven under load", fnum(LowLoadPct)), false
			}
			return "", false
		}
		if noLoad() {
			return noLoadWhy, false
		}
		return "", false
	}
	const zeroKWWhy = "not verified (zero kW): exactly 0 kW proves nothing about direction"
	addWhy := func(all, w string) string {
		if strings.Contains(all, w) {
			return all
		}
		if all == "" {
			return w
		}
		return all + "; " + w
	}

	// Voltage against the nominal.
	voltage := func(name string, nominal *float64, keys []string, nomWord string) {
		if nominal == nil {
			notChecked(name, "within +/-10% of nominal", "nominal "+nomWord+" voltage not given (-nominal-voltage...)", keys...)
			return
		}
		lo, hi := *nominal*(100-VoltageTolerancePct)/100, *nominal*(100+VoltageTolerancePct)/100
		limit := fmt.Sprintf("%s..%s V (%s V +/-10%%)", fnum(lo), fnum(hi), fnum(*nominal))
		vals, missing := readings(keys...)
		res, bad := StatusPass, 0
		var outside []string // named in the check's line, so a dead phase is seen at once
		for _, k := range keys {
			val, ok := vals[k]
			if !ok {
				continue
			}
			if val < lo || val > hi {
				set(k, StatusFail, limit, fmt.Sprintf("%s V is outside the limit", fnum(val)))
				bad++
				outside = append(outside, fmt.Sprintf("%s %s V", k, fnum(val)))
			} else {
				set(k, StatusPass, limit, "")
			}
		}
		// A phase that gave no value was not checked, so the level cannot pass
		// (the averages, the last key, are not a phase).
		phasesMissing := false
		for _, k := range keys[:3] {
			if _, ok := vals[k]; !ok {
				phasesMissing = true
			}
		}
		c := Check{Name: name, Limit: limit, Result: res}
		switch {
		case bad > 0:
			c.Result, c.Detail = StatusFail, fmt.Sprintf("%d value(s) outside the limit: %s", bad, strings.Join(outside, ", "))
		case len(vals) == 0:
			c.Result, c.Detail = StatusNotChecked, "no voltage value read: "+strings.Join(missing, ", ")
		case phasesMissing:
			c.Result, c.Detail = StatusNotChecked, "not read: "+strings.Join(missing, ", ")
		case len(missing) > 0:
			c.Detail = "not read: " + strings.Join(missing, ", ")
		}
		add(c)
	}
	voltage("Voltage L-N against nominal", lim.NominalLN, []string{"v_an", "v_bn", "v_cn", "v_ln_avg"}, "line-to-neutral")
	voltage("Voltage L-L against nominal", lim.NominalLL, []string{"v_ab", "v_bc", "v_ca", "v_ll_avg"}, "line-to-line")

	// Phase balance: every phase within 2% of the average of the phases.
	balance := func(name string, keys []string) {
		limit := "each phase within 2% of the phase average"
		vals, missing := readings(keys...)
		if len(vals) < len(keys) {
			c := Check{Name: name, Limit: limit, Result: StatusNotChecked, Detail: "needs all three phases: " + strings.Join(missing, ", ")}
			// All three within 2% of their average means no two differ by more
			// than 1.02/0.98, so two readings further apart than that fail
			// whatever the unread phase shows.
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, val := range vals {
				lo, hi = math.Min(lo, val), math.Max(hi, val)
			}
			if len(vals) > 1 && hi*(100-PhaseBalancePct) > lo*(100+PhaseBalancePct) {
				c.Result = StatusFail
				c.Detail = fmt.Sprintf("%s V and %s V are too far apart for any third value; %s", fnum(hi), fnum(lo), c.Detail)
				for k := range vals {
					set(k, StatusFail, limit, c.Detail)
				}
			}
			add(c)
			return
		}
		avg := 0.0
		for _, k := range keys {
			avg += vals[k]
		}
		avg /= float64(len(keys))
		bad := 0
		for _, k := range keys {
			if avg == 0 {
				bad++
				set(k, StatusFail, limit, "phase average is zero")
				continue
			}
			dev := math.Abs(vals[k]-avg) / math.Abs(avg) * 100
			if dev > PhaseBalancePct {
				set(k, StatusFail, limit, fmt.Sprintf("%.2f%% from the phase average", dev))
				bad++
			} else {
				set(k, StatusPass, limit, "")
			}
		}
		c := Check{Name: name, Limit: limit, Result: StatusPass}
		if bad > 0 {
			c.Result, c.Detail = StatusFail, fmt.Sprintf("%d phase(s) more than 2%% from the average", bad)
		}
		add(c)
	}
	balance("Voltage balance L-N", []string{"v_an", "v_bn", "v_cn"})
	balance("Voltage balance L-L", []string{"v_ab", "v_bc", "v_ca"})

	// Frequency.
	{
		limit := fmt.Sprintf("%s..%s Hz", fnum(FrequencyMinHz), fnum(FrequencyMaxHz))
		vals, missing := readings("freq")
		c := Check{Name: "Frequency", Limit: limit, Result: StatusPass}
		if f, ok := vals["freq"]; ok {
			if f < FrequencyMinHz || f > FrequencyMaxHz {
				set("freq", StatusFail, limit, fmt.Sprintf("%s Hz is outside the limit", fnum(f)))
				c.Result, c.Detail = StatusFail, fnum(f)+" Hz"
			} else {
				set("freq", StatusPass, limit, "")
			}
		} else {
			c.Result, c.Detail = StatusNotChecked, strings.Join(missing, ", ")
		}
		add(c)
	}

	// Per-phase kW on an importing feeder (the CT polarity check).
	{
		keys := []string{"p_a", "p_b", "p_c"}
		limit := "per-phase kW not negative on an importing feeder"
		if lim.Feeder != FeederImporting {
			notChecked("Per-phase kW sign", limit, "feeder direction not given (-feeder importing)", keys...)
		} else {
			vals, missing := readings(keys...)
			bad, why := 0, ""
			var low []string
			for _, k := range keys {
				val, ok := vals[k]
				if !ok {
					continue
				}
				w, unknown := unproven(strings.TrimPrefix(k, "p_"))
				if w == "" && val == 0 {
					w = zeroKWWhy
				}
				if w != "" && !(unknown && val < 0) {
					set(k, StatusNotVerified, limit, w)
					low, why = append(low, k), addWhy(why, w)
					continue
				}
				if val < 0 {
					set(k, StatusFail, limit, fnum(val)+" kW: reversed CT or CT/PT phase mix-up")
					bad++
				} else {
					set(k, StatusPass, limit, "")
				}
			}
			c := Check{Name: "Per-phase kW sign", Limit: limit, Result: StatusPass}
			switch {
			case bad > 0:
				c.Result, c.Detail = StatusFail, fmt.Sprintf("%d phase(s) negative: reversed CT or CT/PT phase mix-up", bad)
			case len(missing) > 0:
				c.Result, c.Detail = StatusNotChecked, "not read: "+strings.Join(missing, ", ")
				if len(low) > 0 {
					c.Detail += "; " + why + " (" + strings.Join(low, ", ") + ")"
				}
			case len(low) > 0:
				c.Result, c.Detail = StatusNotVerified, why+" ("+strings.Join(low, ", ")+")"
			}
			add(c)
		}
	}

	// Per-phase PF within about 0.1 of each other, on the phases that carry load.
	{
		keys := []string{"pf_a", "pf_b", "pf_c"}
		limit := fmt.Sprintf("per-phase PF within %s of each other", fnum(PFSpread))
		vals, missing := readings(keys...)
		{
			why := ""
			var loaded, low []string
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, k := range keys {
				// The spread is judged between the phases that were read, so a
				// wrong phase is found also when another one gave no value.
				if _, ok := vals[k]; !ok {
					continue
				}
				if w, unknown := unproven(strings.TrimPrefix(k, "pf_")); w != "" {
					set(k, StatusNotVerified, limit, w)
					low, why = append(low, k), addWhy(why, w)
					if !unknown || noLoad() {
						continue
					}
				}
				loaded = append(loaded, k)
				lo, hi = math.Min(lo, vals[k]), math.Max(hi, vals[k])
			}
			c := Check{Name: "Per-phase power factor", Limit: limit, Result: StatusPass}
			switch {
			case len(loaded) > 1 && hi-lo > PFSpread:
				c.Result, c.Detail = StatusFail, fmt.Sprintf("spread %s: one phase's PF is very different (CT/PT phase mix-up)", fnum(hi-lo))
				for _, k := range loaded {
					set(k, StatusFail, limit, c.Detail)
				}
			case len(missing) > 0:
				c.Result, c.Detail = StatusNotChecked, "needs all three phases: "+strings.Join(missing, ", ")
			case len(low) > 0:
				c.Result, c.Detail = StatusNotVerified, why+" ("+strings.Join(low, ", ")+")"
			default:
				for _, k := range loaded {
					set(k, StatusPass, limit, "")
				}
			}
			add(c)
		}
	}

	// The kWh counter and the total kW are what the client is billed from: a
	// run without a value for one of them cannot pass.
	{
		c := Check{Name: kwhCheck, Limit: "both give a value; the kWh counter moves under load (2 or more readings)", Result: StatusPass}
		if _, missing := readings("e_act_del", "p_total"); len(missing) > 0 {
			c.Result, c.Detail = StatusNotChecked, "not read: "+strings.Join(missing, ", ")+"; check the register in the template"
		}
		// A value the template's own range refuses is not a reading to bill from.
		var outside []string
		for _, key := range []string{"e_act_del", "p_total"} {
			if s, ok := byKey[key].lastGood(); ok && s.Decoded != nil && s.Decoded.Quality != model.QualityGood.String() {
				if _, has := valueOf(byKey[key]); has {
					outside = append(outside, key+": value outside the template's range")
				}
			}
		}
		if len(outside) > 0 {
			why := strings.Join(outside, "; ") + "; compare with the meter screen and check the unit and scale in the template"
			if c.Detail != "" {
				why = c.Detail + "; " + why
			}
			c.Result, c.Detail = StatusNotChecked, why
		}
		add(c)
	}

	// THD of current (owner F3): above 100 percent is a warning, not a fail. At
	// light load (a phase current below 10% of the CT primary) THD-I is high and
	// meaningless, so that point is skipped.
	thdCurrent(r, v, byKey, readings, set, add)
	thdVoltageLevel(r, add)

	return v
}

// conclude counts the failed points and sets the overall result.
func conclude(r *Report, v *Verdict) {
	v.NoValue = pointsWithNoValue(r)
	// Totals.
	for _, p := range r.Points {
		if s := v.Points[p.Tag.Key].Status; s == StatusFail || s == StatusImpossible {
			v.Failed++
		}
	}
	v.Overall = StatusPass
	for _, c := range v.Checks {
		if c.Result == StatusFail && !c.Optional {
			v.Overall = StatusFail
			v.Reasons = append(v.Reasons, c.Name+": "+c.Detail)
		}
	}
	if !r.AllReadsOK() {
		v.Overall = StatusFail
		v.Reasons = append(v.Reasons, "at least one block or point could not be read")
	}
	// Nothing failed, but something was not checked or not verified: the report
	// cannot be signed off as a pass (owner F2). FAIL always wins.
	if v.Overall == StatusPass && v.NotChecked() > 0 {
		v.Overall = StatusIncomplete
	}
}

// NotChecked counts the required checks that could not be run or verified; they
// make the overall result INCOMPLETE.
func (v *Verdict) NotChecked() int {
	n := 0
	for _, c := range v.Checks {
		if !c.Optional && (c.Result == StatusNotChecked || c.Result == StatusNotVerified) {
			n++
		}
	}
	return n
}

// ctPrimary is the CT primary current from the identity values, when the
// template lists it and the meter answered with a positive number.
func ctPrimary(r *Report) (float64, bool) {
	for _, it := range r.Identity {
		if it.Tag.Key == CTPrimaryKey {
			if val, ok := valueOf(it); ok && val > 0 {
				return val, true
			}
		}
	}
	return 0, false
}

// thdCurrent adds the "Current THD" check.
func thdCurrent(r *Report, v *Verdict, byKey map[string]PointResult,
	readings func(...string) (map[string]float64, []string),
	set func(key string, s Status, limit, detail string), add func(Check)) {
	var keys []string
	for _, p := range r.Points {
		if isCurrentTHD(p.Tag.Key) && p.Tag.Unit == "%" {
			keys = append(keys, p.Tag.Key)
		}
	}
	if len(keys) == 0 {
		return
	}
	limit := fmt.Sprintf("THD of current above 100 %% is a warning; not applicable below %s%% of the CT primary", fnum(LightLoadPct))
	ct, ctKnown := ctPrimary(r)
	var notes, skipped []string
	if !ctKnown {
		notes = append(notes, "CT primary not known, so the light-load skip was not applied")
	}
	pass, warn := 0, 0
	for _, k := range keys {
		val, ok := valueOf(byKey[k])
		if !ok {
			continue
		}
		if ctKnown {
			curKey := "i_" + strings.TrimPrefix(k, "thd_i_")
			if cur, miss := readings(curKey); len(miss) == 0 && cur[curKey] < ct*LightLoadPct/100 {
				set(k, StatusNotApplicable, limit, "not applicable (light load)")
				skipped = append(skipped, k)
				continue
			}
		}
		if val > 100 {
			set(k, StatusWarn, limit, fmt.Sprintf("%s %% is above 100 %%: check the CT ratio and the load", fnum(val)))
			warn++
		} else {
			set(k, StatusPass, limit, "")
			pass++
		}
	}
	if len(skipped) > 0 {
		notes = append(notes, "not applicable (light load) ("+strings.Join(skipped, ", ")+")")
	}
	c := Check{Name: "Current THD", Limit: limit, Result: StatusPass, Detail: strings.Join(notes, "; "), Optional: true}
	switch {
	case warn > 0:
		c.Result = StatusWarn
		c.Detail = join2(fmt.Sprintf("%d point(s) above 100 %%", warn), c.Detail)
	case pass == 0 && len(skipped) > 0:
		c.Result = StatusNotApplicable
	case pass == 0:
		c.Result, c.Detail = StatusNotChecked, join2("no THD of current value read", c.Detail)
	}
	add(c)
}

func join2(a, b string) string {
	if b == "" {
		return a
	}
	return a + "; " + b
}

// identityChecks adds the required identity checks (answer 11). There is no
// expected value to compare with, so a value the meter gave passes; the
// engineer compares it with the meter screen and the site drawing.
func identityChecks(r *Report, add func(Check)) {
	have := map[string]PointResult{}
	for _, it := range r.Identity {
		have[it.Tag.Key] = it
	}
	for _, g := range identityGroups {
		c := Check{Name: g.check, Limit: "read from the meter (compare with the meter screen and drawing)", Result: StatusPass}
		var unconfigured, unread []string
		for _, k := range g.keys {
			it, ok := have[k]
			if !ok {
				unconfigured = append(unconfigured, k)
				continue
			}
			s, ok := it.lastGood()
			if !ok || s.Decoded == nil || s.Decoded.Quality != model.QualityGood.String() {
				unread = append(unread, k)
				continue
			}
			// A CT or VT value of 0 or less is not a ratio.
			// A serial number of zero is not a serial number (answer 52 of 24
			// December). Zero is a real wiring setting in the maker's list, so
			// the wiring mode is not tested for it.
			if k == "serial_number" {
				if val, ok := valueOf(it); ok && val == 0 {
					unread = append(unread, k)
				}
			}
			if ratioKeys[k] {
				if val, ok := valueOf(it); !ok || val <= 0 {
					unread = append(unread, k)
				}
			}
		}
		switch {
		case len(unconfigured) > 0:
			c.Result, c.Detail = StatusNotChecked, "register number not configured: "+strings.Join(unconfigured, ", ")
		case len(unread) > 0:
			c.Result, c.Detail = StatusNotChecked, "no usable value read: "+strings.Join(unread, ", ")
		}
		add(c)
	}
}

// ratioKeys are the identity values that must be above zero to be usable.
var ratioKeys = map[string]bool{CTPrimaryKey: true, "ct_secondary": true, "vt_primary": true, "vt_secondary": true}

var identityGroups = []struct {
	check string
	keys  []string
}{
	{"Serial number", []string{"serial_number"}},
	{"CT/PT ratio", []string{CTPrimaryKey, "ct_secondary", "vt_primary", "vt_secondary"}},
	{"Wiring mode", []string{"wiring_mode"}},
}

// missingRegisters names the required items the template has no register for.
func missingRegisters(r *Report, points map[string]PointResult) []string {
	identity := map[string]bool{}
	for _, it := range r.Identity {
		identity[it.Tag.Key] = true
	}
	var out []string
	need := func(label string, has func(string) bool, keys ...string) {
		for _, k := range keys {
			if !has(k) {
				out = append(out, label)
				return
			}
		}
	}
	id := func(k string) bool { return identity[k] }
	pt := func(k string) bool { _, ok := points[k]; return ok }
	need("serial number", id, "serial_number")
	need("CT ratio", id, CTPrimaryKey, "ct_secondary")
	need("VT/PT ratio", id, "vt_primary", "vt_secondary")
	need("wiring mode", id, "wiring_mode")
	need("voltage L-N", pt, "v_an", "v_bn", "v_cn")
	need("voltage L-L", pt, "v_ab", "v_bc", "v_ca")
	need("frequency", pt, "freq")
	need("per-phase kW (CT polarity)", pt, "p_a", "p_b", "p_c")
	need("per-phase power factor", pt, "pf_a", "pf_b", "pf_c")
	need("phase current", pt, "i_a", "i_b", "i_c")
	need("kWh counter", pt, "e_act_del")
	need("total kW", pt, "p_total")
	return out
}

// thdVoltageLevel lists the THD voltage level: an optional check with no limit.
// (A value above 100 % is a reading error and fails "No impossible values".)
func thdVoltageLevel(r *Report, add func(Check)) {
	points, read := 0, 0
	for _, p := range r.Points {
		if strings.HasPrefix(p.Tag.Key, "thd_v_") {
			points++
			if _, ok := valueOf(p); ok {
				read++
			}
		}
	}
	if points == 0 {
		return
	}
	c := Check{Name: "Voltage THD level", Limit: "no limit: shown only", Result: StatusInfo, Detail: fmt.Sprintf("%d of %d value(s) read", read, points), Optional: true}
	if read == 0 {
		c.Result = StatusNotChecked
	}
	add(c)
}
