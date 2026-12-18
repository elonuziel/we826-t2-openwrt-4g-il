#!/bin/sh
# Auto-detect Israeli carrier SIM from AT+CIMI on boot and switch APN only if needed.
set -eu

DRY_RUN=0
if [ "${1:-}" = "--dry-run" ]; then
	DRY_RUN=1
fi

log() {
	logger -t sim-auto-apn "$*"
	echo "sim-auto-apn: $*"
}

find_at_port() {
	for port in /dev/ttyUSB2 /dev/ttyUSB1 /dev/ttyUSB3 /dev/ttyUSB0; do
		[ -c "$port" ] || continue
		if printf 'AT\r\n' | socat -T 2 - "$port,crnl,b115200,raw,echo=0" 2>/dev/null | grep -q 'OK'; then
			echo "$port"
			return 0
		fi
	done
	return 1
}

AT_PORT=''
i=0
while [ "$i" -lt 20 ]; do
	AT_PORT="$(find_at_port || true)"
	if [ -n "$AT_PORT" ]; then
		if printf 'AT+CPIN?\r\n' | socat -T 2 - "$AT_PORT,crnl,b115200,raw,echo=0" 2>/dev/null | grep -q 'READY'; then
			break
		fi
	fi
	i=$((i + 1))
	sleep 3
done

if [ -z "$AT_PORT" ]; then
	log 'No ready AT port/SIM found after waiting; exiting.'
	exit 1
fi

imsi="$(printf 'AT+CIMI\r\n' | socat -T 2 - "$AT_PORT,crnl,b115200,raw,echo=0" 2>/dev/null | tr -d '\r' | grep -E '^[0-9]{5,15}$' | head -n 1 || true)"
if [ -z "$imsi" ]; then
	log 'Could not read IMSI (AT+CIMI); exiting.'
	exit 1
fi

prefix="$(printf '%s' "$imsi" | cut -c1-5)"
case "$prefix" in
	42502) expected_apn='internetg' ;;
	42507) expected_apn='net.hotm' ;;
	42501) expected_apn='uinternet' ;;
	42503) expected_apn='internet.pelephone.net.il' ;;
	42508) expected_apn='internet.golantelecom.net.il' ;;
	*)
		log "Unknown IMSI prefix '$prefix'; leaving current APN unchanged."
		exit 0
		;;
esac

current_apn="$(printf 'AT+CGDCONT?\r\n' | socat -T 2 - "$AT_PORT,crnl,b115200,raw,echo=0" 2>/dev/null | tr -d '\r' | awk -F'"' '/^\+CGDCONT: 1,/{print $4; exit}')"

if [ "$current_apn" = "$expected_apn" ]; then
	log "IMSI prefix $prefix -> APN already matches '$expected_apn'; no change."
	exit 0
fi

if [ "$DRY_RUN" -eq 1 ]; then
	log "DRY RUN: IMSI prefix $prefix -> would switch APN from '$current_apn' to '$expected_apn'."
	exit 0
fi

log "IMSI prefix $prefix -> switching APN from '$current_apn' to '$expected_apn'."
/root/switch-carrier.sh auto 2>&1 | logger -t sim-auto-apn
