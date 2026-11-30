//go:build !linux

package main

// sockCounts is only implemented for Linux, which is what the servers run.
func sockCounts() (tcp, udp int) { return 0, 0 }
