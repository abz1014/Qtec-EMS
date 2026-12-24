package winsvc

import (
	"sync"
	"time"

	"github.com/kardianos/service"
	"golang.org/x/sys/windows/svc"
)

const accepted = svc.AcceptStop | svc.AcceptShutdown | svc.AcceptPreShutdown

// interactive and runService are variables so that tests can take both
// branches of Run without a service.
var (
	interactive = service.Interactive
	runService  = svc.Run
)

// Run runs prg as the service name until it is told to stop. In an interactive
// session (Ctrl+C) it is s.Run(); under the Windows service manager it also
// accepts the pre-shutdown notice. stopWait is how long prg.Stop may take and
// is only reported to Windows as the wait hint.
func Run(s service.Service, name string, prg service.Interface, stopWait time.Duration) error {
	if interactive() {
		return s.Run()
	}
	h := &handler{svc: s, prg: prg, stopWait: stopWait}
	runErr := runService(name, h)
	if err := h.err(); err != nil {
		return err
	}
	return runErr
}

// NewHandler returns the service manager handler that Run uses, so tests can
// send it notices without installing a service.
func NewHandler(s service.Service, prg service.Interface, stopWait time.Duration) svc.Handler {
	return &handler{svc: s, prg: prg, stopWait: stopWait}
}

type handler struct {
	svc      service.Service
	prg      service.Interface
	stopWait time.Duration

	mu      sync.Mutex
	failure error // the error of Start or Stop, returned by Run
}

func (h *handler) err() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.failure
}

func (h *handler) fail(err error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.failure = err
}

// Execute implements svc.Handler. It behaves like the kardianos handler (same
// states and exit codes); Stop, Shutdown and PreShutdown all use prg.Stop, once.
func (h *handler) Execute(_ []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	if err := h.prg.Start(h.svc); err != nil {
		h.fail(err)
		return true, 1
	}
	changes <- svc.Status{State: svc.Running, Accepts: accepted}
	for c := range r {
		switch c.Cmd {
		case svc.Interrogate:
			changes <- c.CurrentStatus
		case svc.Stop, svc.Shutdown, svc.PreShutdown:
			changes <- svc.Status{State: svc.StopPending, CheckPoint: 1,
				WaitHint: uint32((h.stopWait + 5*time.Second).Milliseconds())}
			if err := h.prg.Stop(h.svc); err != nil {
				h.fail(err)
				return true, 2
			}
			return false, 0
		}
	}
	return false, 0
}
