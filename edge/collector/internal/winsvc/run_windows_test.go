package winsvc

import (
	"errors"
	"testing"
	"time"

	"github.com/kardianos/service"
	"github.com/stretchr/testify/assert"
	"golang.org/x/sys/windows/svc"
)

type fakeProgram struct {
	starts, stops     int
	startErr, stopErr error
}

func (f *fakeProgram) Start(service.Service) error { f.starts++; return f.startErr }
func (f *fakeProgram) Stop(service.Service) error  { f.stops++; return f.stopErr }

// execute sends the notices to the handler and returns what it reported. No
// service is installed or touched.
func execute(prg service.Interface, cmds ...svc.Cmd) (states []svc.Status, specific bool, code uint32, h *handler) {
	h = NewHandler(nil, prg, 8*time.Second).(*handler)
	r := make(chan svc.ChangeRequest, len(cmds))
	for _, c := range cmds {
		r <- svc.ChangeRequest{Cmd: c, CurrentStatus: svc.Status{State: svc.Running, Accepts: accepted}}
	}
	close(r)
	changes := make(chan svc.Status, 16)
	specific, code = h.Execute(nil, r, changes)
	close(changes)
	for s := range changes {
		states = append(states, s)
	}
	return states, specific, code, h
}

func TestPreShutdownStopsLikeStopAndShutdown(t *testing.T) {
	want := []svc.Status{
		{State: svc.StartPending},
		{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown | svc.AcceptPreShutdown},
		{State: svc.StopPending, CheckPoint: 1, WaitHint: 13000},
	}
	for name, cmd := range map[string]svc.Cmd{"stop": svc.Stop, "shutdown": svc.Shutdown, "pre-shutdown": svc.PreShutdown} {
		p := &fakeProgram{}
		states, specific, code, h := execute(p, cmd)
		assert.Equal(t, want, states, name)
		assert.False(t, specific, name)
		assert.Zero(t, code, name)
		assert.Equal(t, 1, p.stops, name)
		assert.NoError(t, h.err(), name)
	}
}

func TestStopAfterPreShutdownDoesNothing(t *testing.T) {
	p := &fakeProgram{}
	_, _, code, _ := execute(p, svc.PreShutdown, svc.Stop, svc.Shutdown)
	assert.Zero(t, code)
	assert.Equal(t, 1, p.stops)
}

func TestOtherNoticesDoNotStop(t *testing.T) {
	p := &fakeProgram{}
	states, _, _, _ := execute(p, svc.Interrogate, svc.Pause)
	assert.Zero(t, p.stops)
	assert.Equal(t, svc.Running, states[len(states)-1].State, "interrogate reports the current status")
}

func TestStartAndStopErrors(t *testing.T) {
	boom := errors.New("boom")
	_, specific, code, h := execute(&fakeProgram{startErr: boom})
	assert.True(t, specific)
	assert.EqualValues(t, 1, code)
	assert.ErrorIs(t, h.err(), boom)

	_, specific, code, h = execute(&fakeProgram{stopErr: boom}, svc.PreShutdown)
	assert.True(t, specific)
	assert.EqualValues(t, 2, code)
	assert.ErrorIs(t, h.err(), boom)
}
