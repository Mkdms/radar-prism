package main

import (
	"context"
	"fmt"
	"math"
	"net"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Latency probes: how long a TCP connection to a few chosen addresses takes
// to open. The targets are set on this machine only (PRISM_PING or -ping).
// The panel cannot add or change them, so it can never make a server connect
// anywhere.

const (
	maxPingTargets = 4
	pingEvery      = 15 * time.Second
	pingTimeout    = 3 * time.Second
)

type pingTarget struct {
	name string
	addr string
}

// pingResult is one target's latest probe. Ms is -1 when it got no answer.
type pingResult struct {
	Name string  `json:"n"`
	Ms   float64 `json:"ms"`
}

// parsePingTargets reads "name=host:port,name=host:port".
func parsePingTargets(raw string) ([]pingTarget, error) {
	var out []pingTarget
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		name, addr, ok := strings.Cut(part, "=")
		name, addr = strings.TrimSpace(name), strings.TrimSpace(addr)
		if !ok || name == "" || addr == "" {
			return nil, fmt.Errorf("ping target %q: want name=host:port", part)
		}
		if utf8.RuneCountInString(name) > 24 {
			return nil, fmt.Errorf("ping target name %q is longer than 24 characters", name)
		}
		if _, _, err := net.SplitHostPort(addr); err != nil {
			return nil, fmt.Errorf("ping target %q: %v", part, err)
		}
		for _, t := range out {
			if t.name == name {
				return nil, fmt.Errorf("ping target name %q is used twice", name)
			}
		}
		out = append(out, pingTarget{name: name, addr: addr})
	}
	if len(out) > maxPingTargets {
		return nil, fmt.Errorf("%d ping targets given, at most %d are allowed", len(out), maxPingTargets)
	}
	return out, nil
}

// pinger probes its targets in the background and remembers the last round.
type pinger struct {
	targets []pingTarget

	mu      sync.Mutex
	results []pingResult
}

// run probes until ctx ends. It returns at once when there are no targets.
func (p *pinger) run(ctx context.Context) {
	if len(p.targets) == 0 {
		return
	}
	tick := time.NewTicker(pingEvery)
	defer tick.Stop()
	for {
		p.round(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// round probes every target once, all at the same time.
func (p *pinger) round(ctx context.Context) {
	results := make([]pingResult, len(p.targets))
	var wg sync.WaitGroup
	for i, t := range p.targets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i] = pingResult{Name: t.name, Ms: probe(ctx, t.addr)}
		}()
	}
	wg.Wait()
	p.mu.Lock()
	p.results = results
	p.mu.Unlock()
}

// latest returns the last finished round, or nil before the first one.
func (p *pinger) latest() []pingResult {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.results
}

// probe times a TCP handshake in milliseconds, or returns -1. The name is
// looked up first so that DNS is not part of the figure.
func probe(ctx context.Context, addr string) float64 {
	ctx, cancel := context.WithTimeout(ctx, 2*pingTimeout)
	defer cancel()
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return -1
	}
	ips, err := net.DefaultResolver.LookupHost(ctx, host)
	if err != nil || len(ips) == 0 {
		return -1
	}
	dialer := net.Dialer{Timeout: pingTimeout}
	start := time.Now()
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(ips[0], port))
	if err != nil {
		return -1
	}
	elapsed := time.Since(start)
	conn.Close()
	return math.Round(float64(elapsed.Microseconds())/100) / 10
}
