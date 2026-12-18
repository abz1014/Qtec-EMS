package commission

import (
	"fmt"
	"math"
	"strconv"
	"strings"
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
)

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
}

// Verdict is the judgement of a whole report.
type Verdict struct {
	Checks  []Check
	Points  map[string]PointVerdict // by point key
	Failed  int                     // points that failed or have an impossible value
	Overall Status                  // pass or fail
	Reasons []string                // what made the overall result fail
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

// impossible says why a value cannot be real, or "". It needs no limit set by
// anyone: a negative energy counter, negative voltage, current, frequency or
// THD, a power factor beyond 1, THD above 100 percent.
func impossible(p PointResult, v float64) string {
	t := p.Tag
	switch {
	case t.Counter && v < 0:
		return "negative energy counter"
	case (t.Unit == "V" || t.Unit == "A" || t.Unit == "Hz") && v < 0:
		return fmt.Sprintf("negative value for a %s reading", t.Unit)
	case t.Unit == "%" && (v < 0 || v > 100):
		return "a percentage outside 0..100"
	case t.Type == "pf4q" || strings.HasPrefix(t.Key, "pf_"):
		if math.Abs(v) > 1 {
			return "power factor beyond +/-1"
		}
	}
	return ""
}

// Judge applies the owner's limits to a finished report. It never changes the
// report and never invents a limit: with a missing input the check is NotChecked.
func Judge(r *Report) *Verdict {
	lim := Limits{NominalLN: r.Facts.NominalLN, NominalLL: r.Facts.NominalLL, Feeder: r.Facts.Feeder}
	v := &Verdict{Points: map[string]PointVerdict{}}
	byKey := map[string]PointResult{}
	for _, p := range r.Points {
		byKey[p.Tag.Key] = p
		v.Points[p.Tag.Key] = PointVerdict{Status: StatusInfo}
	}
	rank := map[Status]int{StatusInfo: 0, StatusNotChecked: 1, StatusPass: 2, StatusFail: 3, StatusImpossible: 3}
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
	// fail over pass over not checked over info); equal results are merged.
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
	impChk := Check{Name: "No impossible values", Limit: "no negative energy counter, voltage, current, frequency or THD; |PF| at most 1; THD at most 100 %", Result: StatusPass}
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
		for _, k := range keys {
			val, ok := vals[k]
			if !ok {
				continue
			}
			if val < lo || val > hi {
				set(k, StatusFail, limit, fmt.Sprintf("%s V is outside the limit", fnum(val)))
				bad++
			} else {
				set(k, StatusPass, limit, "")
			}
		}
		c := Check{Name: name, Limit: limit, Result: res}
		switch {
		case bad > 0:
			c.Result, c.Detail = StatusFail, fmt.Sprintf("%d value(s) outside the limit", bad)
		case len(vals) == 0:
			c.Result, c.Detail = StatusNotChecked, "no voltage value read: "+strings.Join(missing, ", ")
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
			add(Check{Name: name, Limit: limit, Result: StatusNotChecked, Detail: "needs all three phases: " + strings.Join(missing, ", ")})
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

	// Per-phase kW on an importing feeder.
	{
		keys := []string{"p_a", "p_b", "p_c"}
		limit := "per-phase kW not negative on an importing feeder"
		if lim.Feeder != FeederImporting {
			notChecked("Per-phase kW sign", limit, "feeder direction not given (-feeder importing)", keys...)
		} else {
			vals, missing := readings(keys...)
			bad := 0
			for _, k := range keys {
				if val, ok := vals[k]; ok {
					if val < 0 {
						set(k, StatusFail, limit, fnum(val)+" kW: reversed CT or CT/PT phase mix-up")
						bad++
					} else {
						set(k, StatusPass, limit, "")
					}
				}
			}
			c := Check{Name: "Per-phase kW sign", Limit: limit, Result: StatusPass}
			switch {
			case bad > 0:
				c.Result, c.Detail = StatusFail, fmt.Sprintf("%d phase(s) negative: reversed CT or CT/PT phase mix-up", bad)
			case len(vals) == 0:
				c.Result, c.Detail = StatusNotChecked, strings.Join(missing, ", ")
			case len(missing) > 0:
				c.Detail = "not read: " + strings.Join(missing, ", ")
			}
			add(c)
		}
	}

	// Per-phase PF within about 0.1 of each other.
	{
		keys := []string{"pf_a", "pf_b", "pf_c"}
		limit := fmt.Sprintf("per-phase PF within %s of each other", fnum(PFSpread))
		vals, missing := readings(keys...)
		if len(vals) < len(keys) {
			add(Check{Name: "Per-phase power factor", Limit: limit, Result: StatusNotChecked, Detail: "needs all three phases: " + strings.Join(missing, ", ")})
		} else {
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, k := range keys {
				lo, hi = math.Min(lo, vals[k]), math.Max(hi, vals[k])
			}
			c := Check{Name: "Per-phase power factor", Limit: limit, Result: StatusPass}
			if hi-lo > PFSpread {
				c.Result, c.Detail = StatusFail, fmt.Sprintf("spread %s: one phase's PF is very different (CT/PT phase mix-up)", fnum(hi-lo))
				for _, k := range keys {
					set(k, StatusFail, limit, c.Detail)
				}
			} else {
				for _, k := range keys {
					set(k, StatusPass, limit, "")
				}
			}
			add(c)
		}
	}

	// Totals.
	for _, p := range r.Points {
		if s := v.Points[p.Tag.Key].Status; s == StatusFail || s == StatusImpossible {
			v.Failed++
		}
	}
	v.Overall = StatusPass
	for _, c := range v.Checks {
		if c.Result == StatusFail {
			v.Overall = StatusFail
			v.Reasons = append(v.Reasons, c.Name+": "+c.Detail)
		}
	}
	if !r.AllReadsOK() {
		v.Overall = StatusFail
		v.Reasons = append(v.Reasons, "at least one block or point could not be read")
	}
	return v
}

// NotChecked counts the checks that could not be run.
func (v *Verdict) NotChecked() int {
	n := 0
	for _, c := range v.Checks {
		if c.Result == StatusNotChecked {
			n++
		}
	}
	return n
}
