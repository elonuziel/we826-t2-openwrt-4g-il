#!/usr/bin/ucode
'use strict';

import { open, readfile, writefile, rename, popen, stdin } from 'fs';

const CONFIG_PATH = '/etc/sim_quota.json';
const PHONE_PATH = '/etc/sim_quota_phone.json';
const TOKEN_PATH = '/etc/sim_quota.token';
const IFACE = 'usb0';
const DEFAULT_QUOTA_BYTES = 100000000000;
const DEFAULT_RESET_DAY = 2;
const MAX_BODY = 2048;

function respond(status, body) {
	let text = sprintf('%J', body);
	print('Status: ' + status + '\r\n');
	print('Content-Type: application/json\r\n');
	print('Cache-Control: no-store\r\n');
	print('Content-Length: ' + length(text) + '\r\n');
	print('\r\n');
	print(text);
	exit(0);
}

function isLanAddr(addr) {
	if (type(addr) != 'string' || length(addr) == 0)
		return false;
	if (substr(addr, 0, 7) == '::ffff:')
		addr = substr(addr, 7);
	if (addr == '::1' || match(addr, /^127\./))
		return true;
	if (match(addr, /^192\.168\.\d+\.\d+$/))
		return true;
	if (match(addr, /^10\.\d+\.\d+\.\d+$/))
		return true;
	let m = match(addr, /^172\.(\d+)\.\d+\.\d+$/);
	if (m) {
		let second = +m[1];
		if (second >= 16 && second <= 31)
			return true;
	}
	return false;
}

function readJsonFile(path) {
	let raw = readfile(path);
	if (!raw)
		return null;
	try {
		return json(raw);
	} catch (e) {
		return null;
	}
}

function daysFromCivil(y, m, d) {
	if (m <= 2) {
		y -= 1;
		m += 9;
	} else {
		m -= 3;
	}
	let era = int(y >= 0 ? y / 400 : (y - 399) / 400);
	let yoe = y - era * 400;
	let doy = int((153 * m + 2) / 5) + d - 1;
	let doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy;
	return era * 146097 + doe - 719468;
}

function fmtDate(y, m, d) {
	return sprintf('%04d-%02d-%02d', y, m, d);
}

function cycleInfo(resetDay) {
	let t = localtime();
	let y = t.year;
	let m = t.mon;
	let d = t.mday;

	let sy = y, sm = m;
	let ty = y, tm = m;
	if (d >= resetDay) {
		tm += 1;
		if (tm > 12) { tm = 1; ty += 1; }
	} else {
		sm -= 1;
		if (sm < 1) { sm = 12; sy -= 1; }
	}

	let todayOrd = daysFromCivil(y, m, d);
	let startOrd = daysFromCivil(sy, sm, resetDay);
	let targetOrd = daysFromCivil(ty, tm, resetDay);

	let daysLeft = targetOrd - todayOrd;
	let daysElapsed = (todayOrd - startOrd) + 1;
	if (daysElapsed < 1) daysElapsed = 1;

	return {
		start_date: fmtDate(sy, sm, resetDay),
		next_reset: fmtDate(ty, tm, resetDay),
		days_left: daysLeft,
		days_elapsed: daysElapsed
	};
}

function writeConfig(cfg) {
	let payload = {
		quota_bytes: cfg.quota_bytes,
		reset_day: cfg.reset_day,
		offset_bytes: cfg.offset_bytes,
		reset_offset_monthly: cfg.reset_offset_monthly ? true : false,
		offset_cycle: cfg.offset_cycle || null
	};
	let tmpPath = CONFIG_PATH + '.tmp';
	let w = writefile(tmpPath, sprintf('%J\n', payload));
	if (w === false || w === null)
		return false;
	return rename(tmpPath, CONFIG_PATH);
}

function readConfig() {
	let cfg = {
		quota_bytes: DEFAULT_QUOTA_BYTES,
		reset_day: DEFAULT_RESET_DAY,
		offset_bytes: 0,
		reset_offset_monthly: false,
		offset_cycle: null
	};
	let obj = readJsonFile(CONFIG_PATH);
	if (type(obj) == 'object') {
		let q = +obj.quota_bytes;
		if (q > 0 && q < 1e15) cfg.quota_bytes = int(q);
		let r = int(obj.reset_day);
		if (r >= 1 && r <= 28) cfg.reset_day = r;
		let o = +obj.offset_bytes;
		if (o == o && o > -1e15 && o < 1e15) cfg.offset_bytes = int(o);
		cfg.reset_offset_monthly = (obj.reset_offset_monthly === true);
		if (type(obj.offset_cycle) == 'string' && match(obj.offset_cycle, /^\d{4}-\d{2}-\d{2}$/))
			cfg.offset_cycle = obj.offset_cycle;
	}
	return cfg;
}

function readRouterTraffic() {
	let rx = 0, tx = 0, updated = null, ok = false;
	let p = popen('/usr/bin/vnstat -i ' + IFACE + ' --json m', 'r');
	if (!p)
		return { rx: 0, tx: 0, updated: null, ok: false };
	let raw = p.read('all');
	p.close();
	if (!raw)
		return { rx: 0, tx: 0, updated: null, ok: false };
	try {
		let data = json(raw);
		let ifaces = (type(data.interfaces) == 'array') ? data.interfaces : [];
		let iface = null;
		for (let i in ifaces) {
			if (i.name == IFACE) { iface = i; break; }
		}
		if (!iface && length(ifaces) > 0)
			iface = ifaces[0];
		if (iface && type(iface.traffic) == 'object') {
			let months = (type(iface.traffic.month) == 'array') ? iface.traffic.month : [];
			let cur = length(months) > 0 ? months[length(months) - 1] : iface.traffic.total;
			if (type(cur) == 'object') {
				rx = int(+cur.rx || 0);
				tx = int(+cur.tx || 0);
				ok = true;
			}
			if (type(iface.updated) == 'object' && type(iface.updated.date) == 'object' && type(iface.updated.time) == 'object') {
				let d = iface.updated.date, tm = iface.updated.time;
				updated = sprintf('%04d-%02d-%02d %02d:%02d', d.year, d.month, d.day, tm.hour, tm.minute);
			}
		}
	} catch (e) {}
	return { rx: rx, tx: tx, updated: updated, ok: ok };
}

function buildSummary() {
	let cfg = readConfig();
	let cyc = cycleInfo(cfg.reset_day);
	if (cfg.reset_offset_monthly && cfg.offset_cycle && cfg.offset_cycle != cyc.start_date) {
		cfg.offset_bytes = 0;
		cfg.offset_cycle = cyc.start_date;
		writeConfig(cfg);
	}
	let rtr = readRouterTraffic();
	let ph = readJsonFile(PHONE_PATH);

	let phone_rx = 0, phone_tx = 0, phone_ts = 0, phone_cycle = null, phone_device = null, phone_active = false;
	if (type(ph) == 'object') {
		phone_cycle = (type(ph.cycle) == 'string') ? ph.cycle : null;
		phone_ts = int(+ph.ts || 0);
		phone_device = (type(ph.device) == 'string') ? ph.device : 'qin-f22';
		if (phone_cycle == cyc.start_date) {
			phone_rx = int(+ph.rx || 0);
			phone_tx = int(+ph.tx || 0);
			if (phone_rx < 0) phone_rx = 0;
			if (phone_tx < 0) phone_tx = 0;
			phone_active = true;
		}
	}

	let router_bytes = rtr.rx + rtr.tx;
	let phone_bytes = phone_rx + phone_tx;
	let combined = router_bytes + phone_bytes + cfg.offset_bytes;
	if (combined < 0) combined = 0;
	let remaining = cfg.quota_bytes - combined;
	if (remaining < 0) remaining = 0;

	let pct = (combined * 100.0) / cfg.quota_bytes;
	let safe_pace = (remaining * 1.0) / (cyc.days_left > 0 ? cyc.days_left : 1);
	let avg_pace = (combined * 1.0) / cyc.days_elapsed;

	return {
		ok: true,
		router_ok: rtr.ok,
		router_rx: rtr.rx,
		router_tx: rtr.tx,
		router_bytes: router_bytes,
		router_updated: rtr.updated,
		phone_active: phone_active,
		phone_rx: phone_rx,
		phone_tx: phone_tx,
		phone_bytes: phone_bytes,
		phone_ts: phone_ts,
		phone_cycle: phone_cycle,
		phone_device: phone_device,
		offset_bytes: cfg.offset_bytes,
		reset_offset_monthly: cfg.reset_offset_monthly,
		offset_cycle: cfg.offset_cycle,
		quota_bytes: cfg.quota_bytes,
		reset_day: cfg.reset_day,
		cycle_start: cyc.start_date,
		next_reset: cyc.next_reset,
		days_left: cyc.days_left,
		days_elapsed: cyc.days_elapsed,
		combined_bytes: combined,
		remaining_bytes: remaining,
		pct: int(pct * 100 + 0.5) / 100.0,
		safe_pace_bytes: int(safe_pace),
		avg_pace_bytes: int(avg_pace),
		server_ts: time()
	};
}

// 1. LAN-only check (defense-in-depth behind uhttpd rfc1918_filter + firewall)
let remote = getenv('REMOTE_ADDR') || '';
if (!isLanAddr(remote)) {
	respond('403 Forbidden', { ok: false, error: 'LAN access only' });
}

// 2. Optional bearer token check (enabled automatically if /etc/sim_quota.token exists)
// Note: OpenWrt uhttpd forwards HTTP_AUTHORIZATION (not arbitrary X-* headers) to CGI.
let expectedToken = trim(readfile(TOKEN_PATH) || '');
if (length(expectedToken) > 0) {
	let auth = trim(getenv('HTTP_AUTHORIZATION') || '');
	let gotToken = '';
	if (lc(substr(auth, 0, 7)) == 'bearer ') {
		gotToken = trim(substr(auth, 7));
	}
	if (gotToken != expectedToken) {
		respond('401 Unauthorized', { ok: false, error: 'Invalid token' });
	}
}

let method = getenv('REQUEST_METHOD') || 'GET';

if (method == 'GET') {
	respond('200 OK', buildSummary());
} else if (method == 'POST') {
	let cl = int(getenv('CONTENT_LENGTH') || 0);
	if (cl <= 0 || cl > MAX_BODY) {
		respond('400 Bad Request', { ok: false, error: 'Invalid content length' });
	}
	let raw = stdin.read(cl);
	let body = null;
	try {
		body = json(raw);
	} catch (e) {
		respond('400 Bad Request', { ok: false, error: 'Invalid JSON' });
	}
	if (type(body) != 'object') {
		respond('400 Bad Request', { ok: false, error: 'JSON object expected' });
	}

	let rx = +body.rx;
	let tx = +body.tx;
	if (rx != rx || tx != tx || rx < 0 || tx < 0 || rx > 1e15 || tx > 1e15) {
		respond('400 Bad Request', { ok: false, error: 'Invalid rx/tx bytes' });
	}

	let cycle = (type(body.cycle) == 'string') ? trim(body.cycle) : '';
	if (!match(cycle, /^\d{4}-\d{2}-\d{2}$/)) {
		respond('400 Bad Request', { ok: false, error: 'Invalid cycle date (expected YYYY-MM-DD)' });
	}

	let ts = int(+body.ts || time());
	if (ts > 1e12) ts = int(ts / 1000);
	if (ts < 0) ts = time();

	let dev = (type(body.device) == 'string') ? substr(trim(body.device), 0, 32) : 'qin-f22';
	if (!match(dev, /^[A-Za-z0-9._-]+$/)) dev = 'qin-f22';

	let payload = {
		rx: int(rx),
		tx: int(tx),
		ts: ts,
		cycle: cycle,
		device: dev
	};

	let tmpPath = PHONE_PATH + '.tmp';
	let w = writefile(tmpPath, sprintf('%J\n', payload));
	if (w === false || w === null) {
		respond('500 Internal Server Error', { ok: false, error: 'Failed to write state' });
	}
	if (!rename(tmpPath, PHONE_PATH)) {
		respond('500 Internal Server Error', { ok: false, error: 'Failed to commit state' });
	}

	respond('200 OK', buildSummary());
} else {
	respond('405 Method Not Allowed', { ok: false, error: 'Use GET or POST' });
}
