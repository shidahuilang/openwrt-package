#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Background static IPv4 scanner for luci-app-onliner.
#
# Usage:
#   onliner-scan.sh start   Start a scan in the background if one is due.
#   onliner-scan.sh run     Run a scan in the foreground (debugging).
#
# The start command returns immediately.  Progress is published in
# /tmp/onliner.scan.status as "<state> <epoch>", where state is one of
# "running", "done" or "disabled".  The LuCI view polls this file and
# refreshes the table once a scan has finished.

PATH="/usr/sbin:/usr/bin:/sbin:/bin"
export PATH
LC_ALL=C
export LC_ALL

STATUS=/tmp/onliner.scan.status
STAMP=/tmp/onliner.scan.stamp
LOCK=/tmp/onliner.scan.lock

write_status() {
	printf '%s %s\n' "$1" "$(date +%s)" > "$STATUS" 2>/dev/null
}

# Sweep directly connected private IPv4 networks.  The ping payload is not
# important: the kernel performs ARP resolution before sending the echo
# request, so even ICMP-filtering devices create a neighbour entry.
scan_lan() {
	trap 'write_status done; rm -rf "$LOCK"' EXIT INT TERM

	default_dev=$(ip route show default 2>/dev/null | awk '
		{
			for (i = 1; i <= NF; i++)
				if ($i == "dev") {
					print $(i + 1)
					exit
				}
		}')

	routes=$(ip -4 route show 2>/dev/null | awk -v def="$default_dev" '
		function is_private(ip, a) {
			split(ip, a, ".")
			return (a[1] == 10 ||
			        (a[1] == 172 && a[2] >= 16 && a[2] <= 31) ||
			        (a[1] == 192 && a[2] == 168))
		}

		{
			dev = ""
			src = ""

			for (i = 1; i <= NF; i++) {
				if ($i == "dev")
					dev = $(i + 1)
				else if ($i == "src")
					src = $(i + 1)
			}

			if (dev == "" || dev == "lo" || dev == def)
				next

			# Never sweep WAN, tunnel or container interfaces.
			if (dev ~ /^(wan|ppp|wwan|tun|tap|wg|docker|veth|br-wan)/)
				next

			if ($1 !~ /\//)
				next

			split($1, n, "/")

			if (!is_private(n[1]))
				next

			print n[1] "|" n[2] "|" src "|" dev
		}')

	[ -n "$routes" ] || return 0

	total=0

	while IFS='|' read -r net prefix src dev; do
		[ -n "$net" ] || continue

		# For subnets larger than /22, only sweep the /24 containing the
		# router address instead of flooding the whole network.
		for address in $(awk -v net="$net" -v prefix="$prefix" -v src="$src" '
			function ip2int(s, a) {
				split(s, a, ".")
				return ((a[1] * 256 + a[2]) * 256 + a[3]) * 256 + a[4]
			}

			function int2ip(n) {
				return sprintf("%d.%d.%d.%d",
					int(n / 16777216) % 256,
					int(n / 65536) % 256,
					int(n / 256) % 256,
					n % 256)
			}

			BEGIN {
				if (prefix < 22 || prefix > 32) {
					if (src != "") {
						split(src, a, ".")
						net = a[1] "." a[2] "." a[3] ".0"
					}
					else {
						split(net, a, ".")
						net = a[1] "." a[2] "." a[3] ".0"
					}

					prefix = 24
				}

				base = ip2int(net)
				size = 2 ^ (32 - prefix)
				first = base + 1
				last = base + size - 2

				if (prefix >= 31) {
					first = base
					last = base + size - 1
				}

				for (i = first; i <= last; i++) {
					ip = int2ip(i)

					if (src != "" && ip == src)
						continue

					print ip
				}
			}'); do
			[ "$total" -ge 1024 ] && break 2

			ping -q -c 1 -W 1 "$address" >/dev/null 2>&1 &
			total=$((total + 1))

			[ $((total % 32)) -eq 0 ] && wait
		done
	done <<EOF
$routes
EOF

	wait
}

start_scan() {
	enabled=$(uci -q get onliner.settings.scan_enabled 2>/dev/null)

	if [ "$enabled" = "0" ]; then
		write_status disabled
		exit 0
	fi

	interval=$(uci -q get onliner.settings.scan_interval 2>/dev/null)

	case "$interval" in
		''|*[!0-9]*) interval=60 ;;
	esac

	[ "$interval" -lt 10 ] && interval=10
	[ "$interval" -gt 86400 ] && interval=86400

	now=$(date +%s) || exit 1
	last=$(cat "$STAMP" 2>/dev/null) || last=0

	case "$last" in
		''|*[!0-9]*) last=0 ;;
	esac

	[ $((now - last)) -lt "$interval" ] && exit 0

	if [ -d "$LOCK" ]; then
		mtime=$(stat -c %Y "$LOCK" 2>/dev/null) || mtime=0

		# Stale lock from a killed scan; clear it and start over.
		if [ $((now - mtime)) -lt 300 ]; then
			exit 0
		fi

		rm -rf "$LOCK"
	fi

	mkdir "$LOCK" 2>/dev/null || exit 0
	echo "$now" > "$STAMP"
	write_status running

	scan_lan >/dev/null 2>&1 &
}

case "$1" in
	start)
		start_scan
		;;
	run)
		scan_lan
		;;
	*)
		echo "usage: $0 start|run" >&2
		exit 1
		;;
esac
