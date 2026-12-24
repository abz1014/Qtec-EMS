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

type fakeService struct {
	service.Service
	runs   int
	runErr error
}

func (f *fakeService) Run() error { f.runs++; return f.runErr }

// stubRun replaces the interactive check and the service manager for one test.
func stubRun(t *testing.T, isInteractive bool, run func(string, svc.Handler) error) {
	t.Helper()
	realInteractive, realRun := interactive, runService
	t.Cleanup(func() { interactive, runService = realInteractive, realRun })
	interactive = func() bool { return isInteractive }
	runService = run
}

func TestRunInteractiveUsesTheLibrary(t *testing.T) {
	stubRun(t, true, func(string, svc.Handler) error {
		t.Error("the service manager must not be used in a console")
		return nil
	})
	boom := errors.New("boom")
	s := &fakeService{runErr: boom}
	assert.ErrorIs(t, Run(s, "Some", &fakeProgram{}, time.Second), boom)
	assert.Equal(t, 1, s.runs)
}

func TestRunAsServiceConnectsToTheServiceManager(t *testing.T) {
	managerErr, startErr := errors.New("manager"), errors.New("start")
	for name, c := range map[string]struct {
		prg        *fakeProgram
		runErr     error
		want       error
		wantStarts int
	}{
		"clean":                         {prg: &fakeProgram{}, wantStarts: 1},
		"manager error":                 {prg: &fakeProgram{}, runErr: managerErr, want: managerErr, wantStarts: 1},
		"start error wins over manager": {prg: &fakeProgram{startErr: startErr}, runErr: managerErr, want: startErr, wantStarts: 1},
		"stop error":                    {prg: &fakeProgram{stopErr: startErr}, want: startErr, wantStarts: 1},
	} {
		var connected string
		stubRun(t, false, func(service string, h svc.Handler) error {
			connected = service
			r := make(chan svc.ChangeRequest, 1)
			r <- svc.ChangeRequest{Cmd: svc.PreShutdown}
			h.Execute(nil, r, make(chan svc.Status, 16))
			return c.runErr
		})
		s := &fakeService{}
		err := Run(s, "Some", c.prg, time.Second)
		assert.ErrorIs(t, err, c.want, name)
		assert.Equal(t, "Some", connected, name)
		assert.Zero(t, s.runs, name)
		assert.Equal(t, c.wantStarts, c.prg.starts, name)
	}
}
