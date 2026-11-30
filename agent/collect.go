package main

import (
	"runtime"
	"strings"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	psnet "github.com/shirou/gopsutil/v4/net"
	"github.com/shirou/gopsutil/v4/process"
)

// helloMsg describes the machine once per connection. The hostname and IP
// addresses are deliberately not sent: servers are named in the panel.
type helloMsg struct {
	Type     string `json:"type"`
	Agent    string `json:"agent"`
	OS       string `json:"os"`
	Platform string `json:"platform"`
	Kernel   string `json:"kernel"`
	Arch     string `json:"arch"`
	Virt     string `json:"virt"`
	CPU      string `json:"cpu"`
	Cores    int    `json:"cores"`
	Boot     uint64 `json:"boot"`
}

// sampleMsg is one reading. Sizes are bytes, rates are bytes per second,
// totals count from boot.
type sampleMsg struct {
	Type      string     `json:"type"`
	CPU       float64    `json:"cpu"`
	Load      [3]float64 `json:"load"`
	MemUsed   uint64     `json:"memUsed"`
	MemTotal  uint64     `json:"memTotal"`
	SwapUsed  uint64     `json:"swapUsed"`
	SwapTotal uint64     `json:"swapTotal"`
	DiskUsed  uint64     `json:"diskUsed"`
	DiskTotal uint64     `json:"diskTotal"`
	RxRate    float64    `json:"rxRate"`
	TxRate    float64    `json:"txRate"`
	RxTotal   uint64     `json:"rxTotal"`
	TxTotal   uint64     `json:"txTotal"`
	Boot      uint64     `json:"boot"`
	Procs     int        `json:"procs"`
	TCP       int        `json:"tcp"`
	UDP       int        `json:"udp"`
	// Ping is left out when no latency targets are set on this machine.
	Ping []pingResult `json:"ping,omitempty"`
}

type collector struct {
	boot uint64
	ping *pinger

	netAt  time.Time
	rx, tx uint64

	mounts   []string
	mountsAt time.Time
}

func newCollector(ping *pinger) *collector {
	c := &collector{ping: ping}
	c.boot, _ = host.BootTime()
	cpu.Percent(0, false) // the first call only sets the baseline
	c.rx, c.tx = netTotals()
	c.netAt = time.Now()
	return c
}

func (c *collector) hello() helloMsg {
	h := helloMsg{Type: "hello", Agent: version, OS: runtime.GOOS, Arch: runtime.GOARCH, Boot: c.boot}
	if info, err := host.Info(); err == nil {
		h.Platform = strings.TrimSpace(info.Platform + " " + info.PlatformVersion)
		h.Kernel = info.KernelVersion
		h.Virt = info.VirtualizationSystem
	}
	if runtime.GOOS == "linux" {
		// The library's own answer misses most rented servers and calls a host of virtual machines one itself.
		h.Virt = detectVirt("/")
	}
	if cpus, err := cpu.Info(); err == nil && len(cpus) > 0 {
		h.CPU = strings.Join(strings.Fields(cpus[0].ModelName), " ")
	}
	h.Cores, _ = cpu.Counts(true)
	return h
}

func (c *collector) sample() sampleMsg {
	s := sampleMsg{Type: "sample", Boot: c.boot}

	if p, err := cpu.Percent(0, false); err == nil && len(p) > 0 {
		s.CPU = p[0]
	}
	if l, err := load.Avg(); err == nil {
		s.Load = [3]float64{l.Load1, l.Load5, l.Load15}
	}
	if m, err := mem.VirtualMemory(); err == nil {
		s.MemTotal = m.Total
		if m.Total > m.Available {
			s.MemUsed = m.Total - m.Available
		}
	}
	if sw, err := mem.SwapMemory(); err == nil {
		s.SwapUsed, s.SwapTotal = sw.Used, sw.Total
	}
	s.DiskUsed, s.DiskTotal = c.diskUsage()

	now := time.Now()
	rx, tx := netTotals()
	if dt := now.Sub(c.netAt).Seconds(); dt > 0 {
		if rx >= c.rx {
			s.RxRate = float64(rx-c.rx) / dt
		}
		if tx >= c.tx {
			s.TxRate = float64(tx-c.tx) / dt
		}
	}
	c.rx, c.tx, c.netAt = rx, tx, now
	s.RxTotal, s.TxTotal = rx, tx

	if pids, err := process.Pids(); err == nil {
		s.Procs = len(pids)
	}
	s.TCP, s.UDP = sockCounts()
	s.Ping = c.ping.latest()
	return s
}

// diskUsage sums real filesystems, counting each device once.
func (c *collector) diskUsage() (used, total uint64) {
	if c.mounts == nil || time.Since(c.mountsAt) > time.Minute {
		c.mounts = realMounts()
		c.mountsAt = time.Now()
	}
	for _, m := range c.mounts {
		if u, err := disk.Usage(m); err == nil {
			used += u.Used
			total += u.Total
		}
	}
	return used, total
}

func realMounts() []string {
	mounts := []string{}
	seen := map[string]bool{}
	parts, _ := disk.Partitions(false)
	for _, p := range parts {
		switch p.Fstype {
		case "squashfs", "iso9660", "overlay", "tmpfs", "devtmpfs", "CDFS", "UDF":
			continue
		}
		if seen[p.Device] {
			continue
		}
		seen[p.Device] = true
		mounts = append(mounts, p.Mountpoint)
	}
	if len(mounts) == 0 && runtime.GOOS != "windows" {
		mounts = append(mounts, "/") // containers often list no physical device
	}
	return mounts
}

// netTotals sums the counters of physical interfaces. Loopback, container
// and tunnel interfaces are left out, since their traffic is either local or
// already counted on the interface that carries it.
func netTotals() (rx, tx uint64) {
	counters, err := psnet.IOCounters(true)
	if err != nil {
		return 0, 0
	}
	for _, n := range counters {
		if virtualIface(n.Name) {
			continue
		}
		rx += n.BytesRecv
		tx += n.BytesSent
	}
	return rx, tx
}

var virtualPrefixes = []string{
	"docker", "veth", "br-", "virbr", "cni", "flannel", "cali", "tunl", "kube",
	"dummy", "ifb", "sit", "ip6tnl", "gre", "tun", "tap", "wg", "tailscale",
	"zt", "vnet", "lxc", "podman", "loopback", "vethernet", "isatap", "teredo",
}

func virtualIface(name string) bool {
	n := strings.ToLower(name)
	if n == "lo" || n == "lo0" {
		return true
	}
	for _, p := range virtualPrefixes {
		if strings.HasPrefix(n, p) {
			return true
		}
	}
	return false
}
