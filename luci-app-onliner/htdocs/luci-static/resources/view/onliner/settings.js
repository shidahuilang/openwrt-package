'use strict';
'require view';
'require form';
'require uci';
'require rpc';

var callUciCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ]
});

return view.extend({
	load: function() {
		return uci.load('onliner').then(function() {
			if (uci.sections('onliner', 'settings').length > 0)
				return null;

			uci.add('onliner', 'settings', 'settings');
			uci.set('onliner', 'settings', 'scan_enabled', '1');
			uci.set('onliner', 'settings', 'scan_interval', '60');

			return uci.save().then(function() {
				return callUciCommit('onliner');
			});
		}).catch(function() {
			return null;
		});
	},

	render: function() {
		var m = new form.Map('onliner', _('在线用户设置'),
			_('配置静态 IPv4 设备扫描。扫描在后台执行，不会阻塞在线设备列表的刷新；修改后返回“在线设备”页面生效。'));

		var s = m.section(form.NamedSection, 'settings', 'settings', _('扫描设置'));
		s.addremove = false;

		var o = s.option(form.Flag, 'scan_enabled', _('扫描静态 IPv4 设备'),
			_('开启后会定期扫描直连私网网段，用于发现没有经过 DHCP、手工配置静态 IP 的设备。关闭后只显示 ARP/NDP 邻居表中的设备。'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'scan_interval', _('扫描间隔（秒）'),
			_('两次扫描之间的最小间隔，范围 10 - 86400 秒。扫描在后台执行，32 个并发，单次最多 1024 个地址。'));
		o.datatype = 'range(10,86400)';
		o.default = '60';
		o.rmempty = false;
		o.placeholder = '60';

		return m.render();
	}
});
