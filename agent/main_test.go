package main

import (
	"context"
	"net/http"
	"net/http/httptest"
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
