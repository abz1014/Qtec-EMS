// Package winsvc adds the Windows pre-shutdown notice to a kardianos service
// (answer 166, plan item F-14).
//
// kardianos/service v1.3.0 accepts only Stop and Shutdown. A service that
// accepts pre-shutdown is told before the normal shutdown notices, while the
// database is still running, and Windows waits longer for it (up to the limit
// set with SetPreshutdownTimeout). Install, uninstall, start, stop and status
// stay with kardianos; only the run loop under the service manager is here.
package winsvc
