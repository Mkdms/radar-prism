package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A panel that answers with a redirect must not be able to send the agent
// anywhere else: not to another site, and not to an address inside the
// server's own network.
func TestSessionRefusesRedirects(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		elsewhere.Add(1)
	}))
	defer other.Close()
	panel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/anything", http.StatusFound)
	}))
	defer panel.Close()

	wsURL, err := endpoint(panel.URL)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := session(ctx, config{wsURL: wsURL, token: "test", interval: time.Second}, &pinger{}); err == nil {
		t.Fatal("a redirect was taken for a working connection")
	}
	if n := elsewhere.Load(); n != 0 {
		t.Fatalf("the agent followed the redirect: %d request(s) reached the other address", n)
	}
}

// The token only ever leaves the machine encrypted, and only to the panel's own agent address.
func TestEndpoint(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"https://prism.example.com", "wss://prism.example.com/agent/ws"},
		{"https://prism.example.com/some/path?x=1#y", "wss://prism.example.com/agent/ws"},
		{"https://user:secret@prism.example.com", "wss://prism.example.com/agent/ws"},
		{"http://127.0.0.1:8787", "ws://127.0.0.1:8787/agent/ws"},
		{"http://localhost:8787", "ws://localhost:8787/agent/ws"},
		{"http://prism.example.com", ""},
		{"ws://10.0.0.5:8787", ""},
		{"ftp://prism.example.com", ""},
		{"prism.example.com", ""},
		{"", ""},
	} {
		got, err := endpoint(c.in)
		if c.want == "" {
			if err == nil {
				t.Errorf("endpoint(%q) = %q, want it refused", c.in, got)
			}
			continue
		}
		if err != nil || got != c.want {
			t.Errorf("endpoint(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
}

// The time between reports is the one setting that decides what a server costs the panel.
func TestParseInterval(t *testing.T) {
	for _, c := range []struct {
		in   string
		want time.Duration
	}{
		{"2s", 2 * time.Second},
		{" 5s\n", 5 * time.Second},
		{"1m", time.Minute},
		{"1500ms", 1500 * time.Millisecond},
		{"5", 0},
		{"500ms", 0},
		{"2m", 0},
		{"", 0},
		{"fast", 0},
	} {
		got, err := parseInterval(c.in)
		if c.want == 0 {
			if err == nil {
				t.Errorf("parseInterval(%q) = %s, want it refused", c.in, got)
			}
			continue
		}
		if err != nil || got != c.want {
			t.Errorf("parseInterval(%q) = %s, %v; want %s", c.in, got, err, c.want)
		}
	}
}

// The panel may suggest how often to report, and nothing else. A value outside the
// agent's own limits, or anything that is not a plain number of seconds, is ignored.
func TestPanelInterval(t *testing.T) {
	for _, c := range []struct {
		header string
		want   time.Duration
	}{
		{"5", 5 * time.Second},
		{" 60 ", time.Minute},
		{"1", time.Second},
		{"0", 0},
		{"61", 0},
		{"-5", 0},
		{"5s", 0},
		{"2.5", 0},
		{"99999999999999999999", 0},
		{"", 0},
	} {
		h := http.Header{}
		if c.header != "" {
			h.Set(intervalHeader, c.header)
		}
		got, ok := panelInterval(h)
		if ok != (c.want != 0) || got != c.want {
			t.Errorf("panelInterval(%q) = %s, %v; want %s", c.header, got, ok, c.want)
		}
	}
}

func TestWholeDisk(t *testing.T) {
	for name, want := range map[string]bool{
		"sda": true, "sdb": true, "sdaa": true, "vda": true, "xvda": true, "hda": true,
		"nvme0n1": true, "nvme1n2": true, "mmcblk0": true,
		// Partitions.
		"sda1": false, "vda2": false, "xvda1": false, "nvme0n1p1": false, "mmcblk0p2": false, "mmcblk0boot0": false,
		// Stacked on disks, or no disk at all.
		"dm-0": false, "md0": false, "md127": false, "loop0": false, "ram0": false, "zram0": false, "sr0": false, "fd0": false, "nbd0": false,
		"": false,
	} {
		if got := wholeDisk(name); got != want {
			t.Errorf("wholeDisk(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestPerSecond(t *testing.T) {
	for _, c := range []struct {
		before, after uint64
		dt, want      float64
	}{
		{100, 300, 2, 100},
		{100, 100, 2, 0},
		// A counter that went backwards, and a reading taken at the same instant, give no rate.
		{300, 100, 2, 0},
		{100, 300, 0, 0},
	} {
		if got := perSecond(c.before, c.after, c.dt); got != c.want {
			t.Errorf("perSecond(%d, %d, %v) = %v, want %v", c.before, c.after, c.dt, got, c.want)
		}
	}
}

// What is sent says nothing of disks where there are none to read, and always says the packet rates.
func TestSampleShape(t *testing.T) {
	bare, _ := json.Marshal(sampleMsg{Type: "sample"})
	if s := string(bare); strings.Contains(s, `"disk"`) || !strings.Contains(s, `"rxPackets":0`) || !strings.Contains(s, `"txPackets":0`) {
		t.Errorf("a sample without disks: %s", s)
	}
	with, _ := json.Marshal(sampleMsg{Type: "sample", Disk: &diskRates{Read: 4096, WriteOps: 2.5}})
	if s := string(with); !strings.Contains(s, `"disk":{"read":4096,"write":0,"readOps":0,"writeOps":2.5}`) {
		t.Errorf("a sample with disks: %s", s)
	}
}
