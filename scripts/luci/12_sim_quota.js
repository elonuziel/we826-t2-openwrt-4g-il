'use strict';
'require baseclass';
'require fs';

var DEFAULT_QUOTA_BYTES = 100 * 1000 * 1000 * 1000;
var DEFAULT_RESET_DAY = 2;
var CONFIG_PATH = '/etc/sim_quota.json';
var PHONE_PATH = '/etc/sim_quota_phone.json';
var IFACE = 'usb0';

function fmtBytes(b) {
	var abs = Math.abs(b);
	if (abs >= 1e9)
		return (b / 1e9).toFixed(2) + ' GB';
	if (abs >= 1e6)
		return (b / 1e6).toFixed(1) + ' MB';
	return (b / 1e3).toFixed(0) + ' KB';
}

function fmtSignedBytes(b) {
	return (b >= 0 ? '+' : '-') + fmtBytes(Math.abs(b));
}

function fmtAgo(tsSec) {
	if (!tsSec || tsSec <= 0)
		return _('never');
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
	if (diff < 60)
		return _('just now');
	if (diff < 3600)
		return _('%dm ago').format(Math.floor(diff / 60));
	if (diff < 86400)
		return _('%dh ago').format(Math.floor(diff / 3600));
	return _('%dd ago').format(Math.floor(diff / 86400));
}

function fmtIso(d) {
	return d.getFullYear() + '-' +
		String(d.getMonth() + 1).padStart(2, '0') + '-' +
		String(d.getDate()).padStart(2, '0');
}

function cycleInfo(resetDay) {
	var now = new Date();
	var y = now.getFullYear();
	var m = now.getMonth();
	var today = new Date(y, m, now.getDate());
	var start = new Date(y, m, resetDay);
	var target = new Date(y, m, resetDay);

	if (now.getDate() >= resetDay) {
		target = new Date(y, m + 1, resetDay);
	} else {
		start = new Date(y, m - 1, resetDay);
	}

	var daysLeft = Math.round((target - today) / 86400000);
	var daysElapsed = Math.round((today - start) / 86400000) + 1;

	return {
		days: daysLeft,
		daysElapsed: Math.max(1, daysElapsed),
		startDate: fmtIso(start),
		date: fmtIso(target)
	};
}

function parseConfig(raw) {
	var cfg = {
		quotaBytes: DEFAULT_QUOTA_BYTES,
		resetDay: DEFAULT_RESET_DAY,
		offsetBytes: 0
	};

	if (!raw)
		return cfg;

	try {
		var obj = (typeof raw === 'string') ? JSON.parse(raw) : raw;
		if (obj && typeof obj === 'object') {
			var q = Number(obj.quota_bytes);
			if (isFinite(q) && q > 0)
				cfg.quotaBytes = q;
			var r = parseInt(obj.reset_day, 10);
			if (isFinite(r) && r >= 1 && r <= 28)
				cfg.resetDay = r;
			var o = Number(obj.offset_bytes);
			if (isFinite(o))
				cfg.offsetBytes = Math.round(o);
		}
	} catch (e) {}

	return cfg;
}

function parsePhone(raw, cycleStart) {
	var p = { active: false, rx: 0, tx: 0, ts: 0, device: 'Qin F22', cycle: null };
	if (!raw)
		return p;
	try {
		var obj = (typeof raw === 'string') ? JSON.parse(raw) : raw;
		if (obj && typeof obj === 'object') {
			p.cycle = obj.cycle || null;
			p.ts = Number(obj.ts) || 0;
			if (obj.device)
				p.device = String(obj.device);
			if (p.cycle === cycleStart) {
				p.rx = Math.max(0, Number(obj.rx) || 0);
				p.tx = Math.max(0, Number(obj.tx) || 0);
				p.active = true;
			}
		}
	} catch (e) {}
	return p;
}

return baseclass.extend({
	title: _('SIM Monthly Data (Cellcom 100 GB)'),

	load: function() {
		return Promise.all([
			L.resolveDefault(
				fs.exec('/usr/bin/vnstat', [ '-i', IFACE, '--json', 'm' ]),
				null
			),
			L.resolveDefault(
				fs.read(CONFIG_PATH),
				null
			),
			L.resolveDefault(
				fs.read(PHONE_PATH),
				null
			)
		]);
	},

	render: function(results) {
		var res = Array.isArray(results) ? results[0] : results;
		var cfg = parseConfig(Array.isArray(results) ? results[1] : null);
		var cycle = cycleInfo(cfg.resetDay);
		var phone = parsePhone(Array.isArray(results) ? results[2] : null, cycle.startDate);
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

		var routerBytes = rx + tx;
		var phoneBytes = phone.active ? (phone.rx + phone.tx) : 0;
		var total = Math.max(0, routerBytes + phoneBytes + cfg.offsetBytes);
		var pct = (total / cfg.quotaBytes) * 100;
		var barPct = Math.min(100, Math.max(0, pct));
		var rem = Math.max(0, cfg.quotaBytes - total);
		var barColor = pct >= 90 ? '#c62828' : (pct >= 70 ? '#ef6c00' : '#2e7d32');
		var safePace = rem / Math.max(1, cycle.days);
		var avgPace = total / cycle.daysElapsed;
		var quotaLabel = fmtBytes(cfg.quotaBytes);
		var label = '%s / %s (%.2f%%)'.format(fmtBytes(total), quotaLabel, pct);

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
					cycle.days,
					cycle.days === 1 ? _('day') : _('days'),
					cycle.date
				))
		]));

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Daily Pace')),
			E('td', { 'class': 'td left' },
				_('%s/day budget · %s/day avg (day %d)').format(
					fmtBytes(safePace),
					fmtBytes(avgPace),
					cycle.daysElapsed
				))
		]));

		var routerLine = _('Router: %s (↓ %s · ↑ %s)').format(fmtBytes(routerBytes), fmtBytes(rx), fmtBytes(tx));
		if (cfg.offsetBytes !== 0)
			routerLine += _(' · offset %s').format(fmtSignedBytes(cfg.offsetBytes));

		var phoneLine;
		if (phone.active) {
			phoneLine = _('Qin F22 (cell): %s (synced %s)').format(fmtBytes(phoneBytes), fmtAgo(phone.ts));
		} else {
			phoneLine = _('Qin F22 (cell): waiting for sync');
		}

		table.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, _('Breakdown')),
			E('td', { 'class': 'td left' }, [
				E('div', {}, [
					routerLine,
					updated ? E('span', { 'style': 'opacity:0.7' }, _('  (%s)').format(updated)) : ''
				]),
				E('div', { 'style': 'opacity:0.85' }, phoneLine)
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
