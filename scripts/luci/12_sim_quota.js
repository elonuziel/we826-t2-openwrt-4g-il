'use strict';
'require baseclass';
'require fs';

var QUOTA_BYTES = 100 * 1000 * 1000 * 1000;
var RESET_DAY = 2;
var IFACE = 'usb0';

function fmtBytes(b) {
	if (b >= 1e9)
		return (b / 1e9).toFixed(2) + ' GB';
	if (b >= 1e6)
		return (b / 1e6).toFixed(1) + ' MB';
	return (b / 1e3).toFixed(0) + ' KB';
}

function nextResetInfo() {
	var now = new Date();
	var y = now.getFullYear();
	var m = now.getMonth();
	var target = new Date(y, m, RESET_DAY);
	if (now.getDate() >= RESET_DAY)
		target = new Date(y, m + 1, RESET_DAY);
	var today = new Date(y, m, now.getDate());
	var days = Math.round((target - today) / 86400000);
	var iso = target.getFullYear() + '-' +
		String(target.getMonth() + 1).padStart(2, '0') + '-' +
		String(target.getDate()).padStart(2, '0');
	return { days: days, date: iso };
}

return baseclass.extend({
	title: _('SIM Monthly Data (Cellcom 100 GB)'),

	load: function() {
		return L.resolveDefault(
			fs.exec('/usr/bin/vnstat', [ '-i', IFACE, '--json', 'm' ]),
			null
		);
	},

	render: function(res) {
		var rx = 0, tx = 0, updated = null, hasData = false;

		if (res && res.code === 0 && res.stdout) {
			try {
				var data = JSON.parse(res.stdout);
				var ifaces = Array.isArray(data.interfaces) ? data.interfaces : [];
				var iface = ifaces.find(function(i) { return i.name === IFACE; }) || ifaces[0];
				if (iface && iface.traffic) {
					var months = Array.isArray(iface.traffic.month) ? iface.traffic.month : [];
					var cur = months.length ? months[months.length - 1] : iface.traffic.total;
					if (cur) {
						rx = Number(cur.rx) || 0;
						tx = Number(cur.tx) || 0;
						hasData = true;
					}
					if (iface.updated && iface.updated.date && iface.updated.time) {
						var d = iface.updated.date, t = iface.updated.time;
						updated = String(d.year) + '-' +
							String(d.month).padStart(2, '0') + '-' +
							String(d.day).padStart(2, '0') + ' ' +
							String(t.hour).padStart(2, '0') + ':' +
							String(t.minute).padStart(2, '0');
					}
				}
			} catch (e) {}
		}

		var table = E('table', { 'class': 'table' });

		if (!hasData) {
			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, _('Waiting for first vnstat2 sample on %s...').format(IFACE))
			]));
			return table;
		}

		var total = rx + tx;
		var pct = (total / QUOTA_BYTES) * 100;
		var barPct = Math.min(100, Math.max(0, pct));
		var rem = Math.max(0, QUOTA_BYTES - total);
		var barColor = pct >= 90 ? '#c62828' : (pct >= 70 ? '#ef6c00' : '#2e7d32');
		var reset = nextResetInfo();
		var label = '%s / 100.00 GB (%.2f%%)'.format(fmtBytes(total), pct);

		var bar = E('div', { 'class': 'cbi-progressbar', 'title': label }, [
			E('div', { 'style': 'width:%.2f%%;background-color:%s'.format(barPct, barColor) })
		]);

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Cycle Usage')),
			E('td', { 'class': 'td left' }, bar)
		]));

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Remaining')),
			E('td', { 'class': 'td left' },
				_('%s left · resets in %d %s (%s)').format(
					fmtBytes(rem),
					reset.days,
					reset.days === 1 ? _('day') : _('days'),
					reset.date
				))
		]));

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Breakdown')),
			E('td', { 'class': 'td left' }, [
				_('↓ %s  ·  ↑ %s').format(fmtBytes(rx), fmtBytes(tx)),
				updated ? E('span', { 'style': 'opacity:0.7' }, _('  (updated %s)').format(updated)) : ''
			])
		]));

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Details')),
			E('td', { 'class': 'td left' }, [
				E('a', { 'href': L.url('admin/status/vnstat2') }, _('Traffic Monitor (vnStat)')),
				'  ·  ',
				E('a', { 'href': L.url('admin/services/nlbw') }, _('Per-Device (nlbwmon)'))
			])
		]));

		return table;
	}
});
