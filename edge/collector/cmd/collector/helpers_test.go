package main

import "os"

func readFile(p string) (string, error) {
	b, err := os.ReadFile(p)
	return string(b), err
}

// The real check asks the service manager about the installed collector
// service. Tests never do that: they fake the answer.
func init() {
	collectorServiceRunning = func() (bool, error) { return false, nil }
}
