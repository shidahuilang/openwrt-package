#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Fast data collector for the LuCI online users view.
#
# It only reads the current kernel neighbour tables and DHCP leases, so it
# always returns quickly.  Active scanning of static IPv4 clients is done by
# onliner-scan.sh in a separate background process.
#
# Output is one record per address as tab separated values:
#
#   <mac> <TAB> <interface> <TAB> <address> <TAB> <hostname>

PATH="/usr/sbin:/usr/bin:/sbin:/bin"
export PATH
LC_ALL=C
export LC_ALL

exec awk '
function clean(value) {
	gsub(/[\t\r\n]/, " ", value)
	return value
}

# Emit one address for a MAC. Duplicate MAC/address pairs are ignored.
function emit(mac, device, address) {
	if (mac == "" || address == "")
		return
	if (mac == "00:00:00:00:00:00")
		return
	if (address == "0.0.0.0")
		return
	if (tolower(address) ~ /^fe80:/)
		return
	if (seen[mac SUBSEP address]++)
		return

	printf "%s\t%s\t%s\t%s\n", mac, clean(device), clean(address), clean(name[mac])
}

BEGIN {
	# dnsmasq DHCP leases: <expiry> <mac> <ip> <hostname> <client-id>
	while ((getline line < "/tmp/dhcp.leases") > 0) {
		count = split(line, field, /[ \t]+/)
		if (count >= 4) {
			mac = tolower(field[2])
			if (field[4] != "" && field[4] != "*")
				name[mac] = field[4]
		}
	}
	close("/tmp/dhcp.leases")

	# IPv4 neighbours: IP address, HW type, Flags, HW address, Mask, Device
	while ((getline line < "/proc/net/arp") > 0) {
		count = split(line, field, /[ \t]+/)
		if (count >= 6 && field[1] != "IP" &&
		    (field[3] == "0x2" || field[3] == "0x6")) {
			emit(tolower(field[4]), field[6], field[1])
		}
	}
	close("/proc/net/arp")

	# IPv6 neighbours: <address> dev <iface> lladdr <mac> <state>
	command = "ip -6 neigh show 2>/dev/null"
	while ((command | getline line) > 0) {
		count = split(line, field, /[ \t]+/)
		address = field[1]
		device = ""
		linkaddr = ""

		for (i = 2; i <= count; i++) {
			if (field[i] == "dev" && i < count) {
				device = field[i + 1]
				i++
			}
			else if (field[i] == "lladdr" && i < count) {
				linkaddr = tolower(field[i + 1])
				i++
			}
		}

		if (linkaddr != "" && field[count] != "FAILED" &&
		    field[count] != "INCOMPLETE")
			emit(linkaddr, device, address)
	}
	close(command)
}
'
