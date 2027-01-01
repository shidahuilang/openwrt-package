/*
 *  luci-theme-kucat
 *  Copyright (C) 2022-2026 The Sirpdboy <herboy2008@gmail.com>
 *
 *  Licensed to the public under the Apache License 2.0
 */

'use strict';
'require baseclass';
'require ui';
'require fs';
'require rpc';

// ==================== RPC 声明 ====================
var callDHCPLeases = rpc.declare({
    object: 'luci-rpc',
    method: 'getDHCPLeases',
    expect: { '': {} }
});

var callClientRates = rpc.declare({
    object: 'luci.client-rates',
    method: 'get',
    params: ['addresses'],
    expect: { '': {} }
});

// ==================== 网速监控模块级状态 ====================
var speed_interval = null;
var activeRateSource = null;    // 'client-rates' | 'nft' | 'conntrack' | 'proc'
var speed_last_stats = null;    // 差值计算用
var speed_last_time = 0;
var cachedLanPrefix = null;     // conntrack 用
var speed_online_count = 0;
var wan_acct_method = null;    // 'nft' | 'iptables'
var _conntrack_count_global = null;    // 全局连接数（/proc 兜底）
// ==================== console 抑制 ====================
(function() {
    const originalConsoleWarn = console.warn;
    const originalConsoleLog = console.log;

    console.warn = function(...args) {
        const message = args.join(' ');
        const ignoredWarnings = [
            'X-Frame-Options may only be set',
            'Added non-passive event listener',
            'Direct use XHR() is deprecated'
        ];
        if (ignoredWarnings.some(w => message.includes(w))) return;
        originalConsoleWarn.apply(console, args);
    };

    console.debug = function(...args) {
        if (localStorage.getItem('debug') === 'true') {
            originalConsoleLog.apply(console, ['[DEBUG]', ...args]);
        }
    };
})();

// ==================== 动画工具 ====================
const KucatAnimations = {
    durations: { fast: 100, normal: 200, slow: 400 },

    slideDown: function(element, duration = 'normal') {
        if (!element) return;
        const animDuration = typeof duration === 'string' ?
            this.durations[duration] || this.durations.normal : duration;
        const originalDisplay = element.style.display;
        const originalHeight = element.style.height;
        element.style.display = 'block';
        element.style.overflow = 'hidden';
        element.style.height = '0px';
        element.style.transition = `height ${animDuration}ms ease-out`;
        requestAnimationFrame(() => { element.style.height = element.scrollHeight + 'px'; });
        setTimeout(() => {
            element.style.height = originalHeight;
            element.style.overflow = '';
            element.style.transition = '';
            if (originalDisplay === 'none') element.style.display = 'block';
        }, animDuration);
    },

    slideUp: function(element, duration = 'normal') {
        if (!element) return;
        const animDuration = typeof duration === 'string' ?
            this.durations[duration] || this.durations.normal : duration;
        const originalHeight = element.style.height;
        element.style.overflow = 'hidden';
        element.style.height = element.scrollHeight + 'px';
        element.style.transition = `height ${animDuration}ms ease-out`;
        requestAnimationFrame(() => { element.style.height = '0px'; });
        setTimeout(() => {
            element.style.display = 'none';
            element.style.height = originalHeight;
            element.style.overflow = '';
            element.style.transition = '';
        }, animDuration);
    }
};

return baseclass.extend({
    menuIcons: {
        'status': 'status',
        'system': 'system',
        'services': 'services',
        'network': 'network',
        'netwizard': 'netwizard',
        'docker': 'docker',
        'vpn': 'vpn',
        'nas': 'nas',
        'control': 'control'
    },
    defaultIcon: 'default',
    menuCategories: { basic: [] },
    currentCategory: 'basic',
    menuRendered: false,

    __init__: function() {
        try {
            this.loadSavedCategory();
            this.loadMenuConfig().then(() => {
                ui.menu.load().then(L.bind(this.render, this));
            });
        } catch (e) {
            console.debug('Init error:', e);
        }
        try { this.ensureFirewallInclude(); } catch (e) { console.debug('ensureFirewallInclude error:', e); }
        try { this.startNetSpeedMonitor(); } catch (e) { console.debug('startNetSpeedMonitor error:', e); }
    },

    loadMenuConfig: function() {
        return new Promise((resolve) => {
            fs.read('/etc/config/kucat').then((content) => {
                var basicMenus = [];
                var lines = content.split('\n');
                lines.forEach(line => {
                    var match = line.match(/list item ['"](.+)['"]/);
                    if (match) basicMenus.push(match[1]);
                });
                if (basicMenus.length > 0) {
                    this.menuCategories.basic = basicMenus;
                } else {
                    this.menuCategories.basic = this.getDefaultBasicMenus();
                }
                resolve();
            }).catch(() => {
                this.menuCategories.basic = this.getDefaultBasicMenus();
                resolve();
            });
        });
    },

    getDefaultBasicMenus: function() {
        return [
            'status/overview',
            'status/realtime',
            'netwizard',
            'system/system',
            'system/admin',
            'system/partexp',
            'system/advancedplus',
            'system/ota',
            'system/reboot',
            'system/poweroffdevice',
            'system/ttyd',
            'system/kucat-config',
            'services/passwall',
            'control/eqosplus',
            'control/timecontrol',
            'control/watchdog',
            'control/taskplan',
            'network/firewall',
            'network/netspeedtest',
            'network/network',
            'network/firewall',
        ];
    },

    loadSavedCategory: function() {
        try {
            const savedCategory = localStorage.getItem('luci-menu-kucat');
            if (savedCategory === 'basic' || savedCategory === 'allmenu') {
                this.currentCategory = savedCategory;
            }
        } catch (e) {
            console.debug('Load category error:', e);
        }
    },

    render: function(tree) {
        try {
            var node = tree, url = '';
            this.renderModeMenu(tree);
            this.hideAllMenus();

            if (L.env.dispatchpath.length >= 3) {
                for (var i = 0; i < 3 && node; i++) {
                    node = node.children[L.env.dispatchpath[i]];
                    url = url + (url ? '/' : '') + L.env.dispatchpath[i];
                }
                if (node) this.renderTabMenu(node, url);
            }

            this.initSidebar();
            this.hideLoading();
            this.initResponsive();

            setTimeout(() => {
                try { this.addCategorySwitchButton(); }
                catch (e) { console.debug('Add category button error:', e); }
            }, 100);

            this.menuRendered = true;

            setTimeout(() => {
                try { this.applyCategoryFilter(this.currentCategory); }
                catch (e) { console.debug('Apply category filter error:', e); }
            }, 150);

        } catch (e) {
            console.debug('Render error:', e);
        }
    },

    hideAllMenus: function() {
        try {
            const existingStyle = document.getElementById('menu-hide-style');
            if (existingStyle) existingStyle.remove();
            const style = document.createElement('style');
            style.id = 'menu-hide-style';
            style.textContent = '#mainmenu .nav > li { display: none !important; }';
            document.head.appendChild(style);
        } catch (e) {
            console.debug('Hide menus error:', e);
        }
    },

    showMenus: function() {
        try {
            const hideStyle = document.getElementById('menu-hide-style');
            if (hideStyle) hideStyle.remove();
        } catch (e) {
            console.debug('Show menus error:', e);
        }
    },

    addCategorySwitchButton: function() {
        try {
            const logoutContainer = document.querySelector('.logout-container') ||
                                   document.querySelector('.pull-right') ||
                                   document.querySelector('header .right') ||
                                   document.querySelector('.main-right .pull-right');
            if (logoutContainer) this.insertSwitchButton(logoutContainer);
        } catch (e) {
            console.debug('Add category button error:', e);
        }
    },

    insertSwitchButton: function(container) {
        if (!container) return;
        try {
            if (container.querySelector('.category-switch')) return;
            const switchBtn = E('a', {
                'href': '#',
                'class': 'category-switch',
                'title': this.currentCategory === 'basic' ? _('Switch to Full Menus') : _('Switch to Custom Menus')
            }, [
                E('span', {
                    'class': 'switch-icon ' + (this.currentCategory === 'basic' ? 'icon-allmenu' : 'icon-basic')
                })
            ]);
            switchBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.toggleCategory();
            });
            const logoutBtn = container.querySelector('a[href*="logout"], a[href*="sysauth"]');
            if (logoutBtn) container.insertBefore(switchBtn, logoutBtn);
            else container.appendChild(switchBtn);
        } catch (e) {
            console.debug('Insert button error:', e);
        }
    },

    toggleCategory: function() {
        try {
            const newCategory = this.currentCategory === 'basic' ? 'allmenu' : 'basic';
            this.switchCategory(newCategory);
            const switchBtn = document.querySelector('.category-switch');
            if (switchBtn) {
                const iconSpan = switchBtn.querySelector('.switch-icon');
                if (iconSpan) {
                    iconSpan.className = 'switch-icon ' + (newCategory === 'basic' ? 'icon-allmenu' : 'icon-basic');
                }
                switchBtn.title = newCategory === 'basic' ? _('Switch to Full Menus') : _('Switch to Custom Menus');
            }
        } catch (e) {
            console.debug('Toggle category error:', e);
        }
    },

    switchCategory: function(category) {
        if (category === this.currentCategory) return;
        try {
            this.currentCategory = category;
            localStorage.setItem('luci-menu-kucat', category);
            this.applyCategoryFilter(category);
        } catch (e) {
            console.debug('Switch category error:', e);
        }
    },

    isBasicMenu: function(menuPath) {
        try {
            if (!menuPath || !this.menuCategories || !this.menuCategories.basic) return false;
            return this.menuCategories.basic.some(basicPath => basicPath === menuPath);
        } catch (e) {
            return false;
        }
    },

    applyCategoryFilter: function(category) {
        try {
            this.showMenus();
            const allMenuItems = document.querySelectorAll('#mainmenu .nav > li, #mainmenu .slide-menu li');
            const menuPaths = new Map();
            allMenuItems.forEach(item => {
                try {
                    const link = item.querySelector('a');
                    if (!link) return;
                    const href = link.getAttribute('href');
                    if (!href) return;
                    const pathMatch = href.match(/\/admin\/(.+)/);
                    if (pathMatch) menuPaths.set(item, pathMatch[1]);
                } catch (e) {}
            });

            if (category === 'basic') {
                allMenuItems.forEach(item => {
                    try {
                        const fullPath = menuPaths.get(item);
                        if (!fullPath) { item.style.display = 'none'; return; }
                        item.style.display = this.isBasicMenu(fullPath) ? 'block' : 'none';
                    } catch (e) {}
                });
                this.ensureParentMenusVisible();
            } else {
                allMenuItems.forEach(item => { item.style.display = 'block'; });
            }
            this.ensureCurrentMenuVisible();
        } catch (e) {
            console.debug('Apply category filter error:', e);
        }
    },

    ensureParentMenusVisible: function() {
        try {
            const slideMenus = document.querySelectorAll('#mainmenu .slide-menu');
            slideMenus.forEach(slideMenu => {
                const hasVisibleChildren = Array.from(slideMenu.children).some(child =>
                    child.style.display !== 'none'
                );
                if (hasVisibleChildren) {
                    const parentLi = slideMenu.closest('li.slide');
                    if (parentLi) parentLi.style.display = 'block';
                }
            });
        } catch (e) {
            console.debug('Ensure parent menus visible error:', e);
        }
    },

    ensureCurrentMenuVisible: function() {
        try {
            const currentPath = window.location.pathname;
            const menuItems = document.querySelectorAll('#mainmenu .nav > li, #mainmenu .slide-menu li');
            menuItems.forEach(item => {
                const link = item.querySelector('a');
                if (!link) return;
                const href = link.getAttribute('href');
                if (href && currentPath.includes(href)) {
                    item.style.display = 'block';
                    let parent = item.parentElement?.closest('li.slide');
                    while (parent) {
                        parent.style.display = 'block';
                        parent = parent.parentElement?.closest('li.slide');
                    }
                    if (item.classList.contains('slide')) {
                        item.classList.add('active');
                        const slideMenu = item.querySelector('.slide-menu');
                        if (slideMenu) slideMenu.style.display = 'block';
                    }
                }
            });
        } catch (e) {
            console.debug('Ensure menu visible error:', e);
        }
    },

    extractMenuName: function(link) {
        try {
            const href = link.getAttribute('href');
            if (!href) return '';
            const matches = href.match(/\/([^\/]+)$/);
            return matches ? matches[1] : '';
        } catch (e) {
            return '';
        }
    },

    getMenuIcon: function(menuName) {
        return this.menuIcons[menuName] || this.defaultIcon;
    },

    generateMenuIconClass: function(menuName) {
        const iconName = this.getMenuIcon(menuName);
        return `menu-icon-${iconName}`;
    },

    initSidebar: function() {
        try {
            var showSide = document.querySelector('.showSide');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (showSide) showSide.addEventListener('click', L.bind(this.toggleSidebar, this));
            if (darkMask) darkMask.addEventListener('click', L.bind(this.toggleSidebar, this));
            if (mainRight) mainRight.addEventListener('click', L.bind(this.handleMainClick, this));
        } catch (e) {
            console.debug('Init sidebar error:', e);
        }
    },

    initResponsive: function() {
        try {
            if (window.innerWidth <= 920) this.closeSidebar();
            let resizeTimeout;
            window.addEventListener('resize', L.bind(function() {
                clearTimeout(resizeTimeout);
                resizeTimeout = setTimeout(() => {
                    try { this.handleResize(); }
                    catch (e) { console.debug('Resize handler error:', e); }
                }, 100);
            }, this));
        } catch (e) {
            console.debug('Init responsive error:', e);
        }
    },

    handleResize: function() {
        try {
            var width = window.innerWidth;
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var switchBtn = document.querySelector('.category-switch');

            if (width > 920) {
                if (mainLeft) {
                    mainLeft.style.width = '';
                    mainLeft.style.visibility = 'visible';
                }
                if (darkMask) {
                    darkMask.style.visibility = 'hidden';
                    darkMask.style.opacity = '0';
                }
                if (switchBtn) switchBtn.style.display = 'inline-flex';
                this.applyCategoryFilter(this.currentCategory);
            } else {
                this.closeSidebar();
            }
        } catch (e) {
            console.debug('Handle resize error:', e);
        }
    },

    toggleSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            if (!mainLeft || !darkMask) return;
            var isOpen = mainLeft.style.width !== '0px' && mainLeft.style.width !== '0';
            if (isOpen) this.closeSidebar();
            else this.openSidebar();
        } catch (e) {
            console.debug('Toggle sidebar error:', e);
        }
    },

    handleMainClick: function(ev) {
        try {
            if (window.innerWidth <= 920 && document.body.classList.contains('sidebar-open')) {
                if (!ev.target.closest('.showSide')) {
                    this.closeSidebar();
                    ev.stopPropagation();
                }
            }
        } catch (e) {
            console.debug('Main click error:', e);
        }
    },

    openSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (mainLeft) {
                mainLeft.style.width = '15rem';
                mainLeft.style.visibility = 'visible';
            }
            if (darkMask) {
                darkMask.style.visibility = 'visible';
                darkMask.style.opacity = '1';
            }
            if (mainRight) mainRight.style.overflowY = 'hidden';
            document.body.classList.add('sidebar-open');
        } catch (e) {
            console.debug('Open sidebar error:', e);
        }
    },

    closeSidebar: function() {
        try {
            var mainLeft = document.querySelector('.main-left');
            var darkMask = document.querySelector('.darkMask');
            var mainRight = document.querySelector('.main-right');
            if (mainLeft) {
                mainLeft.style.width = '0';
                mainLeft.style.visibility = 'hidden';
            }
            if (darkMask) {
                darkMask.style.visibility = 'hidden';
                darkMask.style.opacity = '0';
            }
            if (mainRight) mainRight.style.overflowY = 'auto';
            document.body.classList.remove('sidebar-open');
        } catch (e) {
            console.debug('Close sidebar error:', e);
        }
    },

    hideLoading: function() {
        try {
            var loading = document.querySelector('.main > .loading');
            if (loading) {
                loading.style.opacity = '0';
                loading.style.visibility = 'hidden';
                setTimeout(() => {
                    if (loading && loading.parentNode) loading.parentNode.removeChild(loading);
                }, 300);
            }
        } catch (e) {
            console.debug('Hide loading error:', e);
        }
    },

    handleMenuExpand: function(ev) {
        try {
            var target = ev.target;
            var slideItem = target.parentNode;
            var slideMenu = target.nextElementSibling;
            ev.preventDefault();
            ev.stopPropagation();
            if (!slideMenu || !slideMenu.classList.contains('slide-menu')) return;
            var isActive = slideItem.classList.contains('active');
            var allSlideItems = document.querySelectorAll('.main .main-left .nav > li.slide');
            allSlideItems.forEach(function(item) {
                if (item !== slideItem) {
                    var otherMenu = item.querySelector('.slide-menu');
                    if (otherMenu && otherMenu.style.display !== 'none') {
                        item.classList.remove('active');
                        item.querySelector('a.menu').classList.remove('active');
                        KucatAnimations.slideUp(otherMenu, 'fast');
                    }
                }
            });
            if (isActive) {
                slideItem.classList.remove('active');
                target.classList.remove('active');
                KucatAnimations.slideUp(slideMenu, 'fast');
            } else {
                slideItem.classList.add('active');
                target.classList.add('active');
                KucatAnimations.slideDown(slideMenu, 'fast');
            }
            target.blur();
        } catch (e) {
            console.debug('Menu expand error:', e);
        }
    },

    renderMainMenu: function(tree, url, level) {
        try {
            var currentLevel = (level || 0) + 1;
            var ul = E('ul', { 'class': level ? 'slide-menu' : 'nav' });
            var children = ui.menu.getChildren(tree);
            if (children.length === 0 || currentLevel > 2) return E([]);

            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var isActive = this.isMenuItemActive(child, tree, currentLevel);
                var submenu = this.renderMainMenu(child, url + '/' + child.name, currentLevel);
                var hasChildren = submenu.children.length > 0;
                var slideClass = hasChildren ? 'slide' : '';
                var menuClass = hasChildren ? 'menu' : '';

                if (isActive) {
                    slideClass += ' active';
                    menuClass += ' active';
                    ul.classList.add('active');
                }
                if (currentLevel === 1) {
                    const iconClass = this.generateMenuIconClass(child.name);
                    menuClass += ' ' + iconClass;
                }

                var menuItem = E('li', { 'class': slideClass.trim() }, [
                    E('a', {
                        'href': L.url(url, child.name),
                        'click': (currentLevel === 1 && hasChildren) ?
                                 ui.createHandlerFn(this, 'handleMenuExpand') : null,
                        'class': menuClass.trim(),
                        'data-title': child.title.replace(/ /g, '_'),
                    }, [_(child.title)]),
                    submenu
                ]);
                ul.appendChild(menuItem);
            }

            if (currentLevel === 1) {
                var container = document.querySelector('#mainmenu');
                if (container) {
                    container.appendChild(ul);
                    container.style.display = '';
                }
            }
            return ul;
        } catch (e) {
            console.debug('Render main menu error:', e);
            return E([]);
        }
    },

    isMenuItemActive: function(child, parent, level) {
        try {
            return (L.env.dispatchpath[level] === child.name) &&
                   (L.env.dispatchpath[level - 1] === parent.name);
        } catch (e) {
            return false;
        }
    },

    renderModeMenu: function(tree) {
        try {
            var ul = document.querySelector('#modemenu');
            var children = ui.menu.getChildren(tree);
            if (!ul) return;
            for (var i = 0; i < children.length; i++) {
                var isActive = (L.env.requestpath.length ?
                    children[i].name == L.env.requestpath[0] : i == 0);
                ul.appendChild(E('li', {}, [
                    E('a', {
                        'href': L.url(children[i].name),
                        'class': isActive ? 'active' : null
                    }, [_(children[i].title)])
                ]));
                if (isActive) this.renderMainMenu(children[i], children[i].name);
                if (i > 0 && i < children.length - 1) {
                    ul.appendChild(E('li', {'class': 'divider'}, [E('span')]));
                }
            }
            if (children.length > 1) ul.parentElement.style.display = '';
        } catch (e) {
            console.debug('Render mode menu error:', e);
        }
    },

    renderTabMenu: function(tree, url, level) {
        try {
            var container = document.querySelector('#tabmenu');
            var currentLevel = (level || 0) + 1;
            var ul = E('ul', { 'class': 'tabs' });
            var children = ui.menu.getChildren(tree);
            var activeNode = null;
            if (children.length === 0 || !container) return E([]);

            for (var i = 0; i < children.length; i++) {
                var child = children[i];
                var isActive = (L.env.dispatchpath[currentLevel + 2] === child.name);
                var activeClass = isActive ? ' active' : '';
                var className = 'tabmenu-item-%s %s'.format(child.name, activeClass);
                ul.appendChild(E('li', { 'class': className.trim() }, [
                    E('a', { 'href': L.url(url, child.name) }, [_(child.title)])
                ]));
                if (isActive) activeNode = child;
            }
            container.appendChild(ul);
            container.style.display = '';
            if (activeNode) {
                container.appendChild(this.renderTabMenu(
                    activeNode, url + '/' + activeNode.name, currentLevel
                ));
            }
            return ul;
        } catch (e) {
            console.debug('Render tab menu error:', e);
            return E([]);
        }
    },

    // ==================== 网速监控（自动降级） ====================

    startNetSpeedMonitor: function() {
        try {
            if (speed_interval) {
                clearInterval(speed_interval);
                speed_interval = null;
            }
            this.renderSpeedWidget(null, null, 'probing');
            this.probeRateSources().then(L.bind(function(source) {
                activeRateSource = source;
                console.debug('Active rate source:', source);
                this.fetchWanSpeed();
                speed_interval = setInterval(L.bind(this.fetchWanSpeed, this), 3000);
            }, this));
        } catch (e) {
            console.debug('Start net speed monitor error:', e);
        }
    },
probeRateSources: function() {
    var self = this;

    // 带超时的探测链：任一探测成功或超时都会 resolve
    var timeout = new Promise(function(resolve) {
        setTimeout(function() { resolve('proc'); }, 5000);
    });

    var chain = this.probeClientRates()
        .then(function() { return 'client-rates'; })
        .catch(function() {
            return self.probeNftFallback()
                .then(function() { return 'nft'; })
                .catch(function() {
                    return self.probeConntrack()
                        .then(function() { return 'conntrack'; })
                        .catch(function() { return 'proc'; });
                });
        });

    return Promise.race([chain, timeout]);
},
probeClientRates: function() {
    // 用空地址数组探测服务是否响应，不依赖任何 DHCP 租约
    // luci.client-rates 对空数组会返回 { rates: {} }（空但字段存在）
    return callClientRates([]).then(function(r) {
        if (r && typeof r === 'object' && r.rates !== undefined) {
            return r;
        }
        throw new Error('client-rates returned unexpected: ' + JSON.stringify(r));
    });
},

probeNftFallback: function() {
    return fs.exec('/usr/sbin/nft', ['list', 'table', 'inet', 'wan_acct'])
        .then(function(res) {
            if (res && res.code === 0) {
                this._wan_acct_method = 'nft';
                return res;
            }
            throw new Error('nft wan_acct missing');
        }.bind(this));
},

probeConntrack: function() {
    return fs.read('/proc/net/nf_conntrack').then(function(content) {
        if (content && content.length > 0) return content;
        throw new Error('conntrack empty');
    });
},

// ★ 新增：兼容两种 DHCP 返回结构
extractLeases: function(data) {
    if (!data) return [];
    // 结构 A：{ dhcp_leases: [...] }
    if (Array.isArray(data.dhcp_leases)) return data.dhcp_leases;
    // 结构 B：{ '': { dhcp_leases: [...] } }
    if (data[''] && Array.isArray(data[''].dhcp_leases)) return data[''].dhcp_leases;
    return [];
},
 

fetchWanSpeed: function() {
    // ★ 读全局连接数（模块级变量，与 processWanSpeed 对齐）
    fs.read('/proc/sys/net/netfilter/nf_conntrack_count')
        .then(function(c) {
            var n = parseInt((c || '').trim(), 10);
            if (!isNaN(n)) _conntrack_count_global = n;   // ← 去掉 self.
        }).catch(function() {});

    if (activeRateSource === 'client-rates') return this.fetchViaClientRates();
    if (activeRateSource === 'nft')          return this.fetchViaNftFallback();
    if (activeRateSource === 'conntrack')    return this.fetchViaConntrack();
    if (activeRateSource === 'proc')         return this.fetchViaProcNetDev();
},


fetchViaClientRates: function() {
    var self = this;

    Promise.all([
        callDHCPLeases().catch(function() { return {}; }),
        fs.exec('/usr/libexec/luci-arp', []).catch(function() { return { stdout: '' }; })
    ]).then(function(results) {
        var d = results[0];
        var arpRes = results[1];
        var leases = self.extractLeases(d);
        var addresses = [];

        // 1. DHCP 租约
        leases.forEach(function(lease) {
            if (lease && lease.ipaddr) addresses.push(lease.ipaddr);
            if (lease && Array.isArray(lease.ipaddrs)) {
                lease.ipaddrs.forEach(function(ip) { addresses.push(ip); });
            }
        });

        // 2. ARP 表（补充静态 IP 客户端、DHCP 租约过期的客户端）
        if (arpRes && arpRes.stdout) {
            arpRes.stdout.split('\n').forEach(function(line) {
                var f = line.trim().split(/\s+/);
                if (f.length >= 1 && /^\d+\.\d+\.\d+\.\d+$/.test(f[0])) {
                    addresses.push(f[0]);
                }
            });
        }

        // 3. 去重
        addresses = addresses.filter(function(ip, idx, arr) {
            return arr.indexOf(ip) === idx;
        });

        if (!addresses.length) {
            console.debug('fetchViaClientRates: no addresses, skip');
            return null;
        }
        return callClientRates(addresses.slice(0, 1024));
    }).then(function(data) { 
    if (!data || !data.rates) return;

    var totalUp = 0, totalDown = 0, onlineCount = 0;

    // ★ 连接数：从 data.connections 按 MAC 求和
    var totalConns = 0;
    if (data.connections) {
        Object.keys(data.connections).forEach(function(mac) {
            totalConns += Number(data.connections[mac] || 0);
        });
    }

    Object.keys(data.rates).forEach(function(ip) {
        var r = data.rates[ip];
        if (r && r.ready) {
            totalUp   += Number(r.upload   || 0);
            totalDown += Number(r.download || 0);
            onlineCount++;
        }
    });

    if (onlineCount > 0) {
        speed_online_count = onlineCount;
        self.processWanSpeed({
            direct: true,
            up: totalUp,
            down: totalDown,
            connections: totalConns      // ★ 传连接数
        });
    } else {
        console.debug('fetchViaClientRates: ready=0, addresses=' + addresses.length);
    }
});
},


    fetchViaNftFallback: function() {
        var self = this;
        fs.exec('/usr/sbin/nft', ['list', 'counters', 'table', 'inet', 'wan_acct'])
            .then(function(res) {
                if (!res || res.code !== 0 || !res.stdout) return;
                var down = null, up = null, current = null;
                res.stdout.split('\n').forEach(function(line) {
                    var m1 = line.match(/counter\s+(\S+)\s*\{/);
                    if (m1) { current = m1[1]; return; }
                    var m2 = line.match(/bytes\s+(\d+)/);
                    if (m2 && current) {
                        if (current === 'wan_down') down = parseInt(m2[1], 10);
                        if (current === 'wan_up')   up   = parseInt(m2[1], 10);
                        current = null;
                    }
                });
                if (down !== null && up !== null) {
                    self.processWanSpeed({ direct: false, up: up, down: down });
                }
            })
            .catch(function(e) {
                console.debug('fetchViaNftFallback error:', e);
            });
    },

    fetchViaConntrack: function() {
        var self = this;
        var getPrefix = function() {
            if (cachedLanPrefix) return Promise.resolve(cachedLanPrefix);
            return callDHCPLeases().then(function(data) {
                var leases = (data && data.dhcp_leases) || [];
                var prefix = '192.168.1.';
                if (leases.length && leases[0].ipaddr) {
                    var p = leases[0].ipaddr.split('.');
                    if (p.length === 4) prefix = p.slice(0, 3).join('.') + '.';
                }
                cachedLanPrefix = prefix;
                return prefix;
            }).catch(function() { return '192.168.1.'; });
        };
        getPrefix().then(function(prefix) {
            return fs.read('/proc/net/nf_conntrack').then(function(content) {
                if (!content) return { up: 0, down: 0 };
                var up = 0, down = 0;
                content.split('\n').forEach(function(line) {
                    var bytesMatch = line.match(/bytes=(\d+)/);
                    if (!bytesMatch) return;
                    var bytes = Number(bytesMatch[1]);
                    if (line.indexOf('src=' + prefix) !== -1) up += bytes;
                    if (line.indexOf('dst=' + prefix) !== -1) down += bytes;
                });
                return { up: up, down: down };
            });
        }).then(function(data) {
            if (data) self.processWanSpeed({ direct: false, up: data.up, down: data.down });
        }).catch(function(e) {
            console.debug('fetchViaConntrack error:', e);
        });
    },

    fetchViaProcNetDev: function() {
        var self = this;
        fs.read('/proc/net/dev').then(function(content) {
            if (!content) return;
            var targets = ['br-lan', 'wan'];
            var up = 0, down = 0;
            content.split('\n').forEach(function(line) {
                var parts = line.trim().split(/\s+/);
                var iface = (parts[0] || '').replace(':', '');
                if (targets.indexOf(iface) === -1) return;
                var rx = Number(parts[1]);
                var tx = Number(parts[9]);
                if (!isNaN(rx)) down += rx;
                if (!isNaN(tx)) up += tx;
            });
            self.processWanSpeed({ direct: false, up: up, down: down });
        }).catch(function(e) {
            console.debug('fetchViaProcNetDev error:', e);
        });
    },

processWanSpeed: function(data) {
    var rx_rate = null, tx_rate = null;
    if (data.direct) {
        rx_rate = data.down;
        tx_rate = data.up;
    } else {
        var now = Date.now();
        var diff = (now - speed_last_time) / 1000;
        if (diff <= 0 || diff > 30) diff = 1;
        if (speed_last_stats && speed_last_time > 0) {
            rx_rate = Math.max(0, (data.down - speed_last_stats.down) / diff);
            tx_rate = Math.max(0, (data.up - speed_last_stats.up) / diff);
        }
        speed_last_stats = { up: data.up, down: data.down };
        speed_last_time = now;
    }

    // ★ 连接数：优先 data.connections（client-rates），否则全局
    this._conntrack_count = (data.connections != null)
        ? data.connections
        : _conntrack_count_global;

    this.renderSpeedWidget(rx_rate, tx_rate, activeRateSource);
},

    
    buildSpeedTooltipHtml: function() {
    var lines = [];

    // 数据源
    var sourceLabel = {
        'client-rates': 'client-rates',
        'nft':          'nftables (wan_acct)',
        'conntrack':    'nf_conntrack',
        'proc':         '/proc/net/dev'
    }[activeRateSource] || activeRateSource || '探测中';
    // lines.push('<div><b>' +_('Protocol')+':</b> ' + sourceLabel + '</div>');

    // 协议
    // if (activeRateSource === 'nft') {
     //    lines.push('<div><b>' +_('Protocol')+'2:</b> nftables</div>');
   //  } else if (activeRateSource === 'client-rates') {
    //     var proto = this._wan_acct_method;
   //      if (proto) lines.push('<div><b>备用协议:</b> ' + proto + '</div>');
   //  }

    if (this._conntrack_count != null) {
    lines.push('<div><b>' +_('Connection count')+':</b> ' + this._conntrack_count + '</div>');
    }

    // 在线机器数
    if (speed_online_count > 0) {
        lines.push('<div><b>' +_('Online Users')+':</b> ' + speed_online_count + ' 台</div>');
    }
    // 当前速率
    var rx = this._last_rx_rate;
    var tx = this._last_tx_rate;
    if (rx !== null || tx !== null) {
        lines.push('<div><b>' + _('Download')+':</b> ' + this.formatSpeed(rx) + '</div>');
        lines.push('<div><b>' + _('Upload')+':</b> ' + this.formatSpeed(tx) + '</div>');
    }

    return lines.join('');
},
    
    
    formatSpeed: function(bytesPerSec) {
        if (bytesPerSec === null || bytesPerSec === undefined)
            return _('...');
        var units = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];
        var i = 0;
        while (bytesPerSec >= 1024 && i < units.length - 1) {
            bytesPerSec /= 1024;
            i++;
        }
        return bytesPerSec.toFixed(1) + ' ' + units[i];
    },

    renderSpeedWidget: function(rx_rate, tx_rate, sourceLabel) {
    this._last_rx_rate = rx_rate;
    this._last_tx_rate = tx_rate;
        var widget = document.getElementById('kucat-net-speed');
        if (!widget) {
            if (!document.getElementById('kucat-net-speed-style')) {
                var style = document.createElement('style');
                style.id = 'kucat-net-speed-style';
                style.textContent = [
    '.kucat-net-speed-box{',
    '  position:relative;',                    // ← 新增：作为 hover 面板的定位父级
    '  display:inline-flex;align-items:center;gap:12px;',
    '  padding:6px 12px;border-radius:6px;font-size:14px;',
    '  margin-right:10px;white-space:nowrap;background:rgba(0,0,0,.15);',
    '}',
    '.kucat-net-speed-box .rx{color:#31e1ffbd;font-weight:500;}',
    '.kucat-net-speed-box .tx{color:#49eb75;font-weight:500;}',
    // ★ 新增：hover 面板，默认隐藏
    '.kucat-net-speed-box .hover-info{',
    '  display:none;',
    '  position:absolute;top:100%;right:0;margin-top:6px;',
    '  background:rgba(0,0,0,.92);color:#fff;',
    '  padding:8px 12px;border-radius:6px;',
    '  font-size:12px;line-height:1.6;white-space:nowrap;',
    '  box-shadow:0 4px 12px rgba(0,0,0,.3);',
    '  z-index:9999;text-align:left;',
    '}',
    // ★ 新增：悬停时显示
    '.kucat-net-speed-box:hover .hover-info{display:block;}',
    '@media(max-width:768px){',
    '  .kucat-net-speed-box{font-size:13px;padding:2px 6px;gap:6px;}',
    '  .kucat-net-speed-box .hover-info{display:none !important;}',  // 移动端不显示
    '}'
].join('');
                document.head.appendChild(style);
            }
            var anchor = document.querySelector('#indicators');
            if (!anchor) anchor = document.querySelector('.logout-container');
            if (!anchor) anchor = document.querySelector('header .right');
            if (!anchor) anchor = document.querySelector('.pull-right');
            if (!anchor) anchor = document.querySelector('header');
            if (!anchor) return;

            widget = document.createElement('div');
            widget.id = 'kucat-net-speed';
widget.innerHTML = '<div class="kucat-net-speed-box">' +
    '<span class="rx">↓ -</span>' +
    '<span class="tx">↑ -</span>' +
    '<div class="hover-info"></div>' + 
    '</div>';

            if (anchor.parentNode) anchor.parentNode.insertBefore(widget, anchor);
            else anchor.appendChild(widget);
        }
        var src_el = widget.querySelector('.src');
        if (src_el && sourceLabel) src_el.textContent = '[' + sourceLabel + ']';
        var rx_el = widget.querySelector('.rx');
        var tx_el = widget.querySelector('.tx');
        if (rx_el) rx_el.textContent = '↓ ' + this.formatSpeed(rx_rate);
        if (tx_el) tx_el.textContent = '↑ ' + this.formatSpeed(tx_rate);
	var info_el = widget.querySelector('.hover-info');
if (info_el) {
    info_el.innerHTML = this.buildSpeedTooltipHtml();
}

    },

    ensureFirewallInclude: function() {
        var scriptPath = '/etc/kucat-wan-acct.sh';
        var cmd = [
            'path=$(uci -q get firewall.wan_traffic_acct.path 2>/dev/null)',
            'if [ "$path" = "' + scriptPath + '" ]; then exit 0; fi',
            'uci set firewall.wan_traffic_acct=include',
            'uci set firewall.wan_traffic_acct.enabled=1',
            'uci set firewall.wan_traffic_acct.type=script',
            'uci set firewall.wan_traffic_acct.path=' + scriptPath,
            'uci set firewall.wan_traffic_acct.reload=1',
            'uci commit firewall && (/etc/init.d/firewall reload >/dev/null 2>&1 &)'
        ].join('\n');
        return fs.exec('/bin/sh', ['-c', cmd])
            .then(function(res) {
                if (res.code !== 0) {
                    console.debug('ensureFirewallInclude exit=' + res.code, res.stderr);
                }
            })
            .catch(function(e) {
                console.debug('ensureFirewallInclude error:', e);
            });
    }
});