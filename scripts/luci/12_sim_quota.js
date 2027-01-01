'use strict';
'require baseclass';
'require fs';
'require ui';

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
		offsetBytes: 0,
		resetOffsetMonthly: false,
		offsetCycle: null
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
			cfg.resetOffsetMonthly = (obj.reset_offset_monthly === true);
			if (typeof obj.offset_cycle === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.offset_cycle))
				cfg.offsetCycle = obj.offset_cycle;
		}
	} catch (e) {}

	return cfg;
}

function getEffectiveOffset(cfg, cycleStart) {
	if (cfg.resetOffsetMonthly && cfg.offsetCycle && cfg.offsetCycle !== cycleStart)
		return 0;
	return cfg.offsetBytes;
}

function openOffsetModal(cfg, cycle, routerBytes, phoneBytes) {
	var effOffset = getEffectiveOffset(cfg, cycle.startDate);
	var unitMul = 1e9;
	var defaultUnit = 'gb';
	var initVal;

	if (effOffset === 0) {
		initVal = '0';
	} else if (Math.abs(effOffset) >= 1e9) {
		initVal = String(Number((effOffset / 1e9).toFixed(4)));
		defaultUnit = 'gb';
		unitMul = 1e9;
	} else if (Math.abs(effOffset) >= 1e6) {
		initVal = String(Number((effOffset / 1e6).toFixed(2)));
		defaultUnit = 'mb';
		unitMul = 1e6;
	} else {
		initVal = String(Math.round(effOffset));
		defaultUnit = 'b';
		unitMul = 1;
	}

	var valueInput = E('input', {
		'type': 'number',
		'step': 'any',
		'class': 'cbi-input-text',
		'value': initVal,
		'style': 'width:11em;margin-right:0.5em'
	});

	var unitSelect = E('select', {
		'class': 'cbi-input-select',
		'style': 'width:6.5em;margin-right:0.5em'
	}, [
		E('option', { 'value': 'gb', 'selected': defaultUnit === 'gb' ? 'selected' : null }, 'GB'),
		E('option', { 'value': 'mb', 'selected': defaultUnit === 'mb' ? 'selected' : null }, 'MB'),
		E('option', { 'value': 'b',  'selected': defaultUnit === 'b'  ? 'selected' : null }, 'Bytes')
	]);

	var resetChk = E('input', {
		'type': 'checkbox',
		'checked': cfg.resetOffsetMonthly ? 'checked' : null,
		'style': 'margin-right:0.5em;vertical-align:middle'
	});

	var previewEl = E('div', { 'style': 'opacity:0.85;margin-top:0.4em;font-size:0.95em' });
	var errEl = E('div', { 'class': 'alert-message error', 'style': 'display:none;margin-top:0.5em' });

	function currentMultiplier() {
		var u = unitSelect.value;
		return u === 'gb' ? 1e9 : (u === 'mb' ? 1e6 : 1);
	}

	function parseEnteredBytes() {
		var n = Number(valueInput.value);
		if (!isFinite(n))
			return null;
		return Math.round(n * currentMultiplier());
	}

	function updatePreview() {
		var b = parseEnteredBytes();
		if (b === null) {
			previewEl.textContent = _('Enter a valid numeric offset.');
			return;
		}
		var combined = Math.max(0, routerBytes + phoneBytes + b);
		var pct = (combined / cfg.quotaBytes) * 100;
		previewEl.textContent = _('Preview: %s / %s (%.2f%%) · Router %s + Phone %s %s offset %s').format(
			fmtBytes(combined),
			fmtBytes(cfg.quotaBytes),
			pct,
			fmtBytes(routerBytes),
			fmtBytes(phoneBytes),
			b >= 0 ? '+' : '-',
			fmtBytes(Math.abs(b))
		);
	}

	valueInput.addEventListener('input', updatePreview);
	unitSelect.addEventListener('change', function() {
		var oldVal = Number(valueInput.value);
		if (isFinite(oldVal)) {
			var bytes = oldVal * unitMul;
			unitMul = currentMultiplier();
			var converted = bytes / unitMul;
			valueInput.value = unitMul === 1 ? String(Math.round(converted)) : String(Number(converted.toFixed(4)));
		} else {
			unitMul = currentMultiplier();
		}
		updatePreview();
	});

	var zeroBtn = E('button', {
		'class': 'btn',
		'type': 'button',
		'click': function() {
			valueInput.value = '0';
			updatePreview();
		}
	}, _('Set to 0'));

	updatePreview();

	var saveBtn = E('button', {
		'class': 'btn cbi-button-positive important',
		'type': 'button',
		'click': function() {
			errEl.style.display = 'none';
			var bytes = parseEnteredBytes();
			if (bytes === null || Math.abs(bytes) >= 1e15) {
				errEl.textContent = _('Please enter a valid offset value.');
				errEl.style.display = '';
				return;
			}
			var payload = {
				quota_bytes: cfg.quotaBytes,
				reset_day: cfg.resetDay,
				offset_bytes: bytes,
				reset_offset_monthly: !!resetChk.checked,
				offset_cycle: cycle.startDate
			};
			saveBtn.disabled = true;
			fs.write(CONFIG_PATH, JSON.stringify(payload, null, 2) + '\n').then(function() {
				ui.hideModal();
				ui.addNotification(null, E('p', {},
					_('SIM data offset saved (%s).%s').format(
						fmtSignedBytes(bytes),
						payload.reset_offset_monthly
							? _(' Auto-reset enabled for next billing cycle (%s).').format(cycle.date)
							: ''
					)
				), 'info');
			}).catch(function(err) {
				saveBtn.disabled = false;
				errEl.textContent = _('Failed to save %s: %s').format(CONFIG_PATH, err.message || err);
				errEl.style.display = '';
			});
		}
	}, _('Save'));

	ui.showModal(_('SIM Data Offset'), [
		E('div', { 'style': 'margin-bottom:0.75em' }, [
			E('label', { 'style': 'display:block;font-weight:bold;margin-bottom:0.35em' },
				_('Offset adjustment (can be positive or negative):')),
			E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:0.25em' }, [
				valueInput,
				unitSelect,
				zeroBtn
			]),
			previewEl
		]),
		E('div', { 'style': 'margin-bottom:0.75em' }, [
			E('label', { 'style': 'cursor:pointer;display:flex;align-items:center' }, [
				resetChk,
				E('span', {}, _('Reset offset automatically every billing month (day %d)').format(cfg.resetDay))
			]),
			E('div', { 'style': 'opacity:0.75;font-size:0.9em;margin-top:0.25em;margin-left:1.5em' },
				_('Current billing cycle started %s; next reset is %s.').format(cycle.startDate, cycle.date))
		]),
		errEl,
		E('div', { 'class': 'right' }, [
			E('button', {
				'class': 'btn',
				'type': 'button',
				'click': ui.hideModal
			}, _('Cancel')),
			' ',
			saveBtn
		])
	]);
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
		var effectiveOffset = getEffectiveOffset(cfg, cycle.startDate);
		var total = Math.max(0, routerBytes + phoneBytes + effectiveOffset);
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
		if (effectiveOffset !== 0)
			routerLine += _(' · offset %s').format(fmtSignedBytes(effectiveOffset));
		if (cfg.resetOffsetMonthly)
			routerLine += _(' · auto-reset on');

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
				E('a', { 'href': L.url('admin/services/nlbw') }, _('Per-Device (nlbwmon)')),
				'  ·  ',
				E('a', {
					'href': '#',
					'click': function(ev) {
						ev.preventDefault();
						openOffsetModal(cfg, cycle, routerBytes, phoneBytes);
					}
				}, _('Edit Offset'))
			])
		]));

		return table;
	}
});
