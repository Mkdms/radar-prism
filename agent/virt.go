package main

import (
	"io"
	"os"
	"path/filepath"
	"strings"
)

// detectVirt names what this machine runs on, in the words systemd-detect-virt
// uses ("kvm", "microsoft", "lxc", "none"...), so the two can be compared on
// any server. It only reads files every account may read, and runs nothing.
//
// A container is named before the machine under it, as systemd does. systemd
// asks the processor for the hypervisor's signature; this reads what the kernel
// made of that signature instead: its clock sources, its buses and its flags.
// It differs from systemd in three answers:
//
//	"none"  on x86 whenever the processor does not report a hypervisor, even
//	        if the firmware carries a name from the list (some real servers do)
//	"vm"    when the processor reports a hypervisor and nothing says which
//	"container-other" (systemd's own word) only when no file names the kind of
//	        container; systemd stops at the first file, which in Red Hat's images
//	        says just "oci" even under Docker
//	""      when nothing can be told, which only happens off x86
func detectVirt(root string) string {
	r := sysFiles(root)
	if c := r.container(); c != "" {
		return c
	}
	return r.machine()
}

// sysFiles reads the system's own description of itself under a root directory ("/" in real use).
type sysFiles string

func (r sysFiles) path(name string) string {
	return filepath.Join(string(r), filepath.FromSlash(name))
}

func (r sysFiles) exists(name string) bool {
	_, err := os.Stat(r.path(name))
	return err == nil
}

// read gives the start of a file, trimmed, or "" when it cannot be read.
func (r sysFiles) read(name string, limit int64) string {
	f, err := os.Open(r.path(name))
	if err != nil {
		return ""
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

const small = 4 << 10

func (r sysFiles) container() string {
	// OpenVZ: /proc/vz is there inside and outside a container, /proc/bc only outside.
	if r.exists("proc/vz") && !r.exists("proc/bc") {
		return "openvz"
	}
	// The container says so itself: its manager, or systemd inside it, writes down what it runs in.
	// "oci" only says that it is a container of the common kind, so the search goes on for a name.
	unnamed := false
	for _, f := range []string{"run/host/container-manager", "run/systemd/container"} {
		switch v := word(r.read(f, small)); v {
		case "":
		case "oci", "container-other":
			unnamed = true
		default:
			return v
		}
	}
	if r.exists(".dockerenv") {
		return "docker"
	}
	if r.exists("run/.containerenv") {
		return "podman"
	}
	switch groups := r.read("proc/self/cgroup", 64<<10); {
	case strings.Contains(groups, "docker"):
		return "docker"
	case strings.Contains(groups, "lxc"):
		return "lxc"
	}
	// LXC and LXD lay their own view of the processor and the memory over /proc.
	if strings.Contains(r.read("proc/self/mountinfo", 1<<20), " - fuse.lxcfs ") {
		return "lxc"
	}
	if unnamed {
		return "container-other"
	}
	// Last, so that a Docker container on a Windows machine is still called a Docker container.
	if k := r.read("proc/sys/kernel/osrelease", small); strings.Contains(k, "Microsoft") || strings.Contains(k, "WSL") {
		return "wsl"
	}
	return ""
}

func (r sysFiles) machine() string {
	if r.exists("proc/xen") || r.read("sys/hypervisor/type", small) == "xen" {
		// The Xen host itself is the hardware, as far as whoever runs it is concerned.
		if strings.Contains(r.read("proc/xen/capabilities", small), "control_d") {
			return "none"
		}
		return "xen"
	}

	flags, x86 := r.cpuFlags()
	virtual := strings.Contains(flags, " hypervisor ")
	if x86 && !virtual {
		return "none"
	}

	firmware := r.firmware()
	// These copy another hypervisor's signature, so their firmware is believed before anything else.
	switch firmware {
	case "oracle", "xen", "amazon", "parallels":
		return firmware
	}
	clocks := " " + r.read("sys/devices/system/clocksource/clocksource0/available_clocksource", small) + " "
	switch {
	case strings.Contains(clocks, " kvm-clock "):
		return "kvm"
	case strings.Contains(clocks, " hyperv_clocksource"), r.exists("sys/bus/vmbus"):
		return "microsoft"
	}
	if firmware != "" {
		return firmware
	}
	// ARM boards and their virtual machines describe themselves in a device tree.
	switch tree := r.read("proc/device-tree/hypervisor/compatible", small); {
	case strings.Contains(tree, "linux,kvm"):
		return "kvm"
	case strings.Contains(tree, "xen"):
		return "xen"
	case strings.Contains(tree, "vmware"):
		return "vmware"
	}
	if virtual {
		return "vm"
	}
	return ""
}

// cpuFlags gives the first processor's flags with a space at each end, and whether this is x86
// (the only kind of processor that lists "flags").
func (r sysFiles) cpuFlags() (string, bool) {
	for _, line := range strings.Split(r.read("proc/cpuinfo", 64<<10), "\n") {
		key, value, found := strings.Cut(line, ":")
		if found && strings.TrimSpace(key) == "flags" {
			return " " + strings.TrimSpace(value) + " ", true
		}
	}
	return "", false
}

// The names virtual machines carry in their firmware, as systemd lists them. A name counts when a field starts with it.
var firmwareNames = []struct{ prefix, virt string }{
	{"KVM", "kvm"},
	{"OpenStack", "kvm"},
	{"KubeVirt", "kvm"},
	{"Amazon EC2", "amazon"},
	{"QEMU", "qemu"},
	{"VMware", "vmware"},
	{"VMW", "vmware"},
	{"innotek GmbH", "oracle"},
	{"VirtualBox", "oracle"},
	{"Oracle Corporation", "oracle"},
	{"Xen", "xen"},
	{"Bochs", "bochs"},
	{"Parallels", "parallels"},
	{"BHYVE", "bhyve"},
	{"Hyper-V", "microsoft"},
	{"Apple Virtualization", "apple"},
	{"Google Compute Engine", "google"},
}

func (r sysFiles) firmware() string {
	for _, field := range []string{"product_name", "sys_vendor", "board_vendor", "bios_vendor", "product_version"} {
		value := r.read("sys/class/dmi/id/"+field, small)
		for _, n := range firmwareNames {
			if !strings.HasPrefix(value, n.prefix) {
				continue
			}
			// Amazon rents out whole machines too. Their product name ends in ".metal", like "c5.metal".
			if n.virt == "amazon" && strings.HasSuffix(r.read("sys/class/dmi/id/product_name", small), ".metal") {
				return ""
			}
			return n.virt
		}
	}
	return ""
}

// word accepts a short lower-case name such as "lxc" or "systemd-nspawn", and nothing else a file might hold.
func word(s string) string {
	if s == "" || len(s) > 32 {
		return ""
	}
	for _, c := range s {
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
			return ""
		}
	}
	return s
}
