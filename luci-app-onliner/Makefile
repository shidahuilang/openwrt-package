# Copyright (C) 2016 Openwrt.org
#
# This is free software, licensed under the Apache License, Version 2.0 .

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for online users
LUCI_DESCRIPTION:=Display currently online IPv4/IPv6 clients discovered through the ARP/NDP neighbour tables, with per-MAC device aliases and background static IPv4 scanning.
LUCI_DEPENDS:=+luci-base
LUCI_PKGARCH:=all

PKG_NAME:=luci-app-onliner
PKG_VERSION:=2.0.0
PKG_RELEASE:=7
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=LuCI community

define Package/luci-app-onliner/conffiles
/etc/config/onliner
endef

# luci.mk installs files with the mode from the source tree.  Force the
# executable bits at install time as well, since the package may be built from
# an archive which does not preserve Unix permissions.
define Package/luci-app-onliner/postinst
#!/bin/sh
if [ -n "$${IPKG_INSTROOT}" ]; then
	chmod 0755 "$${IPKG_INSTROOT}/usr/share/onliner/onliner.sh"
	chmod 0755 "$${IPKG_INSTROOT}/usr/share/onliner/onliner-scan.sh"
	chmod 0755 "$${IPKG_INSTROOT}/etc/uci-defaults/90_luci-app-onliner"
else
	chmod 0755 /usr/share/onliner/onliner.sh
	chmod 0755 /usr/share/onliner/onliner-scan.sh
	chmod 0755 /etc/uci-defaults/90_luci-app-onliner
	[ -f /etc/uci-defaults/90_luci-app-onliner ] && /bin/sh /etc/uci-defaults/90_luci-app-onliner
	rm -f /tmp/luci-indexcache.*
	rm -rf /tmp/luci-modulecache/
	/etc/init.d/rpcd reload 2>/dev/null
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# luci.mk has no compilation step for pure JS/ucode packages.  Use it to
# normalize the script modes in the build directory, so the modes are
# preserved by the subsequent `cp -pR` install step.
define Build/Compile
	chmod 0755 $(PKG_BUILD_DIR)/root/usr/share/onliner/onliner.sh
	chmod 0755 $(PKG_BUILD_DIR)/root/usr/share/onliner/onliner-scan.sh
	chmod 0755 $(PKG_BUILD_DIR)/root/etc/uci-defaults/90_luci-app-onliner
endef

# call BuildPackage - OpenWrt buildroot signature
