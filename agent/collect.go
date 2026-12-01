package main

import (
	"math"
	"regexp"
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

// diskRates is what the disks did in a second: bytes read and written, and
// how many reads and writes that took.
type diskRates struct {
	Read     float64 `json:"read"`
	Write    float64 `json:"write"`
	ReadOps  float64 `json:"readOps"`
	WriteOps float64 `json:"writeOps"`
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
	// Packets a second on the same interfaces the bytes are counted on.
	RxPackets float64 `json:"rxPackets"`
	TxPackets float64 `json:"txPackets"`
	// Disk is left out where no disk's counters can be read, as in most containers.
	Disk  *diskRates `json:"disk,omitempty"`
	Boot  uint64     `json:"boot"`
	Procs int        `json:"procs"`
	TCP   int        `json:"tcp"`
	UDP   int        `json:"udp"`
	// Ping is left out when no latency targets are set on this machine.
	Ping []pingResult `json:"ping,omitempty"`
}

type collector struct {
	boot uint64
	ping *pinger

	// When the counters below were read, and what they said.
	at     time.Time
	net    netCount
	disk   diskCount
	diskOK bool

	mounts   []string
	mountsAt time.Time
}

func newCollector(ping *pinger) *collector {
	c := &collector{ping: ping}
	c.boot, _ = host.BootTime()
	cpu.Percent(0, false) // the first call only sets the baseline
	c.net = netTotals()
	c.disk, c.diskOK = diskTotals()
	c.at = time.Now()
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
		s.CPU = tenths(p[0])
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
	dt := now.Sub(c.at).Seconds()
	net := netTotals()
	s.RxRate = math.Round(perSecond(c.net.rx, net.rx, dt))
	s.TxRate = math.Round(perSecond(c.net.tx, net.tx, dt))
	s.RxPackets = tenths(perSecond(c.net.rxPackets, net.rxPackets, dt))
	s.TxPackets = tenths(perSecond(c.net.txPackets, net.txPackets, dt))
	s.RxTotal, s.TxTotal = net.rx, net.tx
	d, ok := diskTotals()
	if ok {
		s.Disk = &diskRates{}
		// A rate needs two readings of the same disks.
		if c.diskOK {
			s.Disk.Read = math.Round(perSecond(c.disk.readBytes, d.readBytes, dt))
			s.Disk.Write = math.Round(perSecond(c.disk.writeBytes, d.writeBytes, dt))
			s.Disk.ReadOps = tenths(perSecond(c.disk.reads, d.reads, dt))
			s.Disk.WriteOps = tenths(perSecond(c.disk.writes, d.writes, dt))
		}
	}
	c.net, c.disk, c.diskOK, c.at = net, d, ok, now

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

// perSecond is how fast a counter rose between two readings dt seconds apart.
// A counter that went backwards (an interface or a disk went away, or the
// machine restarted its count) gives no rate for that stretch.
func perSecond(before, after uint64, dt float64) float64 {
	if dt <= 0 || after < before {
		return 0
	}
	return float64(after-before) / dt
}

// tenths drops the digits nobody reads: the panel keeps one decimal, and every
// reading is sent every few seconds for as long as the machine runs.
func tenths(v float64) float64 {
	return math.Round(v*10) / 10
}

type netCount struct {
	rx, tx               uint64
	rxPackets, txPackets uint64
}

// netTotals sums the counters of physical interfaces. Loopback, container
// and tunnel interfaces are left out, since their traffic is either local or
// already counted on the interface that carries it.
func netTotals() (t netCount) {
	counters, err := psnet.IOCounters(true)
	if err != nil {
		return t
	}
	for _, n := range counters {
		if virtualIface(n.Name) {
			continue
		}
		t.rx += n.BytesRecv
		t.tx += n.BytesSent
		t.rxPackets += n.PacketsRecv
		t.txPackets += n.PacketsSent
	}
	return t
}

type diskCount struct {
	readBytes, writeBytes uint64
	reads, writes         uint64
}

// diskTotals sums what the disks have read and written since boot. ok is
// false where there is no disk to read counters from, as in most containers.
func diskTotals() (t diskCount, ok bool) {
	counters, err := disk.IOCounters()
	if err != nil {
		return t, false
	}
	for name, d := range counters {
		if runtime.GOOS == "linux" && !wholeDisk(name) {
			continue
		}
		t.readBytes += d.ReadBytes
		t.writeBytes += d.WriteBytes
		t.reads += d.ReadCount
		t.writes += d.WriteCount
		ok = true
	}
	return t, ok
}

var wholeDiskName = regexp.MustCompile(`^((s|v|xv|h)d[a-z]+|nvme\d+n\d+|mmcblk\d+)$`)

// wholeDisk tells a disk from everything else Linux lists beside it. A
// partition's reads and writes are its disk's own, and so are those of the
// devices stacked on disks (LVM, RAID, encryption): counting them would count
// the same work twice. Loop, RAM and optical devices are no disks at all.
func wholeDisk(name string) bool {
	return wholeDiskName.MatchString(name)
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
