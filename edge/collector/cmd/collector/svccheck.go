package main

// collectorServiceRunning reports whether the installed collector service is
// running. It only asks for the service state, with the least rights the
// operating system offers, so it also works from a normal (non-administrator)
// terminal. Tests replace it.
var collectorServiceRunning = func() (bool, error) { return queryServiceRunning(serviceName) }
