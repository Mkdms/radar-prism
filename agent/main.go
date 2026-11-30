// prism-agent reports this machine's metrics to the panel over a WebSocket.
// It is report-only: it never executes anything the panel sends.
package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

var version = "dev"

const (
	minInterval = time.Second
	maxInterval = time.Minute
	maxBackoff  = time.Minute
)

var errAuth = errors.New("panel rejected the token (deleted or rotated?)")

type config struct {
	wsURL    string
	token    string
	interval time.Duration
	// pinned: this server names its own interval, so the panel's is not taken.
	pinned bool
	ping   []pingTarget
}

func main() {
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	log.SetPrefix("prism-agent: ")

	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	note := " (set on this server)"
	if !cfg.pinned {
		note = ", unless the panel names another interval"
	}
	log.Printf("version %s, reporting to %s every %s%s", version, cfg.wsURL, cfg.interval, note)

	probes := &pinger{targets: cfg.ping}
	if len(cfg.ping) > 0 {
		log.Printf("measuring latency to %d targets set on this machine", len(cfg.ping))
	}
	go probes.run(ctx)

	backoff := time.Second
	for ctx.Err() == nil {
		start := time.Now()
		err := session(ctx, cfg, probes)
		if ctx.Err() != nil {
			break
		}
		switch {
		case errors.Is(err, errAuth):
			backoff = maxBackoff // a bad token will not fix itself; do not hammer the panel
		case time.Since(start) > 30*time.Second:
			backoff = time.Second
		}
		wait := backoff/2 + rand.N(backoff/2+1)
		log.Printf("disconnected: %v; retrying in %s", err, wait.Round(100*time.Millisecond))
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
		backoff = min(backoff*2, maxBackoff)
	}
	log.Print("stopped")
}

func loadConfig() (config, error) {
	server := flag.String("server", os.Getenv("PRISM_SERVER"), "panel URL, for example https://prism.example.com (env PRISM_SERVER)")
	tokenFile := flag.String("token-file", os.Getenv("PRISM_TOKEN_FILE"), "file holding the agent token (env PRISM_TOKEN_FILE; or pass the token itself in env PRISM_TOKEN)")
	every := flag.String("interval", cmp.Or(os.Getenv("PRISM_INTERVAL"), "2s"), "time between reports, 1s to 1m, written like 5s (env PRISM_INTERVAL)")
	pingList := flag.String("ping", os.Getenv("PRISM_PING"), "latency targets as name=host:port, comma separated, at most 4 (env PRISM_PING)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	printOnly := flag.Bool("print", false, "print exactly what would be sent (one hello, one sample) and exit; needs no panel")
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		os.Exit(0)
	}
	ping, err := parsePingTargets(*pingList)
	if err != nil {
		return config{}, err
	}
	if *printOnly {
		printOnce(ping)
		os.Exit(0)
	}

	// The token is never accepted as a flag: command lines are visible to every user in ps.
	token := strings.TrimSpace(os.Getenv("PRISM_TOKEN"))
	if token == "" && *tokenFile != "" {
		b, err := os.ReadFile(*tokenFile)
		if err != nil {
			return config{}, fmt.Errorf("read token file: %w", err)
		}
		token = strings.TrimSpace(string(b))
	}
	if token == "" {
		return config{}, errors.New("no token: set PRISM_TOKEN or -token-file")
	}
	if *server == "" {
		return config{}, errors.New("no panel URL: set PRISM_SERVER or -server")
	}
	wsURL, err := endpoint(*server)
	if err != nil {
		return config{}, err
	}
	interval, err := parseInterval(*every)
	if err != nil {
		return config{}, err
	}
	// Named on this server, by the setting or the flag: then it stays, whatever the panel suggests.
	pinned := os.Getenv("PRISM_INTERVAL") != ""
	flag.Visit(func(f *flag.Flag) { pinned = pinned || f.Name == "interval" })
	return config{wsURL: wsURL, token: token, interval: interval, pinned: pinned, ping: ping}, nil
}

// intervalHeader carries the one thing the agent takes from the panel: how
// often to report. It is read from the answer to the agent's own connection
// request, never from anything sent later, and it is a whole number of
// seconds that counts only inside the limits the agent keeps for itself.
// Anything else is ignored. The worst a panel that has been taken over can do
// with it is make a server report once a second or once a minute.
const intervalHeader = "X-Prism-Interval"

func panelInterval(h http.Header) (time.Duration, bool) {
	n, err := strconv.Atoi(strings.TrimSpace(h.Get(intervalHeader)))
	if err != nil {
		return 0, false
	}
	d := time.Duration(n) * time.Second
	if d < minInterval || d > maxInterval {
		return 0, false
	}
	return d, true
}

// parseInterval reads the time between reports. A longer one costs the panel less; see the README.
func parseInterval(s string) (time.Duration, error) {
	d, err := time.ParseDuration(strings.TrimSpace(s))
	if err != nil {
		return 0, fmt.Errorf("interval %q is not a length of time; write it like 5s", s)
	}
	if d < minInterval || d > maxInterval {
		return 0, fmt.Errorf("interval %s is outside %s to %s", d, minInterval, maxInterval)
	}
	return d, nil
}

// endpoint turns the panel URL into the agent WebSocket URL and refuses to
// send the token in clear text to anything but this machine.
func endpoint(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid panel URL %q", raw)
	}
	switch u.Scheme {
	case "https", "wss":
		u.Scheme = "wss"
	case "http", "ws":
		if !isLoopback(u.Hostname()) {
			return "", errors.New("refusing to send the token over an unencrypted connection; use an https:// panel URL")
		}
		u.Scheme = "ws"
	default:
		return "", fmt.Errorf("unsupported scheme in panel URL %q", raw)
	}
	u.Path, u.RawQuery, u.Fragment, u.User = "/agent/ws", "", "", nil
	return u.String(), nil
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// The agent talks to the one address it was given and to nothing else. A
// redirect is refused rather than followed, so a panel that has been taken
// over cannot point a server's requests at another site, or at an address
// inside the server's own network.
var panelOnly = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// session runs one connection until it fails or ctx ends.
func session(ctx context.Context, cfg config, probes *pinger) error {
	dialCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	conn, resp, err := websocket.Dial(dialCtx, cfg.wsURL, &websocket.DialOptions{
		HTTPClient: panelOnly,
		HTTPHeader: http.Header{
			"Authorization": {"Bearer " + cfg.token},
			"User-Agent":    {"radar-prism-agent/" + version},
		},
	})
	cancel()
	if err != nil {
		if resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
			return errAuth
		}
		return err
	}
	defer conn.CloseNow()

	// Report-only, enforced at the protocol level: CloseRead answers pings and
	// closes the connection if the panel ever sends a data message.
	conn.SetReadLimit(1024)
	closed := conn.CloseRead(ctx)

	col := newCollector(probes)
	if err := send(ctx, conn, col.hello()); err != nil {
		return err
	}
	every, from := cfg.interval, "set on this server"
	if !cfg.pinned {
		from = "the default"
		if d, ok := panelInterval(resp.Header); ok {
			every, from = d, "set by the panel"
		}
	}
	log.Printf("connected, reporting every %s (%s)", every, from)

	tick := time.NewTicker(every)
	defer tick.Stop()
	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()

	for {
		select {
		case <-ctx.Done():
			conn.Close(websocket.StatusNormalClosure, "shutdown")
			return ctx.Err()
		case <-closed.Done():
			return errors.New("connection closed")
		case <-ping.C:
			pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return fmt.Errorf("ping: %w", err)
			}
		case <-tick.C:
			if err := send(ctx, conn, col.sample()); err != nil {
				return err
			}
		}
	}
}

// printOnce shows the two messages the agent sends, so anyone can check what
// leaves the machine. The sample is taken after a second so rates are real,
// and after one round of latency probes when targets are set.
func printOnce(targets []pingTarget) {
	probes := &pinger{targets: targets}
	if len(targets) > 0 {
		probes.round(context.Background())
	}
	col := newCollector(probes)
	enc := json.NewEncoder(os.Stdout)
	enc.Encode(col.hello())
	time.Sleep(time.Second)
	enc.Encode(col.sample())
}

func send(ctx context.Context, conn *websocket.Conn, v any) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return wsjson.Write(ctx, conn, v)
}
