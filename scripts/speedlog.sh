#!/bin/sh
# Hourly LTE signal + ping + 5 MB DL / 5 MB UL logger for ZBT WE826-T2 (OpenWrt)
# Logs to /etc/speedlog.csv (persistent, auto-capped to MAX_ROWS data rows).

ATDEV="${ATDEV:-/dev/ttyUSB2}"
LOGFILE="${LOGFILE:-/etc/speedlog.csv}"
MAX_ROWS="${MAX_ROWS:-1000}"
DL_BYTES=5000000
UL_BYTES=5000000
UL_HOST="${UL_HOST:-netperf-eu.bufferbloat.net}"
PING_HOST="${PING_HOST:-1.1.1.1}"
LOCKDIR="/tmp/speedlog.lock"

# Prevent overlapping runs (ignore stale lock older than 5 min)
if ! mkdir "$LOCKDIR" 2>/dev/null; then
    if [ -n "$(find "$LOCKDIR" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then
        rmdir "$LOCKDIR" 2>/dev/null || true
        mkdir "$LOCKDIR" 2>/dev/null || exit 0
    else
        exit 0
    fi
fi
trap 'rmdir "$LOCKDIR" 2>/dev/null || true; rm -f /tmp/speedlog_ul.$$ 2>/dev/null || true' EXIT

# Ensure CSV header exists
if [ ! -s "$LOGFILE" ]; then
    echo "timestamp,band,width_mhz,pci,rsrp,rsrq,rssi,sinr,ping_ms,dl_mbps,ul_mbps" > "$LOGFILE"
fi

ts="$(date '+%Y-%m-%d %H:%M:%S')"

# 1. Serving cell & LTE signal (read-only AT query)
band=""; width=""; pci=""; rsrp=""; rsrq=""; rssi=""; sinr=""
if [ -c "$ATDEV" ] && command -v socat >/dev/null 2>&1; then
    cell="$(printf 'AT+QENG="servingcell"\r\n' \
        | socat -t 2 - "$ATDEV,crnl,b115200,raw,echo=0" 2>/dev/null \
        | tr -d '\r' | grep '+QENG: "servingcell"' | head -n 1)"
    if echo "$cell" | grep -q '"LTE"'; then
        eval "$(echo "$cell" | awk -F',' '{
            w = $12;
            wm = (w==0?"1.4":w==1?"3":w==2?"5":w==3?"10":w==4?"15":w==5?"20":w);
            printf "pci=%s band=%s width=%s rsrp=%s rsrq=%s rssi=%s sinr=%s", $8, $10, wm, $14, $15, $16, $17
        }')"
    fi
fi

# 2. Idle ping (5 packets)
ping_ms="$(ping -c 5 -W 2 "$PING_HOST" 2>/dev/null | awk -F'/' '/round-trip|rtt/{printf "%.1f", $5}')"
[ -z "$ping_ms" ] && ping_ms="FAIL"

# 3. 5 MB HTTP download (Cloudflare)
dl_mbps="FAIL"
if [ "$ping_ms" != "FAIL" ] && command -v uclient-fetch >/dev/null 2>&1; then
    t0="$(awk '{print $1}' /proc/uptime)"
    if uclient-fetch -q -O /dev/null -T 30 "http://speed.cloudflare.com/__down?bytes=${DL_BYTES}" 2>/dev/null; then
        t1="$(awk '{print $1}' /proc/uptime)"
        dl_mbps="$(awk -v t0="$t0" -v t1="$t1" -v b="$DL_BYTES" 'BEGIN {
            dt = t1 - t0;
            if (dt <= 0) dt = 0.01;
            printf "%.2f", (b * 8) / (dt * 1000000);
        }')"
    fi
fi

# 4. 5 MB TCP upload (netperf fixed-byte transfer with 45s safety kill)
ul_mbps="FAIL"
if [ "$ping_ms" != "FAIL" ] && command -v netperf >/dev/null 2>&1; then
    ul_tmp="/tmp/speedlog_ul.$$"
    netperf -4 -H "$UL_HOST" -t TCP_STREAM -P 0 -l "-${UL_BYTES}" > "$ul_tmp" 2>/dev/null &
    np_pid=$!
    waited=0
    while kill -0 "$np_pid" 2>/dev/null; do
        sleep 1
        waited=$((waited + 1))
        if [ "$waited" -ge 45 ]; then
            kill "$np_pid" 2>/dev/null || true
            break
        fi
    done
    wait "$np_pid" 2>/dev/null || true
    parsed="$(awk 'NF>=5 && $5 ~ /^[0-9]+(\.[0-9]+)?$/ {v=$5} END {if (v!="") printf "%.2f", v}' "$ul_tmp")"
    [ -n "$parsed" ] && ul_mbps="$parsed"
    rm -f "$ul_tmp"
fi

# Append row and cap log size (keep header + last MAX_ROWS rows)
row="${ts},${band},${width},${pci},${rsrp},${rsrq},${rssi},${sinr},${ping_ms},${dl_mbps},${ul_mbps}"
echo "$row" >> "$LOGFILE"

lines="$(wc -l < "$LOGFILE" 2>/dev/null || echo 0)"
max_total=$((MAX_ROWS + 1))
if [ "$lines" -gt "$max_total" ]; then
    tmp_log="/tmp/speedlog_trim.$$"
    { head -n 1 "$LOGFILE"; tail -n "$MAX_ROWS" "$LOGFILE"; } > "$tmp_log" && mv "$tmp_log" "$LOGFILE"
fi

logger -t speedlog "$row"
