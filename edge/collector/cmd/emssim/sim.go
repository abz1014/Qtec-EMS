package main

import (
	"fmt"
	"math"
	"math/rand"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/abz1014/Qtec-EMS/edge/collector/test/simserver"
)

// Register numbers (Schneider 1-based) of the PM5500 tags, see
// docs/modbus-slave-setup.md section 6.
const (
	regIA, regIB, regIC, regIN, regIAvg = 3000, 3002, 3004, 3006, 3010
	regVAB, regVBC, regVCA, regVLLAvg   = 3020, 3022, 3024, 3026
	regVAN, regVBN, regVCN, regVLNAvg   = 3028, 3030, 3032, 3036
	regPA, regPB, regPC, regPTotal      = 3054, 3056, 3058, 3060
	regQTotal, regSTotal, regPF, regHz  = 3068, 3076, 3084, 3110
	regEActDel, regEActRec              = 3204, 3208
	regEReactDel, regEReactRec          = 3220, 3224
	regPDmdPresent, regPDmdPeak         = 3766, 3770
)

// Apparent energy (INT64 VAh) and THD (FLOAT32 %) register numbers, as printed
// in the Schneider register list (demo-run/pm556x-registers.md). Keep in step
// with templates/schneider_pm5500.yaml.
const (
	regEAppDel, regEAppRec, regEAppSum, regEAppNet = 3236, 3240, 3244, 3248

	regThdIA, regThdIB, regThdIC, regThdIN = 21300, 21302, 21304, 21306
	regThdVAB, regThdVBC, regThdVCA        = 21322, 21324, 21326
	regThdVLL                              = 21328
	regThdVAN, regThdVBN, regThdVCN        = 21330, 21332, 21334
	regThdVLN                              = 21338
)

// variationAmp is the +-0.5 % sine variation applied to V, I and P.
const variationAmp = 0.005

var sqrt3 = math.Sqrt(3)

// meter is the simulated state of one PM5500.
type meter struct {
	id     uint8
	online bool
	gap    bool    // block-split test: ranges 3034-3035 and 3094-3109 answer exception 02
	pfRaw  float64 // forced raw PF register value (0 = computed from P and S)
	phase  float64 // radians, differs per unit

	// nominal values (before variation)
	pKW, qKVAR float64
	iA, vLN    float64

	// live values (after variation), kept for status and tests
	pTotal, qTotal float64

	// energy counters in Wh / VARh with fractional remainders
	eActDel, eActRec     int64
	eReactDel, eReactRec int64
	eAppDel              int64 // VAh
	eAppRec              int64 // VAh, static like eActRec
	remActDel            float64
	remReactDel          float64
	remAppDel            float64
	peakDmd              float64

	prof     *profState // nil: original fixed load
	override *float64   // live load override in kW (nil: auto)

	derivedKW float64 // incomer only: load derived from the children (kW)
}

// Sim is the simulation state. It drives a simserver instance and is safe for
// concurrent use (Tick from the ticker goroutine, Apply from stdin).
type Sim struct {
	mu sync.Mutex
	// saveMu lets the periodic save and the save on exit share one temp file.
	saveMu sync.Mutex
	// Variation is the relative amplitude of the sine variation (0 disables).
	Variation float64

	srv    *simserver.Server
	meters map[uint8]*meter
	order  []uint8

	// incomer is the unit whose load is derived from all the other units
	// (0 = none, every unit keeps its own load). See SetIncomer.
	incomer   uint8
	lossRng   *rand.Rand
	lossNoise ou

	t     float64   // simulated seconds since start
	clock time.Time // simulated wall clock (shapes use its time of day)
}

// offsetIndex maps a unit ID to a small per-meter offset: id-10 folded into
// 0..7 so units 10..13 give 0..3 and odd IDs stay plausible.
func offsetIndex(id uint8) int {
	return ((int(id)-10)%8 + 8) % 8
}

// NewSim creates the meters, loads the PM5500 defaults into srv and seeds
// per-unit values so meters differ.
func NewSim(srv *simserver.Server, units []uint8) *Sim {
	s := &Sim{Variation: variationAmp, srv: srv, meters: map[uint8]*meter{}, clock: time.Now()}
	for _, u := range units {
		if _, dup := s.meters[u]; dup {
			continue
		}
		n := float64(offsetIndex(u))
		m := &meter{
			id:        u,
			online:    true,
			phase:     n * 0.9,
			pKW:       6 + 0.5*n,
			qKVAR:     1.5 + 0.1*n,
			iA:        10 + 0.8*n,
			vLN:       230 + 0.5*n,
			eActDel:   1234567 + int64(offsetIndex(u))*100000,
			eActRec:   1000 + int64(offsetIndex(u))*10,
			eReactDel: 345678 + int64(offsetIndex(u))*10000,
			eReactRec: 2000 + int64(offsetIndex(u))*10,
			eAppDel:   1500000 + int64(offsetIndex(u))*100000,
			eAppRec:   1100 + int64(offsetIndex(u))*10,
		}
		s.meters[u] = m
		s.order = append(s.order, u)
		simserver.LoadPM5500Defaults(srv, u)
	}
	sort.Slice(s.order, func(i, j int) bool { return s.order[i] < s.order[j] })
	s.mu.Lock()
	for _, id := range s.order {
		s.publish(s.meters[id])
	}
	s.mu.Unlock()
	return s
}

func vary(v, amp, t, phase, period float64) float64 {
	return v * (1 + amp*math.Sin(2*math.Pi*t/period+phase))
}

// Tick advances the simulation by dt: updates V/I/P/Q/PF/Hz and integrates
// energy. Offline meters keep counting (a real meter keeps running).
func (s *Sim) Tick(dt time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.t += dt.Seconds()
	s.clock = s.clock.Add(dt)
	for _, id := range s.order {
		if id == s.incomer {
			continue
		}
		m := s.meters[id]
		s.stepLive(m, dt)
		s.integrate(m, dt)
		s.publish(m)
	}
	if inc := s.meters[s.incomer]; inc != nil {
		s.updateIncomer(inc, dt)
		s.integrate(inc, dt)
		s.publish(inc)
	}
}

// stepLive recomputes the live P and Q of a non-incomer meter. Caller holds s.mu.
func (s *Sim) stepLive(m *meter, dt time.Duration) {
	if m.prof != nil {
		s.stepProfile(m, dt)
		return
	}
	kw, kvar := m.pKW, m.qKVAR
	if m.override != nil && m.pKW > 0 {
		kw, kvar = *m.override, m.qKVAR**m.override/m.pKW
	}
	m.pTotal = vary(kw, s.Variation, s.t, m.phase, 60)
	m.qTotal = vary(kvar, s.Variation, s.t, m.phase+1, 90)
}

// integrate adds dt of energy at the meter's live P and Q. Caller holds s.mu.
func (s *Sim) integrate(m *meter, dt time.Duration) {
	// Energy: kW x hours x 1000 = Wh; keep the fractional remainder.
	m.remActDel += m.pTotal * dt.Hours() * 1000
	whole := math.Floor(m.remActDel)
	m.eActDel += int64(whole)
	m.remActDel -= whole
	m.remReactDel += m.qTotal * dt.Hours() * 1000
	whole = math.Floor(m.remReactDel)
	m.eReactDel += int64(whole)
	m.remReactDel -= whole
	m.remAppDel += math.Hypot(m.pTotal, m.qTotal) * dt.Hours() * 1000
	whole = math.Floor(m.remAppDel)
	m.eAppDel += int64(whole)
	m.remAppDel -= whole
	if m.prof == nil && m.pTotal > m.peakDmd {
		m.peakDmd = m.pTotal
	}
}

// Loss factor band: the children carry 95..97 % of the incomer, so the
// unmetered share (losses) is always 3..5 %. The factor stays inside
// lossLo..lossHi with a margin so float rounding cannot leave the band.
const (
	lossMid  = 0.96
	lossSpan = 0.0095
	lossTau  = 600.0 // seconds, how slowly the factor drifts
	lossSeed = 20261203
)

// SetIncomer makes unit the site incomer: its P and Q are derived every tick
// as sum(all other units) / f with f drifting smoothly in [0.95, 0.97], so the
// other units (its children) are always 95..97 % of it, in kW and, because the
// counters integrate the same values, in energy. A child that is offline (silent
// to the collector) still draws its real load, so the incomer still includes it;
// a collector then sees only the online children, whose sum is below 95 %.
// The incomer ignores its profile and load overrides. unit 0 or a single-unit
// simulation disables the model. Returns an error for an unsimulated unit.
func (s *Sim) SetIncomer(unit uint8) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if unit == 0 {
		s.incomer = 0
		return nil
	}
	m := s.meters[unit]
	if m == nil {
		return fmt.Errorf("incomer unit %d is not in -units", unit)
	}
	if len(s.meters) < 2 {
		return fmt.Errorf("-incomer needs at least one other unit")
	}
	s.incomer = unit
	s.lossRng = rand.New(rand.NewSource(lossSeed))
	s.lossNoise = ou{}
	s.updateIncomer(m, 0)
	s.publish(m)
	return nil
}

// lossFactor advances the smooth seeded loss factor f by dt and returns it.
func (s *Sim) lossFactor(dt time.Duration) float64 {
	x := s.lossNoise.x
	if d := dt.Seconds(); d > 0 {
		x = s.lossNoise.step(s.lossRng, d, lossTau)
	}
	return lossMid + lossSpan*x/3
}

// updateIncomer derives the incomer's live values from its children. Caller
// holds s.mu.
func (s *Sim) updateIncomer(inc *meter, dt time.Duration) {
	var sumP, sumQ float64
	for _, id := range s.order {
		if id == inc.id {
			continue
		}
		sumP += s.meters[id].pTotal
		sumQ += s.meters[id].qTotal
	}
	f := s.lossFactor(dt)
	inc.derivedKW = sumP / f
	if inc.prof != nil {
		s.stepProfile(inc, dt)
		return
	}
	inc.pTotal, inc.qTotal = sumP/f, sumQ/f
}

// publish writes the meter's current values to the register store. Caller
// holds s.mu.
func (s *Sim) publish(m *meter) {
	f := func(reg uint16, v float64) { s.srv.SetFloat32(m.id, reg, float32(v)) }
	if m.pTotal == 0 && m.qTotal == 0 { // before the first Tick
		m.pTotal, m.qTotal = m.pKW, m.qKVAR
	}
	if m.prof != nil {
		l := &m.prof.live
		ln := func(a, b float64) float64 { return llFrom(a, b) }
		f(regIA, l.i[0])
		f(regIB, l.i[1])
		f(regIC, l.i[2])
		f(regIN, 0.3+0.1*math.Abs(l.i[0]-l.i[1])/math.Max(1, l.i[0])*10)
		f(regIAvg, (l.i[0]+l.i[1]+l.i[2])/3)
		f(regVAN, l.vLN[0])
		f(regVBN, l.vLN[1])
		f(regVCN, l.vLN[2])
		f(regVLNAvg, (l.vLN[0]+l.vLN[1]+l.vLN[2])/3)
		vab, vbc, vca := ln(l.vLN[0], l.vLN[1]), ln(l.vLN[1], l.vLN[2]), ln(l.vLN[2], l.vLN[0])
		f(regVAB, vab)
		f(regVBC, vbc)
		f(regVCA, vca)
		f(regVLLAvg, (vab+vbc+vca)/3)
		f(regPA, l.p[0])
		f(regPB, l.p[1])
		f(regPC, l.p[2])
	} else {
		iv := vary(m.iA, s.Variation, s.t, m.phase+2, 45)
		vv := vary(m.vLN, s.Variation, s.t, m.phase+3, 75)
		pPh := m.pTotal / 3
		f(regIA, iv)
		f(regIB, iv*0.99)
		f(regIC, iv*1.01)
		f(regIN, 0.5)
		f(regIAvg, iv)
		f(regVAN, vv)
		f(regVBN, vv*0.998)
		f(regVCN, vv*1.002)
		f(regVLNAvg, vv)
		f(regVAB, vv*sqrt3)
		f(regVBC, vv*0.998*sqrt3)
		f(regVCA, vv*1.002*sqrt3)
		f(regVLLAvg, vv*sqrt3)
		f(regPA, pPh)
		f(regPB, pPh)
		f(regPC, pPh)
	}
	f(regPTotal, m.pTotal)
	f(regQTotal, m.qTotal)
	sApp := math.Hypot(m.pTotal, m.qTotal)
	f(regSTotal, sApp)
	pf := 1.0
	if sApp > 0 {
		pf = m.pTotal / sApp
	}
	if m.pfRaw != 0 {
		pf = m.pfRaw
	}
	f(regPF, pf)
	if m.prof != nil {
		f(regHz, m.prof.live.hz)
	} else {
		f(regHz, 50+0.02*math.Sin(2*math.Pi*s.t/120+m.phase))
	}
	s.srv.SetInt64(m.id, regEActDel, m.eActDel)
	s.srv.SetInt64(m.id, regEActRec, m.eActRec)
	s.srv.SetInt64(m.id, regEReactDel, m.eReactDel)
	s.srv.SetInt64(m.id, regEReactRec, m.eReactRec)
	s.srv.SetInt64(m.id, regEAppDel, m.eAppDel)
	s.srv.SetInt64(m.id, regEAppRec, m.eAppRec)
	s.srv.SetInt64(m.id, regEAppSum, m.eAppDel+m.eAppRec)
	s.srv.SetInt64(m.id, regEAppNet, m.eAppDel-m.eAppRec)
	s.publishThd(m)
	if m.prof != nil {
		f(regPDmdPresent, m.prof.dmd)
	} else {
		f(regPDmdPresent, m.pTotal)
	}
	f(regPDmdPeak, m.peakDmd)
}

// Plausible THD bands: voltage 1.5..4 %, current 5..25 % (current distortion
// rises with load). Each phase drifts slowly and smoothly with a per-meter and
// per-phase offset, so meters and phases differ.
const (
	thdVMid, thdVAmp = 2.75, 1.25
	thdILo, thdIHi   = 5.0, 25.0
)

// thdValue returns the voltage THD of phase ph (0..2) of m at the current
// simulated time. mid +- amp, never outside the band.
func (s *Sim) thdValue(m *meter, ph int, mid, amp, period float64) float64 {
	return mid + amp*math.Sin(2*math.Pi*s.t/period+m.phase+float64(ph)*2.1)
}

// thdCurrent returns the current THD of phase ph: 5 % at no load rising to
// about 23 % at 1.5x the nominal load, plus a +-2 % drift, inside 5..25 %.
func (s *Sim) thdCurrent(m *meter, ph int) float64 {
	lf := 0.0
	if m.pKW > 0 {
		lf = math.Min(math.Max(m.pTotal/(m.pKW*1.5), 0), 1)
	}
	v := thdILo + 16*lf + 2*math.Sin(2*math.Pi*s.t/300+m.phase+float64(ph)*2.1)
	return math.Min(math.Max(v, thdILo), thdIHi)
}

// publishThd writes the voltage and current THD registers (percent). Caller
// holds s.mu. Register 21336-21337 is left unmapped like the meter.
func (s *Sim) publishThd(m *meter) {
	f := func(reg uint16, v float64) { s.srv.SetFloat32(m.id, reg, float32(v)) }
	for ph, r := range []uint16{regThdIA, regThdIB, regThdIC} {
		f(r, s.thdCurrent(m, ph))
	}
	f(regThdIN, math.Min(s.thdCurrent(m, 0)*0.4, thdIHi))
	var ll, ln float64
	for ph, r := range []uint16{regThdVAB, regThdVBC, regThdVCA} {
		v := s.thdValue(m, ph, thdVMid, thdVAmp, 420)
		ll += v / 3
		f(r, v)
	}
	f(regThdVLL, ll)
	for ph, r := range []uint16{regThdVAN, regThdVBN, regThdVCN} {
		v := s.thdValue(m, ph, thdVMid, thdVAmp, 420)
		ln += v / 3
		f(r, v)
	}
	f(regThdVLN, ln)
}

// Result is the outcome of Apply.
type Result struct {
	Msg  string // one log line (may be multi-line for status)
	Quit bool
}

// Apply executes one interactive command line: "o <unit>", "r <unit>", "s",
// "q". Unknown or malformed commands return an error.
func (s *Sim) Apply(cmd string) (Result, error) {
	fields := strings.Fields(cmd)
	if len(fields) == 0 {
		return Result{}, fmt.Errorf("empty command")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch fields[0] {
	case "q":
		return Result{Msg: "quit requested", Quit: true}, nil
	case "s":
		return Result{Msg: s.statusLocked()}, nil
	case "alloff", "allon":
		on := fields[0] == "allon"
		for _, id := range s.order {
			s.setOnline(s.meters[id], on)
		}
		return Result{Msg: fmt.Sprintf("all %d units %s", len(s.order), map[bool]string{true: "online", false: "offline (silent)"}[on])}, nil
	case "load":
		return s.applyLoad(fields)
	case "on", "off", "o", "r", "pf", "gap":
		want := 2
		if fields[0] == "pf" || fields[0] == "gap" {
			want = 3
		}
		if len(fields) != want {
			return Result{}, fmt.Errorf("usage: %s <unit>", fields[0])
		}
		n, err := strconv.Atoi(fields[1])
		if err != nil || n < 0 || n > 255 {
			return Result{}, fmt.Errorf("bad unit %q", fields[1])
		}
		m := s.meters[uint8(n)]
		if m == nil {
			return Result{}, fmt.Errorf("unit %d not simulated", n)
		}
		switch fields[0] {
		case "o":
			s.setOnline(m, !m.online)
			return Result{Msg: unitState(m)}, nil
		case "on", "off":
			s.setOnline(m, fields[0] == "on")
			return Result{Msg: unitState(m)}, nil
		case "pf":
			switch fields[2] {
			case "lead":
				m.pfRaw = pfRawLead
			case "lag":
				m.pfRaw = pfRawLag
			case "auto":
				m.pfRaw = 0
			default:
				return Result{}, fmt.Errorf("usage: pf <unit> lead|lag")
			}
			s.publish(m)
			return Result{Msg: fmt.Sprintf("unit %d pf %s (raw %.2f)", m.id, fields[2], m.pfRaw)}, nil
		case "gap":
			switch fields[2] {
			case "on":
				if !m.gap {
					s.srv.RejectRange(m.id, 3034, 3035)
					s.srv.RejectRange(m.id, 3094, 3109)
				}
				m.gap = true
			case "off":
				s.srv.ClearRejects(m.id)
				m.gap = false
			default:
				return Result{}, fmt.Errorf("usage: gap <unit> on|off")
			}
			return Result{Msg: fmt.Sprintf("unit %d gap %s", m.id, fields[2])}, nil
		}
		m.eActDel, m.eActRec, m.eReactDel, m.eReactRec, m.eAppDel, m.eAppRec = 0, 0, 0, 0, 0, 0
		m.remActDel, m.remReactDel, m.remAppDel = 0, 0, 0
		s.publish(m)
		return Result{Msg: fmt.Sprintf("unit %d energy counters reset to 0", m.id)}, nil
	}
	return Result{}, fmt.Errorf("unknown command %q (o|on|off|r <unit>, pf <unit> lead|lag, gap <unit> on|off, load <unit> <kW>|auto, alloff, allon, s, q)", fields[0])
}

// Raw PF register values: lag 0.92 gives pf_total 0.92; lead 1.05 gives
// pf_total 0.95 with pf_total_lead 1 (soak doc section 6.6).
const (
	pfRawLag  = 0.92
	pfRawLead = 1.05
)

// setOnline switches a unit between Normal and Silent. Caller holds s.mu.
func (s *Sim) setOnline(m *meter, on bool) {
	m.online = on
	if on {
		s.srv.SetUnitMode(m.id, simserver.Normal)
	} else {
		s.srv.SetUnitMode(m.id, simserver.Silent)
	}
}

func unitState(m *meter) string {
	if m.online {
		return fmt.Sprintf("unit %d online", m.id)
	}
	return fmt.Sprintf("unit %d offline (silent)", m.id)
}

// Status returns the per-unit status text.
func (s *Sim) Status() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.statusLocked()
}

func (s *Sim) statusLocked() string {
	var b strings.Builder
	for i, id := range s.order {
		m := s.meters[id]
		if i > 0 {
			b.WriteByte('\n')
		}
		st := "online"
		if !m.online {
			st = "offline"
		}
		fmt.Fprintf(&b, "unit %d %s p_total=%.3f kW e_act_del=%d Wh pf_raw=%.2f gap=%t", m.id, st, m.pTotal, m.eActDel, m.pfRaw, m.gap)
		if m.prof != nil {
			fmt.Fprintf(&b, " shape=%s", m.prof.p.Shape)
		}
		if m.override != nil {
			fmt.Fprintf(&b, " load=override(%.3f kW)", *m.override)
		}
	}
	return b.String()
}

// EActDel returns the e_act_del counter (Wh) of unit, for tests.
func (s *Sim) EActDel(unit uint8) (int64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.meters[unit]
	if m == nil {
		return 0, false
	}
	return m.eActDel, true
}

// Online reports whether unit is online.
func (s *Sim) Online(unit uint8) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := s.meters[unit]
	return m != nil && m.online
}

// applyLoad handles "load <unit> <kW>|auto". Caller holds s.mu.
func (s *Sim) applyLoad(fields []string) (Result, error) {
	if len(fields) != 3 {
		return Result{}, fmt.Errorf("usage: load <unit> <kW>|auto")
	}
	n, err := strconv.Atoi(fields[1])
	if err != nil || n < 0 || n > 255 {
		return Result{}, fmt.Errorf("bad unit %q", fields[1])
	}
	m := s.meters[uint8(n)]
	if m == nil {
		return Result{}, fmt.Errorf("unit %d not simulated", n)
	}
	if m.id == s.incomer {
		return Result{}, fmt.Errorf("unit %d is the incomer: its load is derived from the other units", m.id)
	}
	if fields[2] == "auto" {
		m.override = nil
		s.refresh(m)
		return Result{Msg: fmt.Sprintf("unit %d load auto", m.id)}, nil
	}
	kw, err := strconv.ParseFloat(fields[2], 64)
	if err != nil || math.IsNaN(kw) || math.IsInf(kw, 0) || kw < 0 || kw > 100000 {
		return Result{}, fmt.Errorf("bad load %q (want kW 0..100000 or auto)", fields[2])
	}
	m.override = &kw
	s.refresh(m)
	return Result{Msg: fmt.Sprintf("unit %d load override %.3f kW", m.id, kw)}, nil
}

// refresh recomputes the live values of m immediately (no time passes, no
// energy is integrated) and publishes them. Caller holds s.mu.
func (s *Sim) refresh(m *meter) {
	if m.prof != nil {
		s.stepProfile(m, 0)
	} else {
		kw, kvar := m.pKW, m.qKVAR
		if m.override != nil && m.pKW > 0 {
			kw, kvar = *m.override, m.qKVAR**m.override/m.pKW
		}
		m.pTotal, m.qTotal = kw, kvar
	}
	s.publish(m)
	if inc := s.meters[s.incomer]; inc != nil && inc != m {
		s.updateIncomer(inc, 0)
		s.publish(inc)
	}
}
