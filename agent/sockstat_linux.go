package main

import (
	"os"
	"strconv"
	"strings"
)

// sockCounts reads the kernel's in-use socket counters, which costs two small
// file reads instead of walking every process's file descriptors.
func sockCounts() (tcp, udp int) {
	for _, f := range []string{"/proc/net/sockstat", "/proc/net/sockstat6"} {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 3 || fields[1] != "inuse" {
				continue
			}
			n, _ := strconv.Atoi(fields[2])
			switch fields[0] {
			case "TCP:", "TCP6:":
				tcp += n
			case "UDP:", "UDP6:":
				udp += n
			}
		}
	}
	return tcp, udp
}
