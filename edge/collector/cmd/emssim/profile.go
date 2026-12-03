package main

import (
	"fmt"
	"math"
	"math/rand"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // Asia/Karachi must resolve on hosts without a zoneinfo database

	"gopkg.in/yaml.v3"
)

// DefaultTZ is the time zone the load shapes follow.
const DefaultTZ = "Asia/Karachi"

// Profile describes the load of one simulated meter. Meters without a
// profile keep the original fixed load (6 + 0.5n kW).
type Profile struct {
	Shape    string  `yaml:"shape" json:"shape"`         // flat|office|hvac|production|lighting|office-lighting|site
	BaseKW   float64 `yaml:"base_kw" json:"base_kw"`     // load at shape 0 (flat: the constant load)
	PeakKW   float64 `yaml:"peak_kw" json:"peak_kw"`     // load at shape 1
	NoisePct float64 `yaml:"noise_pct" json:"noise_pct"` // smooth noise, 1 sigma, % of load
	PFMin    float64 `yaml:"pf_min" json:"pf_min"`       // power factor at low load
	PFMax    float64 `yaml:"pf_max" json:"pf_max"`       // power factor at peak load
}

var shapeNames = []string{"flat", "office", "hvac", "production", "lighting", "office-lighting", "site"}

func (p *Profile) normalize() error {
	p.Shape = strings.ToLower(strings.TrimSpace(p.Shape))
	if p.Shape == "" {
		p.Shape = "flat"
	}
	ok := false
	for _, n := range shapeNames {
		ok = ok || n == p.Shape
	}
	if !ok {
		return fmt.Errorf("unknown shape %q (want %s)", p.Shape, strings.Join(shapeNames, "|"))
	}
	if p.PeakKW == 0 {
		p.PeakKW = p.BaseKW
	}
	if p.BaseKW < 0 || p.PeakKW < p.BaseKW || p.PeakKW > 100000 || math.IsNaN(p.BaseKW+p.PeakKW) {
		return fmt.Errorf("need 0 <= base_kw <= peak_kw <= 100000 (got %g..%g)", p.BaseKW, p.PeakKW)
	}
	if p.NoisePct < 0 || p.NoisePct > 20 {
		return fmt.Errorf("noise_pct %g out of range 0..20", p.NoisePct)
	}
	if p.PFMin == 0 && p.PFMax == 0 {
		p.PFMin, p.PFMax = 0.92, 0.97
	}
	if p.PFMax == 0 {
		p.PFMax = p.PFMin
	}
	if p.PFMin == 0 {
		p.PFMin = p.PFMax
	}
	if p.PFMin < 0.5 || p.PFMax > 1 || p.PFMin > p.PFMax {
		return fmt.Errorf("need 0.5 <= pf_min <= pf_max <= 1 (got %g..%g)", p.PFMin, p.PFMax)
	}
	return nil
}

// ParseProfilesFlag parses "10=site:80-140:2:0.92-0.98,11=hvac:20-60". Each
// entry is unit=shape:base-peak[:noise%[:pfmin-pfmax]].
func ParseProfilesFlag(s string) (map[uint8]Profile, error) {
	out := map[uint8]Profile{}
	for _, e := range strings.Split(s, ",") {
		e = strings.TrimSpace(e)
		if e == "" {
			continue
		}
		us, spec, ok := strings.Cut(e, "=")
		if !ok {
			return nil, fmt.Errorf("profile %q: want unit=shape:base-peak[:noise[:pfmin-pfmax]]", e)
		}
		u, err := strconv.Atoi(strings.TrimSpace(us))
		if err != nil || u < 1 || u > 247 {
			return nil, fmt.Errorf("profile %q: bad unit", e)
		}
		f := strings.Split(spec, ":")
		if len(f) < 2 || len(f) > 4 {
			return nil, fmt.Errorf("profile %q: want unit=shape:base-peak[:noise[:pfmin-pfmax]]", e)
		}
		p := Profile{Shape: f[0]}
		if p.BaseKW, p.PeakKW, err = parseRange(f[1]); err != nil {
			return nil, fmt.Errorf("profile %q: kW range: %w", e, err)
		}
		if len(f) > 2 && f[2] != "" {
			if p.NoisePct, err = strconv.ParseFloat(f[2], 64); err != nil {
				return nil, fmt.Errorf("profile %q: bad noise", e)
			}
		}
		if len(f) > 3 {
			if p.PFMin, p.PFMax, err = parseRange(f[3]); err != nil {
				return nil, fmt.Errorf("profile %q: pf range: %w", e, err)
			}
		}
		if err := p.normalize(); err != nil {
			return nil, fmt.Errorf("profile %q: %w", e, err)
		}
		out[uint8(u)] = p
	}
	return out, nil
}

func parseRange(s string) (lo, hi float64, err error) {
	a, b, two := strings.Cut(s, "-")
	if lo, err = strconv.ParseFloat(strings.TrimSpace(a), 64); err != nil {
		return 0, 0, err
	}
	if !two {
		return lo, lo, nil
	}
	hi, err = strconv.ParseFloat(strings.TrimSpace(b), 64)
	return lo, hi, err
}

// LoadProfileFile reads a YAML or JSON file mapping unit -> profile.
func LoadProfileFile(path string) (map[uint8]Profile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	raw := map[string]Profile{}
	if err := yaml.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("profile file %s: %w", path, err)
	}
	out := map[uint8]Profile{}
	for k, p := range raw {
		u, err := strconv.Atoi(k)
		if err != nil || u < 1 || u > 247 {
			return nil, fmt.Errorf("profile file %s: bad unit %q", path, k)
		}
		if err := p.normalize(); err != nil {
			return nil, fmt.Errorf("profile file %s: unit %d: %w", path, u, err)
		}
		out[uint8(u)] = p
	}
	return out, nil
}

// LoadLocation returns the shape time zone; falls back to a fixed UTC+5 for
// Asia/Karachi (no DST) if the database is unavailable.
func LoadLocation(name string) (*time.Location, error) {
	loc, err := time.LoadLocation(name)
	if err != nil {
		if name == DefaultTZ {
			return time.FixedZone("PKT", 5*3600), nil
		}
		return nil, err
	}
	return loc, nil
}

// ---- shapes ---------------------------------------------------------------

func smoothstep(x float64) float64 {
	x = math.Max(0, math.Min(1, x))
	return x * x * (3 - 2*x)
}

// ramp is 0 below a, 1 above b, smooth in between.
func ramp(h, a, b float64) float64 { return smoothstep((h - a) / (b - a)) }

// window is 1 between up-ramp end and down-ramp start.
func window(h, upA, upB, dnA, dnB float64) float64 {
	return ramp(h, upA, upB) * (1 - ramp(h, dnA, dnB))
}

func officeShape(h float64) float64 {
	day := window(h, 7.5, 9, 17.5, 19.5)
	lunch := 0.12 * window(h, 12.5, 13, 13.5, 14)
	return 0.08 + 0.92*day - lunch*day
}

func hvacShape(h float64) float64 {
	// afternoon peak around 15:30, residual night load
	d := (h - 15.5) / 3.8
	return 0.15 + 0.85*math.Exp(-d*d)
}

func productionShape(h float64) float64 {
	// Shift A 06-14 full, B 14-22 high, C 22-06 low, 30 min ramps, short
	// breaks 10:00-10:30 and 18:00-18:30.
	night := 0.45
	a := window(h, 5.5, 6.5, 13.5, 14.5)
	b := window(h, 13.5, 14.5, 21.5, 22.5)
	c := 1 - window(h, 5.5, 6.5, 21.5, 22.5)
	v := a*1.0 + b*0.9 + c*night
	// a and b overlap in the 14:00 ramp: keep it below 1
	v = math.Min(v, 1)
	brk := 0.2 * (window(h, 9.9, 10.1, 10.4, 10.6) + window(h, 17.9, 18.1, 18.4, 18.6))
	return math.Max(0.1, v-brk)
}

func lightingShape(h float64) float64 {
	if h < 12 { // pre-dawn security level, off after sunrise
		return 0.55 * (1 - ramp(h, 5.5, 7))
	}
	// dusk ramp up, reduced after 23:00
	return ramp(h, 17, 19) * (1 - 0.45*ramp(h, 23, 24))
}

// hvacCycle models compressor cycling: a smooth ~20 min on/off ripple.
func hvacCycle(t float64, phase float64) float64 {
	s := math.Sin(2*math.Pi*t/1200 + phase)
	return 1 - 0.10*smoothstep(0.5+0.8*s)
}

// ShapeValue returns the 0..1 shape factor for local hour-of-day h (0..24).
func ShapeValue(shape string, h float64) float64 {
	switch shape {
	case "office":
		return officeShape(h)
	case "hvac":
		return hvacShape(h)
	case "production":
		return productionShape(h)
	case "lighting":
		return lightingShape(h)
	case "office-lighting": // office hours plus evening lighting
		return math.Max(officeShape(h), 0.6*lightingShape(h))
	case "site":
		return 0.45*officeShape(h) + 0.30*hvacShape(h) + 0.25*productionShape(h)
	}
	return 0
}

// ---- smooth noise ---------------------------------------------------------

// ou is an Ornstein-Uhlenbeck process with unit stationary variance.
type ou struct{ x float64 }

func (o *ou) step(rng *rand.Rand, dt, tau float64) float64 {
	a := math.Exp(-dt / tau)
	o.x = o.x*a + math.Sqrt(1-a*a)*rng.NormFloat64()
	return math.Max(-3, math.Min(3, o.x))
}

// liveVals are the per-phase values published for a profiled meter.
type liveVals struct {
	vLN [3]float64
	i   [3]float64
	p   [3]float64
	hz  float64
}

// profState is the per-meter state of a profile.
type profState struct {
	p           Profile
	rng         *rand.Rand
	nP, nPF, nF ou
	nV, nI      [3]ou
	dmd         float64
	dmdInit     bool
	live        liveVals
}

func newProfState(id uint8, p Profile) *profState {
	return &profState{p: p, rng: rand.New(rand.NewSource(int64(id)*7919 + 17))}
}

// demandWindow is the sliding demand interval (EMA time constant).
const demandWindow = 15 * time.Minute

// stepProfile recomputes P, Q and the live phase values of m for local time
// now after dt. Caller holds s.mu.
func (s *Sim) stepProfile(m *meter, dt time.Duration) {
	ps := m.prof
	d := dt.Seconds()
	h := float64(s.clock.Hour()) + float64(s.clock.Minute())/60 + float64(s.clock.Second())/3600
	shape := ShapeValue(ps.p.Shape, h)
	target := ps.p.BaseKW + (ps.p.PeakKW-ps.p.BaseKW)*shape
	if ps.p.Shape == "flat" {
		target = ps.p.BaseKW
	}
	if ps.p.Shape == "hvac" {
		target *= hvacCycle(s.t, m.phase)
	}
	sigma := ps.p.NoisePct / 100
	noise := sigma * ps.nP.step(ps.rng, d, 300)
	p := target * (1 + noise)
	if m.override != nil {
		p = *m.override * (1 + 0.3*noise)
	}
	if s.incomer != 0 && m.id == s.incomer {
		p = m.derivedKW // the incomer's kW follows its children, not its own shape
	}
	if p < 0 {
		p = 0
	}
	load := 0.0
	if ps.p.PeakKW > 0 {
		load = math.Min(1, p/ps.p.PeakKW)
	}
	pf := ps.p.PFMin + (ps.p.PFMax-ps.p.PFMin)*load + 0.004*ps.nPF.step(ps.rng, d, 120)
	pf = math.Max(ps.p.PFMin-0.01, math.Min(math.Min(ps.p.PFMax+0.01, 1), pf))
	if ps.p.PFMax == 1 {
		pf = math.Min(pf, 1)
	}
	sApp := p / pf
	q := math.Sqrt(math.Max(0, sApp*sApp-p*p))
	m.pTotal, m.qTotal = p, q

	// Voltage: 230 V nominal with a slow swing, load sag and per-phase noise.
	vBase := 230 + 1.5*math.Sin(2*math.Pi*s.t/1800+m.phase) - 2.0*load
	var vll [3]float64
	for k := 0; k < 3; k++ {
		ps.live.vLN[k] = math.Max(222, math.Min(238, vBase+0.6*ps.nV[k].step(ps.rng, d, 60)+float64(k-1)*0.3))
	}
	// Line-to-line values of the phasor sum (120 degrees apart).
	vll[0] = llFrom(ps.live.vLN[0], ps.live.vLN[1])
	vll[1] = llFrom(ps.live.vLN[1], ps.live.vLN[2])
	vll[2] = llFrom(ps.live.vLN[2], ps.live.vLN[0])
	vllAvg := (vll[0] + vll[1] + vll[2]) / 3
	iAvg := 0.0
	if vllAvg > 0 {
		iAvg = sApp * 1000 / (sqrt3 * vllAvg)
	}
	// Small current imbalance, zero-sum so the average stays iAvg.
	var imb [3]float64
	mean := 0.0
	for k := 0; k < 3; k++ {
		imb[k] = 0.02 * ps.nI[k].step(ps.rng, d, 90)
		mean += imb[k] / 3
	}
	var vi, viSum float64
	for k := 0; k < 3; k++ {
		ps.live.i[k] = iAvg * (1 + imb[k] - mean)
		vi = ps.live.vLN[k] * ps.live.i[k]
		ps.live.p[k] = vi
		viSum += vi
	}
	for k := 0; k < 3; k++ { // per-phase kW, summing exactly to P
		if viSum > 0 {
			ps.live.p[k] = p * ps.live.p[k] / viSum
		} else {
			ps.live.p[k] = 0
		}
	}
	ps.live.hz = 50 + math.Max(-0.05, math.Min(0.05, 0.035*math.Sin(2*math.Pi*s.t/300+m.phase)+0.01*ps.nF.step(ps.rng, d, 20)))

	// Demand: sliding 15 min average (exponential approximation).
	if !ps.dmdInit {
		ps.dmd, ps.dmdInit = p, true
	} else {
		a := math.Exp(-d / demandWindow.Seconds())
		ps.dmd = ps.dmd*a + p*(1-a)
	}
	if ps.dmd > m.peakDmd {
		m.peakDmd = ps.dmd
	}
}

// llFrom returns the line-to-line voltage of two phase voltages 120 degrees
// apart.
func llFrom(a, b float64) float64 { return math.Sqrt(a*a + b*b + a*b) }

// SetProfiles assigns profiles to simulated units. Units not simulated are an
// error. loc is the time zone of the shapes.
func (s *Sim) SetProfiles(profs map[uint8]Profile, loc *time.Location) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := make([]int, 0, len(profs))
	for u := range profs {
		ids = append(ids, int(u))
	}
	sort.Ints(ids)
	for _, u := range ids {
		if s.meters[uint8(u)] == nil {
			return fmt.Errorf("profile for unit %d, which is not in -units", u)
		}
		p := profs[uint8(u)]
		if err := p.normalize(); err != nil {
			return fmt.Errorf("profile for unit %d: %w", u, err)
		}
		profs[uint8(u)] = p
	}
	if loc != nil {
		s.clock = s.clock.In(loc)
	}
	for _, u := range ids {
		m := s.meters[uint8(u)]
		m.prof = newProfState(m.id, profs[uint8(u)])
		s.stepProfile(m, 0)
		s.publish(m)
	}
	return nil
}
