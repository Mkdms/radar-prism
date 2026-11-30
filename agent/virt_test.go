package main

import (
	"os"
	"path/filepath"
	"testing"
)

// A made-up system: file names under the root, with what each holds. A name ending in "/" is a directory.
type system map[string]string

func (s system) at(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for name, text := range s {
		path := filepath.Join(root, filepath.FromSlash(name))
		if name[len(name)-1] == '/' {
			if err := os.MkdirAll(path, 0o755); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

const (
	cpuinfoGuest = "processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) Platinum 8369B CPU @ 2.70GHz\nflags\t\t: fpu vme de pse tsc msr pae sse sse2 ht syscall nx lm rep_good nopl cpuid tsc_known_freq pni ssse3 x2apic hypervisor lahf_lm\nbogomips\t: 5400.00\n"
	cpuinfoMetal = "processor\t: 0\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD EPYC 7543 32-Core Processor\nflags\t\t: fpu vme de pse tsc msr pae sse sse2 ht syscall nx lm rep_good nopl cpuid pni ssse3 x2apic svm lahf_lm\nbogomips\t: 5600.00\n"
	cpuinfoArm   = "processor\t: 0\nBogoMIPS\t: 50.00\nFeatures\t: fp asimd evtstrm aes pmull sha1 sha2 crc32 atomics\nCPU implementer\t: 0x41\n"
	clocks       = "sys/devices/system/clocksource/clocksource0/available_clocksource"
	dmi          = "sys/class/dmi/id/"
)

// The files below are written from what these systems are known to show, not copied from live
// machines; the note on each case says what it stands for.
func TestDetectVirt(t *testing.T) {
	for _, c := range []struct {
		name string
		sys  system
		want string
	}{
		{
			// The case the library this replaces got wrong: the provider passes its own processor
			// model through, so nothing in /proc/cpuinfo says "QEMU" or "KVM".
			"a KVM server whose processor carries the host's model name",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "kvm-clock tsc acpi_pm \n", dmi + "sys_vendor": "QEMU\n", dmi + "product_name": "Standard PC (i440FX + PIIX, 1996)\n"},
			"kvm",
		},
		{
			"a KVM server under a cloud's own firmware name",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "kvm-clock tsc acpi_pm\n", dmi + "sys_vendor": "Alibaba Cloud\n", dmi + "product_name": "Alibaba Cloud ECS\n"},
			"kvm",
		},
		{
			"QEMU emulating in software, with no KVM under it",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "tsc hpet acpi_pm\n", dmi + "sys_vendor": "QEMU\n", dmi + "product_name": "Standard PC (Q35 + ICH9, 2009)\n"},
			"qemu",
		},
		{
			"an Amazon EC2 instance",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "kvm-clock tsc acpi_pm\n", dmi + "sys_vendor": "Amazon EC2\n", dmi + "product_name": "t3.micro\n"},
			"amazon",
		},
		{
			"a whole machine rented from Amazon",
			system{"proc/cpuinfo": cpuinfoMetal, clocks: "tsc hpet acpi_pm\n", dmi + "sys_vendor": "Amazon EC2\n", dmi + "product_name": "c5.metal\n"},
			"none",
		},
		{
			"Hyper-V, as on Azure",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "hyperv_clocksource_tsc_page acpi_pm\n", dmi + "sys_vendor": "Microsoft Corporation\n", dmi + "product_name": "Virtual Machine\n", "sys/bus/vmbus/": ""},
			"microsoft",
		},
		{
			"VMware",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "tsc hpet acpi_pm\n", dmi + "sys_vendor": "VMware, Inc.\n", dmi + "product_name": "VMware Virtual Platform\n"},
			"vmware",
		},
		{
			// VirtualBox can show KVM's clock to its guests, so the firmware is believed first.
			"VirtualBox presenting itself as KVM",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "kvm-clock tsc acpi_pm\n", dmi + "sys_vendor": "innotek GmbH\n", dmi + "product_name": "VirtualBox\n"},
			"oracle",
		},
		{
			"a Xen guest",
			system{"proc/cpuinfo": cpuinfoGuest, "proc/xen/": "", "sys/hypervisor/type": "xen\n", clocks: "xen tsc\n"},
			"xen",
		},
		{
			"the Xen host itself",
			system{"proc/cpuinfo": cpuinfoGuest, "proc/xen/capabilities": "control_d\n", "sys/hypervisor/type": "xen\n"},
			"none",
		},
		{
			"a virtual machine nothing gives a name to",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "tsc acpi_pm\n", dmi + "sys_vendor": "Some Cloud\n"},
			"vm",
		},
		{
			// The library this replaces called this "kvm", because the kvm module is loaded on such a host.
			"a real server that hosts virtual machines of its own",
			system{"proc/cpuinfo": cpuinfoMetal, "proc/modules": "kvm_amd 180224 0 - Live 0x0\nkvm 1150976 1 kvm_amd, Live 0x0\n", clocks: "tsc hpet acpi_pm\n", dmi + "sys_vendor": "Dell Inc.\n"},
			"none",
		},
		{
			"a real server from a maker whose name is also on the list of virtual ones",
			system{"proc/cpuinfo": cpuinfoMetal, clocks: "tsc hpet acpi_pm\n", dmi + "sys_vendor": "Oracle Corporation\n", dmi + "product_name": "ORACLE SERVER X9-2\n"},
			"none",
		},
		{
			"an ARM virtual machine with firmware tables",
			system{"proc/cpuinfo": cpuinfoArm, clocks: "arch_sys_counter\n", dmi + "sys_vendor": "QEMU\n", dmi + "product_name": "KVM Virtual Machine\n"},
			"kvm",
		},
		{
			"an ARM virtual machine described by a device tree",
			system{"proc/cpuinfo": cpuinfoArm, "proc/device-tree/hypervisor/compatible": "linux,kvm\x00"},
			"kvm",
		},
		{
			"an ARM board, where nothing says either way",
			system{"proc/cpuinfo": cpuinfoArm, clocks: "arch_sys_counter\n"},
			"",
		},
		{
			"an OpenVZ container",
			system{"proc/cpuinfo": cpuinfoMetal, "proc/vz/": ""},
			"openvz",
		},
		{
			"the OpenVZ host",
			system{"proc/cpuinfo": cpuinfoMetal, "proc/vz/": "", "proc/bc/": ""},
			"none",
		},
		{
			// In a container of its own cgroup namespace /proc/self/cgroup is just "0::/".
			"an LXC container on a KVM server, named by systemd inside it",
			system{"proc/cpuinfo": cpuinfoGuest, clocks: "kvm-clock tsc\n", "run/systemd/container": "lxc\n", "proc/self/cgroup": "0::/\n"},
			"lxc",
		},
		{
			"an LXC container known only by the files laid over /proc",
			system{"proc/cpuinfo": cpuinfoMetal, "proc/self/cgroup": "0::/\n", "proc/self/mountinfo": "1403 1389 0:63 /proc/cpuinfo /proc/cpuinfo rw,nosuid,nodev,relatime - fuse.lxcfs lxcfs rw,user_id=0,group_id=0,allow_other\n"},
			"lxc",
		},
		{
			"a Docker container on a Windows machine",
			system{"proc/cpuinfo": cpuinfoGuest, ".dockerenv": "", "proc/sys/kernel/osrelease": "6.6.87.2-microsoft-standard-WSL2\n"},
			"docker",
		},
		{
			"a Docker container known only by its cgroup",
			system{"proc/cpuinfo": cpuinfoGuest, "proc/self/cgroup": "12:pids:/docker/3f1c9c\n1:name=systemd:/docker/3f1c9c\n"},
			"docker",
		},
		{
			// Seen on Rocky Linux 9 in the system tests: the image sets container=oci, and systemd writes that down.
			"a Docker container whose image only says it is a container",
			system{"proc/cpuinfo": cpuinfoGuest, "run/systemd/container": "oci\n", ".dockerenv": ""},
			"docker",
		},
		{
			"a container nothing gives a name to",
			system{"proc/cpuinfo": cpuinfoGuest, "run/systemd/container": "oci\n", "proc/self/cgroup": "0::/\n"},
			"container-other",
		},
		{
			"a Podman container",
			system{"proc/cpuinfo": cpuinfoGuest, "run/.containerenv": ""},
			"podman",
		},
		{
			"Linux under Windows",
			system{"proc/cpuinfo": cpuinfoGuest, "proc/sys/kernel/osrelease": "6.6.87.2-microsoft-standard-WSL2\n"},
			"wsl",
		},
		{
			"a file that should name the container but holds something else",
			system{"proc/cpuinfo": cpuinfoMetal, "run/systemd/container": "<script>alert(1)</script>\n"},
			"none",
		},
		{
			"nothing readable at all",
			system{},
			"",
		},
	} {
		if got := detectVirt(c.sys.at(t)); got != c.want {
			t.Errorf("%s: detectVirt = %q, want %q", c.name, got, c.want)
		}
	}
}
