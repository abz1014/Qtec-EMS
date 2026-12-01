// Package simserver is a minimal Modbus TCP test server built on
// simonvetter/modbus server mode. It is a test helper (not for production):
// per-unit register maps addressed with 1-based register numbers, request
// recording, in-flight tracking and simple fault injection.
//
// Behaviour notes:
//   - Requests carry zero-based wire addresses; the server stores registers by
//     1-based register number and converts (reg = wire + 1).
//   - Holding (FC3) and input (FC4) reads share one register store.
//   - A unit becomes "known" once any Set*/RejectRange/SetUnitMode/Load call
//     names it. Requests for an unknown unit get exception 0x0B (gateway target
//     failed to respond), like a gateway with an absent device.
//   - Registers never set on a known unit read as 0 (use RejectRange to make
//     address ranges answer exception 02).
//   - Write function codes are never executed: they are counted
//     (WriteAttempts), recorded and answered with exception 01.
//   - Request.FC for writes is approximated from the library callback: 6/16
//     (holding, qty 1 / qty >1) and 5/15 (coils).
package simserver

import (
	"fmt"
	"io"
	"log"
	"net"
	"sort"
	"sync"
	"time"

	"github.com/simonvetter/modbus"
)

// Mode selects how a unit answers.
type Mode int

const (
	// Normal serves the register store.
	Normal Mode = iota
	// Silent never answers in useful time: the handler blocks (default 10 s,
	// see SetSilentDuration) so the client times out.
	Silent
	// GatewayFail answers exception 0x0B.
	GatewayFail
)

// Request is one recorded request.
type Request struct {
	FC   uint8
	Unit uint8
	Addr uint16 // first register, 1-based (wire address + 1)
	Qty  uint16
	Time time.Time
}

type unitState struct {
	regs     map[uint16]uint16 // keyed by 1-based register number
	rejected [][2]uint16       // inclusive 1-based ranges
	mode     Mode
}

// Server is a running simulator.
type Server struct {
	addr string
	ms   *modbus.ModbusServer
	stop chan struct{}

	mu            sync.Mutex
	units         map[uint8]*unitState
	delay         time.Duration
	silentFor     time.Duration
	reqs          []Request
	inFlight      int
	maxInFlight   int
	writeAttempts int
	stopped       bool
}

// Start listens on addr (e.g. "127.0.0.1:0" for any free port). The library
// cannot report the port it bound, so a ":0" port is resolved first by
// opening and closing a listener (a tiny race window, acceptable in tests).
func Start(addr string) (*Server, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("simserver: bad address %q: %w", addr, err)
	}
	if port == "0" {
		l, err := net.Listen("tcp", net.JoinHostPort(host, "0"))
		if err != nil {
			return nil, fmt.Errorf("simserver: pick port: %w", err)
		}
		addr = l.Addr().String()
		_ = l.Close()
	}
	s := &Server{
		addr:      addr,
		stop:      make(chan struct{}),
		units:     map[uint8]*unitState{},
		silentFor: 10 * time.Second,
	}
	ms, err := modbus.NewServer(&modbus.ServerConfiguration{
		URL:        "tcp://" + addr,
		MaxClients: 64,
		Logger:     log.New(io.Discard, "", 0),
	}, s)
	if err != nil {
		return nil, fmt.Errorf("simserver: %w", err)
	}
	if err := ms.Start(); err != nil {
		return nil, fmt.Errorf("simserver: listen %s: %w", addr, err)
	}
	s.ms = ms
	return s, nil
}

// Addr returns the bound "host:port".
func (s *Server) Addr() string { return s.addr }

// Stop closes the listener and all client connections and releases blocked
// handlers. Idempotent.
func (s *Server) Stop() {
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	s.stopped = true
	close(s.stop)
	s.mu.Unlock()
	_ = s.ms.Stop()
}

func (s *Server) unit(u uint8) *unitState {
	st := s.units[u]
	if st == nil {
		st = &unitState{regs: map[uint16]uint16{}}
		s.units[u] = st
	}
	return st
}

// SetRaw stores words starting at 1-based register reg.
func (s *Server) SetRaw(unit uint8, reg uint16, words ...uint16) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.unit(unit)
	for i, w := range words {
		st.regs[reg+uint16(i)] = w
	}
}

// SetFloat32 stores v as two big-endian words (ABCD) at reg, reg+1.
func (s *Server) SetFloat32(unit uint8, reg uint16, v float32) {
	b := float32bits(v)
	s.SetRaw(unit, reg, uint16(b>>16), uint16(b))
}

// SetInt64 stores v as four big-endian words at reg..reg+3.
func (s *Server) SetInt64(unit uint8, reg uint16, v int64) {
	u := uint64(v)
	s.SetRaw(unit, reg, uint16(u>>48), uint16(u>>32), uint16(u>>16), uint16(u))
}

// RejectRange makes any request overlapping registers from..to (1-based,
// inclusive) answer exception 02.
func (s *Server) RejectRange(unit uint8, from, to uint16) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.unit(unit)
	st.rejected = append(st.rejected, [2]uint16{from, to})
}

// ClearRejects removes all RejectRange entries of a unit.
func (s *Server) ClearRejects(unit uint8) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.unit(unit).rejected = nil
}

// SetUnitMode sets the fault mode of a unit.
func (s *Server) SetUnitMode(unit uint8, m Mode) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.unit(unit).mode = m
}

// SetDelay makes every request sleep d before being handled.
func (s *Server) SetDelay(d time.Duration) {
	s.mu.Lock()
	s.delay = d
	s.mu.Unlock()
}

// SetSilentDuration sets how long a Silent unit blocks (default 10 s).
func (s *Server) SetSilentDuration(d time.Duration) {
	s.mu.Lock()
	s.silentFor = d
	s.mu.Unlock()
}

// Requests returns a copy of all recorded requests, oldest first.
func (s *Server) Requests() []Request {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Request(nil), s.reqs...)
}

// ResetRequests clears the request log (MaxInFlight is not reset).
func (s *Server) ResetRequests() {
	s.mu.Lock()
	s.reqs = nil
	s.mu.Unlock()
}

// MaxInFlight is the peak number of simultaneously handled requests.
func (s *Server) MaxInFlight() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.maxInFlight
}

// WriteAttempts counts every write-type request received (never executed).
func (s *Server) WriteAttempts() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writeAttempts
}

// Units returns the known unit IDs, sorted.
func (s *Server) Units() []uint8 {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []uint8
	for u := range s.units {
		out = append(out, u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// begin records the request and tracks in-flight; the returned func ends it.
func (s *Server) begin(r Request, write bool) func() {
	s.mu.Lock()
	r.Time = time.Now()
	s.reqs = append(s.reqs, r)
	if write {
		s.writeAttempts++
	}
	s.inFlight++
	if s.inFlight > s.maxInFlight {
		s.maxInFlight = s.inFlight
	}
	delay := s.delay
	s.mu.Unlock()
	if delay > 0 {
		s.sleep(delay)
	}
	return func() {
		s.mu.Lock()
		s.inFlight--
		s.mu.Unlock()
	}
}

// sleep waits d or until Stop.
func (s *Server) sleep(d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
	case <-s.stop:
	}
}

func (s *Server) readRegs(fc uint8, unit uint8, wire, qty uint16) ([]uint16, error) {
	done := s.begin(Request{FC: fc, Unit: unit, Addr: wire + 1, Qty: qty}, false)
	defer done()

	s.mu.Lock()
	st := s.units[unit]
	if st == nil {
		s.mu.Unlock()
		return nil, modbus.ErrGWTargetFailedToRespond
	}
	mode, silentFor := st.mode, s.silentFor
	s.mu.Unlock()

	switch mode {
	case Silent:
		s.sleep(silentFor)
		return nil, modbus.ErrServerDeviceFailure
	case GatewayFail:
		return nil, modbus.ErrGWTargetFailedToRespond
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	first, last := uint32(wire)+1, uint32(wire)+uint32(qty)
	for _, r := range st.rejected {
		if first <= uint32(r[1]) && uint32(r[0]) <= last {
			return nil, modbus.ErrIllegalDataAddress
		}
	}
	out := make([]uint16, qty)
	for i := range out {
		out[i] = st.regs[wire+1+uint16(i)]
	}
	return out, nil
}

// HandleHoldingRegisters implements modbus.RequestHandler.
func (s *Server) HandleHoldingRegisters(req *modbus.HoldingRegistersRequest) ([]uint16, error) {
	if req.IsWrite {
		fc := uint8(6)
		if req.Quantity > 1 {
			fc = 16
		}
		s.begin(Request{FC: fc, Unit: req.UnitId, Addr: req.Addr + 1, Qty: req.Quantity}, true)()
		return nil, modbus.ErrIllegalFunction
	}
	return s.readRegs(3, req.UnitId, req.Addr, req.Quantity)
}

// HandleInputRegisters implements modbus.RequestHandler.
func (s *Server) HandleInputRegisters(req *modbus.InputRegistersRequest) ([]uint16, error) {
	return s.readRegs(4, req.UnitId, req.Addr, req.Quantity)
}

// HandleCoils implements modbus.RequestHandler (reads empty, writes refused).
func (s *Server) HandleCoils(req *modbus.CoilsRequest) ([]bool, error) {
	fc := uint8(1)
	if req.IsWrite {
		fc = 5
		if req.Quantity > 1 {
			fc = 15
		}
	}
	s.begin(Request{FC: fc, Unit: req.UnitId, Addr: req.Addr + 1, Qty: req.Quantity}, req.IsWrite)()
	return nil, modbus.ErrIllegalFunction
}

// HandleDiscreteInputs implements modbus.RequestHandler.
func (s *Server) HandleDiscreteInputs(req *modbus.DiscreteInputsRequest) ([]bool, error) {
	s.begin(Request{FC: 2, Unit: req.UnitId, Addr: req.Addr + 1, Qty: req.Quantity}, false)()
	return nil, modbus.ErrIllegalFunction
}
