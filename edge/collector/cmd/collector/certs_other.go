//go:build !windows

package main

// The certificates folder is a Windows install item (owner answer 118).
func certsDir() string { return "" }

func ensureCertsDir(string, bool) error { return nil }
