'use strict';
'require view';
'require poll';
'require fs';
'require rpc';
'require uci';
'require ui';

var COLLECT_SCRIPT = '/usr/share/onliner/onliner.sh';
var SCAN_SCRIPT = '/usr/share/onliner/onliner-scan.sh';
var SCAN_STATUS = '/tmp/onliner.scan.status';

var POLL_INTERVAL = 5;
var SCAN_STATUS_INTERVAL = 3;
var ALIAS_MAXLEN = 64;

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

var callUciCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ]
});

function normalizeMac(mac) {
	return String(mac || '').toUpperCase();
}

function compareIPv4(a, b) {
	var left = a.split('.').map(Number);
	var right = b.split('.').map(Number);

	for (var i = 0; i < 4; i++)
		if (left[i] !== right[i])
			return left[i] - right[i];

	return 0;
}

/*
 * Parse the tab separated output of onliner.sh:
 *
 *   <mac> <TAB> <interface> <TAB> <address> <TAB> <hostname>
 *
 * The same MAC may occur several times (one line per IPv4/IPv6 address).
 * Hostnames from luci-rpc host hints are used as a fallback for static
 * leases which do not appear in /tmp/dhcp.leases.  User defined aliases
 * are keyed by MAC address and loaded from /etc/config/onliner.
 */
function parseHosts(result, hints, aliases) {
	var hostMap = {};
	var hintMap = {};
	var stdout = (result && typeof result.stdout === 'string') ? result.stdout : '';

	Object.keys(hints || {}).forEach(function(mac) {
		hintMap[normalizeMac(mac)] = hints[mac];
	});

	stdout.split(/\r?\n/).forEach(function(line) {
		if (line === '')
			return;

		var fields = line.split('\t');

		if (fields.length < 3)
			return;

		var mac = normalizeMac(fields[0]);

		if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(mac))
			return;

		var device = (fields[1] || '').trim();
		var address = (fields[2] || '').trim();
		var hostname = (fields[3] || '').trim();

		if (hostname === '*')
			hostname = '';

		if (address === '')
			return;

		var host = hostMap[mac];

		if (!host) {
			host = hostMap[mac] = {
				mac: mac,
				name: hostname,
				alias: (aliases && aliases[mac]) || '',
				devices: [],
				ipv4: [],
				ipv6: []
			};
		}

		if (!host.name && hostname)
			host.name = hostname;

		if (device && host.devices.indexOf(device) < 0)
			host.devices.push(device);

		if (address.indexOf(':') >= 0) {
			if (host.ipv6.indexOf(address) < 0)
				host.ipv6.push(address);
		}
		else if (host.ipv4.indexOf(address) < 0) {
			host.ipv4.push(address);
		}
	});

	var hosts = [];

	Object.keys(hostMap).forEach(function(mac) {
		var host = hostMap[mac];
		var hint = hintMap[mac];

		if (!host.name && hint && hint.name && hint.name !== '*')
			host.name = hint.name;

		host.alias = (aliases && aliases[mac]) || '';
		host.ipv4.sort(compareIPv4);
		host.ipv6.sort();
		hosts.push(host);
	});

	hosts.sort(function(a, b) {
		var left = a.ipv4.length ? a.ipv4[0] : null;
		var right = b.ipv4.length ? b.ipv4[0] : null;

		/* IPv4 hosts first, ordered numerically by their lowest IPv4 address. */
		if (left && right) {
			var diff = compareIPv4(left, right);

			if (diff !== 0)
				return diff;
		}
		else if (left) {
			return -1;
		}
		else if (right) {
			return 1;
		}
		else {
			var left6 = a.ipv6.length ? a.ipv6[0] : '';
			var right6 = b.ipv6.length ? b.ipv6[0] : '';

			if (left6 !== right6)
				return left6 < right6 ? -1 : 1;
		}

		var leftName = (a.alias || a.name || '').toLowerCase();
		var rightName = (b.alias || b.name || '').toLowerCase();

		if (leftName !== rightName)
			return leftName < rightName ? -1 : 1;

		return a.mac < b.mac ? -1 : (a.mac > b.mac ? 1 : 0);
	});

	return hosts;
}

function loadAliases() {
	var aliases = {};

	uci.sections('onliner', 'device').forEach(function(section) {
		var mac = normalizeMac(section.mac);
		var alias = (typeof section.alias === 'string') ? section.alias.trim() : '';

		if (mac && alias)
			aliases[mac] = alias;
	});

	return aliases;
}

function loadSettings() {
	var enabled = uci.get('onliner', 'settings', 'scan_enabled');
	var interval = parseInt(uci.get('onliner', 'settings', 'scan_interval'), 10);

	return {
		aliases: loadAliases(),
		scanEnabled: enabled !== '0',
		scanInterval: (interval >= 10 && interval <= 86400) ? interval : 60
	};
}

function parseScanStatus(status) {
	var parts = String(status || '').trim().split(/\s+/);

	return {
		state: parts[0] || '',
		timestamp: parts[1] || ''
	};
}

function ipLine(family, address) {
	return E('div', { 'style': 'margin-bottom:.15em;word-break:break-all' }, [
		E('span', {
			'style': 'display:inline-block;min-width:2.6em;color:#777;font-size:90%'
		}, family),
		address
	]);
}

function addressContent(host) {
	var lines = [];

	host.ipv4.forEach(function(address) {
		lines.push(ipLine('IPv4', address));
	});

	host.ipv6.forEach(function(address) {
		lines.push(ipLine('IPv6', address));
	});

	return lines.length ? E('div', {}, lines) : '-';
}

return view.extend({
	load: function() {
		return Promise.all([
			fs.exec('/bin/sh', [ COLLECT_SCRIPT ]).catch(function(err) {
				return {
					code: -1,
					stdout: '',
					stderr: err && err.message ? err.message : String(err)
				};
			}),
			L.resolveDefault(callHostHints(), {}),
			L.resolveDefault(uci.load('onliner').then(loadSettings), {}),
			L.resolveDefault(fs.read(SCAN_STATUS), '')
		]);
	},

	nameContent: function(host) {
		var children = [];

		if (host.alias) {
			children.push(E('strong', {
				'style': 'word-break:break-all'
			}, host.alias));

			if (host.name && host.name !== host.alias)
				children.push(E('div', {
					'style': 'color:#777;font-size:90%;word-break:break-all'
				}, host.name));
		}
		else {
			children.push(E('div', {
				'style': 'word-break:break-all'
			}, host.name || '-'));
		}

		children.push(E('div', { 'style': 'margin-top:.25em' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, 'handleEditAlias', host.mac)
			}, host.alias ? _('编辑别名') : _('设置别名'))
		]));

		return E('div', {}, children);
	},

	rowForHost: function(host) {
		return [
			this.nameContent(host),
			addressContent(host),
			host.mac
		];
	},

	update: function(table, summary, hosts, error) {
		var rows = hosts.map(function(host) {
			return this.rowForHost(host);
		}, this);

		this._table = table;
		this._summary = summary;
		this._hosts = hosts;
		this._error = error;

		cbi_update_table(table, rows,
			E('em', {}, error || _('当前无用户在线')));

		if (error) {
			summary.textContent = hosts.length
				? _('刷新失败，显示上次结果：%s。').format(error)
				: _('数据获取失败：%s。每 5 秒自动重试。').format(error);
		}
		else {
			summary.textContent = _('共 %d 台在线设备，最后更新：%s。')
				.format(hosts.length, new Date().toLocaleTimeString());
		}
	},

	refreshData: function() {
		if (!this._table)
			return Promise.resolve();

		return fs.exec('/bin/sh', [ COLLECT_SCRIPT ]).then(L.bind(function(result) {
			if (!result || result.code !== 0) {
				var message = (result && typeof result.stderr === 'string' &&
					result.stderr.trim()) || _('无法执行在线用户采集脚本');

				throw new Error(message);
			}

			this.update(this._table, this._summary,
				parseHosts(result, this._hints, this._aliases), null);
		}, this)).catch(L.bind(function(err) {
			this.update(this._table, this._summary, this._hosts || [],
				err && err.message ? err.message : String(err));
		}, this));
	},

	triggerScan: function() {
		return fs.exec('/bin/sh', [ SCAN_SCRIPT, 'start' ]).catch(function() {
			return null;
		});
	},

	pollScanStatus: function() {
		return L.resolveDefault(fs.read(SCAN_STATUS), '').then(L.bind(function(status) {
			var current = parseScanStatus(status);

			if (current.state === 'done' && current.timestamp &&
			    current.timestamp !== this._lastScanDone) {
				this._lastScanDone = current.timestamp;
				return this.refreshData();
			}

			return null;
		}, this));
	},

	handleEditAlias: function(mac, ev) {
		var current = (this._aliases && this._aliases[mac]) || '';

		var input = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': current,
			'maxlength': ALIAS_MAXLEN,
			'placeholder': _('留空则清除别名'),
			'style': 'width:100%'
		});

		var save = L.bind(function() {
			var value = String(input.value || '');

			if (value.replace(/[\r\n\t]+/g, ' ').trim().length > ALIAS_MAXLEN) {
				ui.addNotification(null,
					E('p', _('别名不能超过 %d 个字符').format(ALIAS_MAXLEN)),
					'error');
				return;
			}

			ui.hideModal();
			this.handleSaveAlias(mac, value);
		}, this);

		var modal = E('div', {}, [
			E('p', {}, _('MAC 地址：%s').format(mac)),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('设备别名')),
				E('div', { 'class': 'cbi-value-field' }, input)
			]),
			E('p', { 'class': 'cbi-value-description' },
				_('支持中文、空格和符号；留空保存可清除别名。')),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn',
					'click': function() { ui.hideModal(); }
				}, _('取消')),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-save',
					'click': save
				}, _('保存'))
			])
		]);

		input.addEventListener('keydown', function(ev) {
			if (ev.keyCode === 13) {
				ev.preventDefault();
				save();
			}
			else if (ev.keyCode === 27) {
				ev.preventDefault();
				ev.stopPropagation();
				ui.hideModal();
			}
		});

		ui.showModal(_('设置设备别名'), modal);
		window.setTimeout(function() {
			input.focus();
			input.select();
		}, 50);
	},

	handleSaveAlias: function(mac, value) {
		var alias = String(value || '').replace(/[\r\n\t]+/g, ' ').trim();

		if (alias.length > ALIAS_MAXLEN) {
			ui.addNotification(null,
				E('p', _('别名不能超过 %d 个字符').format(ALIAS_MAXLEN)),
				'error');
			return;
		}

		var section = null;
		var sections = uci.sections('onliner', 'device');

		for (var i = 0; i < sections.length; i++) {
			if (normalizeMac(sections[i].mac) === mac) {
				section = sections[i];
				break;
			}
		}

		if (!alias && !section) {
			this.applyAlias(mac, '');
			ui.addTimeLimitedNotification(null,
				E('p', _('设备别名已清除')), 3000, 'success');
			return;
		}

		if (!alias) {
			uci.remove('onliner', section['.name']);
		}
		else if (section) {
			uci.set('onliner', section['.name'], 'mac', mac);
			uci.set('onliner', section['.name'], 'alias', alias);
		}
		else {
			var sid = uci.add('onliner', 'device');
			uci.set('onliner', sid, 'mac', mac);
			uci.set('onliner', sid, 'alias', alias);
		}

		return uci.save().then(function() {
			return callUciCommit('onliner');
		}).then(L.bind(function() {
			this.applyAlias(mac, alias);
			ui.addTimeLimitedNotification(null,
				E('p', alias ? _('设备别名已保存') : _('设备别名已清除')),
				3000, 'success');
		}, this)).catch(function(err) {
			ui.addNotification(null,
				E('p', _('保存设备别名失败：%s').format(err && err.message ? err.message : err)),
				'error');
		});
	},

	applyAlias: function(mac, alias) {
		this._aliases = this._aliases || {};

		if (alias)
			this._aliases[mac] = alias;
		else
			delete this._aliases[mac];

		var hosts = this._hosts || [];

		for (var i = 0; i < hosts.length; i++)
			if (hosts[i].mac === mac)
				hosts[i].alias = alias;

		if (this._table)
			this.update(this._table, this._summary, hosts, this._error);
	},

	render: function(data) {
		var result = data[0] || {};
		var hints = data[1] || {};
		var settings = data[2] || {};
		var aliases = settings.aliases || {};
		var error = null;

		this._aliases = aliases;
		this._hints = hints;
		this._scanEnabled = settings.scanEnabled !== false;
		this._scanInterval = settings.scanInterval || 60;

		var initialScan = parseScanStatus(data[3]);
		this._lastScanDone = (initialScan.state === 'done') ? initialScan.timestamp : '';

		if (result.code !== 0) {
			error = ((typeof result.stderr === 'string') ? result.stderr.trim() : '') ||
				_('无法执行在线用户采集脚本');
		}

		var hosts = error ? [] : parseHosts(result, hints, aliases);

		var summary = E('div', { 'class': 'cbi-map-descr' },
			_('正在收集数据…'));

		var table = E('table', { 'id': 'onliner-table-ipv4', 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th col-4' }, _('设备名称')),
				E('th', { 'class': 'th col-5' }, _('IP 地址')),
				E('th', { 'class': 'th col-3' }, _('MAC 地址'))
			]),
			E('tr', { 'class': 'tr placeholder' }, [
				E('td', { 'class': 'td', 'colspan': 3 },
					E('em', {}, _('正在收集数据…')))
			])
		]);

		var container = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('在线用户')),
			E('div', { 'class': 'cbi-map-descr' },
				_('通过 ARP/NDP 邻居表统计在线设备，设备别名按 MAC 保存。点击设备名称下方的“设置别名”按钮可修改别名；静态 IPv4 扫描在后台执行，不会阻塞列表刷新。')),
			E('div', { 'class': 'cbi-section' }, [
				summary,
				E('div', { 'class': 'cbi-section-node' }, table)
			])
		]);

		this.update(table, summary, hosts, error);

		poll.add(L.bind(this.refreshData, this), POLL_INTERVAL);

		if (this._scanEnabled) {
			this.triggerScan();

			poll.add(L.bind(this.pollScanStatus, this), SCAN_STATUS_INTERVAL);
			poll.add(L.bind(this.triggerScan, this),
				Math.min(Math.max(this._scanInterval, 10), 60));
		}

		return container;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
