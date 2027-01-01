#!/bin/sh
# Copyright (C) 2022-2026 The Sirpdboy <herboy2008@gmail.com>

METHOD=""
LAN_CIDR=""

get_lan_cidr() {
    local cidr
    cidr=$(ip -4 route show dev br-lan scope link 2>/dev/null \
        | awk '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+$/ {print $1; exit}')
    if [ -n "$cidr" ]; then
        echo "$cidr"
        return
    fi

    # 次选：uci 地址 + 掩码换算
    local ip mask pre a b c
    ip=$(uci -q get network.lan.ipaddr)
    mask=$(uci -q get network.lan.netmask)
    if [ -n "$ip" ] && [ -n "$mask" ]; then
        case "$mask" in
            255.255.255.0) pre=24 ;;
            255.255.0.0)   pre=16 ;;
            255.0.0.0)     pre=8  ;;
            *)             pre=24 ;;
        esac
        IFS=. read -r a b c _ <<EOF
$ip
EOF
        # 只取前三段，第四段强制 0
        echo "${a}.${b}.${c}.0/${pre}"
        return
    fi

    echo "192.168.1.0/24"
}

LAN_CIDR=$(get_lan_cidr)

# 校验 CIDR 合法性
if ! echo "$LAN_CIDR" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$'; then
    echo "wan-acct: invalid CIDR '$LAN_CIDR', fallback to 192.168.1.0/24" >&2
    LAN_CIDR="192.168.1.0/24"
fi

# 检测防火墙类型
if command -v nft >/dev/null 2>&1 && nft list tables 2>/dev/null | grep -q 'table inet fw4'; then
    METHOD="nft"
elif command -v iptables >/dev/null 2>&1 && iptables -L FORWARD -n >/dev/null 2>&1; then
    METHOD="iptables"
fi

if [ -z "$METHOD" ]; then
    echo "wan-acct: cannot detect firewall, aborting" >&2
    exit 1
fi

echo "wan-acct: detected=$METHOD, lan_cidr=$LAN_CIDR"

setup_nft() {
    nft delete table inet wan_acct 2>/dev/null
    nft add table inet wan_acct
    nft add counter inet wan_acct wan_down
    nft add counter inet wan_acct wan_up
    nft add chain inet wan_acct prerouting \
        '{ type filter hook prerouting priority -1; policy accept; }'
    nft add rule inet wan_acct prerouting \
        ip saddr "$LAN_CIDR" ip daddr != "$LAN_CIDR" \
        counter name wan_up
    nft add chain inet wan_acct postrouting \
        '{ type filter hook postrouting priority -1; policy accept; }'
    nft add rule inet wan_acct postrouting \
        ip daddr "$LAN_CIDR" ip saddr != "$LAN_CIDR" \
        counter name wan_down
}

setup_iptables() {
    iptables -D PREROUTING -j WAN_ACCT_UP 2>/dev/null
    iptables -D POSTROUTING -j WAN_ACCT_DOWN 2>/dev/null
    iptables -F WAN_ACCT_UP 2>/dev/null
    iptables -F WAN_ACCT_DOWN 2>/dev/null
    iptables -N WAN_ACCT_UP 2>/dev/null
    iptables -N WAN_ACCT_DOWN 2>/dev/null

    iptables -A WAN_ACCT_UP -s "$LAN_CIDR" '!' -d "$LAN_CIDR" \
        -m comment --comment "wan_acct_up" -j RETURN
    iptables -I PREROUTING 1 -j WAN_ACCT_UP

    iptables -A WAN_ACCT_DOWN -d "$LAN_CIDR" '!' -s "$LAN_CIDR" \
        -m comment --comment "wan_acct_down" -j RETURN
    iptables -I POSTROUTING 1 -j WAN_ACCT_DOWN
}

case "$METHOD" in
    nft)      setup_nft ;;
    iptables) setup_iptables ;;
esac

echo "$METHOD" > /tmp/wan-acct-method
echo "$LAN_CIDR" > /tmp/wan-acct-lancidr