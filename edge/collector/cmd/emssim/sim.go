package main

import (
	"fmt"
	"math"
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
	remActDel            float64
	remReactDel          float64
	peakDmd              float64
}

// Sim is the simulation state. It drives a simserver instance and is safe for
// concurrent use (Tick from the ticker goroutine, Apply from stdin).
type Sim struct {
	mu sync.Mutex
	// Variation is the relative amplitude of the sine variation (0 disables).
	Variation float64

	srv    *simserver.Server
	meters map[uint8]*meter
	order  []uint8
	t      float64 // simulated seconds since start
}

// offsetIndex maps a unit ID to a small per-meter offset: id-10 folded into
// 0..7 so units 10..13 give 0..3 and odd IDs stay plausible.
func offsetIndex(id uint8) int {
	return ((int(id)-10)%8 + 8) % 8
}

// NewSim creates the meters, loads the PM5500 defaults into srv and seeds
// per-unit values so meters differ.
func NewSim(srv *simserver.Server, units []uint8) *Sim {
	s := &Sim{Variation: variationAmp, srv: srv, meters: map[uint8]*meter{}}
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
	for _, id := range s.order {
		m := s.meters[id]
		m.pTotal = vary(m.pKW, s.Variation, s.t, m.phase, 60)
		m.qTotal = vary(m.qKVAR, s.Variation, s.t, m.phase+1, 90)

		// Energy: kW x hours x 1000 = Wh; keep the fractional remainder.
		m.remActDel += m.pTotal * dt.Hours() * 1000
		whole := math.Floor(m.remActDel)
		m.eActDel += int64(whole)
		m.remActDel -= whole
		m.remReactDel += m.qTotal * dt.Hours() * 1000
		whole = math.Floor(m.remReactDel)
		m.eReactDel += int64(whole)
		m.remReactDel -= whole

		if m.pTotal > m.peakDmd {
			m.peakDmd = m.pTotal
		}
		s.publish(m)
	}
}

// publish writes the meter's current values to the register store. Caller
// holds s.mu.
func (s *Sim) publish(m *meter) {
	f := func(reg uint16, v float64) { s.srv.SetFloat32(m.id, reg, float32(v)) }
	if m.pTotal == 0 && m.qTotal == 0 { // before the first Tick
		m.pTotal, m.qTotal = m.pKW, m.qKVAR
	}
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
	f(regHz, 50+0.02*math.Sin(2*math.Pi*s.t/120+m.phase))
	s.srv.SetInt64(m.id, regEActDel, m.eActDel)
	s.srv.SetInt64(m.id, regEActRec, m.eActRec)
	s.srv.SetInt64(m.id, regEReactDel, m.eReactDel)
	s.srv.SetInt64(m.id, regEReactRec, m.eReactRec)
	f(regPDmdPresent, m.pTotal)
	f(regPDmdPeak, m.peakDmd)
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
		m.eActDel, m.eActRec, m.eReactDel, m.eReactRec = 0, 0, 0, 0
		m.remActDel, m.remReactDel = 0, 0
		s.publish(m)
		return Result{Msg: fmt.Sprintf("unit %d energy counters reset to 0", m.id)}, nil
	}
	return Result{}, fmt.Errorf("unknown command %q (o|on|off|r <unit>, pf <unit> lead|lag, gap <unit> on|off, alloff, allon, s, q)", fields[0])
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
