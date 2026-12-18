#!/bin/sh
# Switch Quectel EC200A-EU APN for Israeli carriers (or custom APN) and reload wwan.
set -eu

usage() {
	cat << 'USAGE'
Usage: /root/switch-carrier.sh <carrier|auto|apn>

Supported carrier names:
  cellcom    -> internetg
  hot        -> net.hotm        (also: hotmobile)
  partner    -> uinternet       (also: 012)
  pelephone  -> internet.pelephone.net.il
  golan      -> internet.golantelecom.net.il
  019        -> net.019
  we4g       -> internet.018    (also: 018)
  auto       -> detect carrier from SIM IMSI (AT+CIMI)

Or pass any custom APN string directly, e.g.:
  /root/switch-carrier.sh sphone
USAGE
}

find_at_port() {
	for port in /dev/ttyUSB2 /dev/ttyUSB1 /dev/ttyUSB3 /dev/ttyUSB0; do
		[ -c "$port" ] || continue
		if printf 'AT\r\n' | socat -T 2 - "$port,crnl,b115200,raw,echo=0" 2>/dev/null | grep -q "OK"; then
			echo "$port"
			return 0
		fi
	done
	return 1
}

detect_apn_from_sim() {
	port="$1"
	imsi="$(printf 'AT+CIMI\r\n' | socat -T 2 - "$port,crnl,b115200,raw,echo=0" 2>/dev/null | tr -d '\r' | grep -E '^[0-9]{5,15}$' | head -n 1 || true)"
	[ -n "$imsi" ] || {
		echo "Error: Could not read IMSI from SIM (check AT+CPIN?)." >&2
		return 1
	}
	prefix="$(printf '%s' "$imsi" | cut -c1-5)"
	case "$prefix" in
		42502) echo "internetg" ;;
		42507) echo "net.hotm" ;;
		42501) echo "uinternet" ;;
		42503) echo "internet.pelephone.net.il" ;;
		42508) echo "internet.golantelecom.net.il" ;;
		*)
			echo "Error: Unknown IMSI prefix '$prefix' ($imsi); pass carrier or APN explicitly." >&2
			return 1
			;;
	esac
}

if [ "$#" -ne 1 ]; then
	usage >&2
	exit 1
fi

arg="$1"
case "$arg" in
	-h|--help)
		usage
		exit 0
		;;
	-*)
		echo "Error: Unknown option '$arg'" >&2
		usage >&2
		exit 1
		;;
esac

AT_PORT="$(find_at_port || true)"
if [ -z "$AT_PORT" ]; then
	echo "Error: No responding Quectel AT port found on /dev/ttyUSB*." >&2
	exit 1
fi

lower_arg="$(printf '%s' "$arg" | tr 'A-Z' 'a-z')"
case "$lower_arg" in
	cellcom) apn="internetg" ;;
	hot|hotmobile) apn="net.hotm" ;;
	partner|012) apn="uinternet" ;;
	pelephone) apn="internet.pelephone.net.il" ;;
	golan) apn="internet.golantelecom.net.il" ;;
	019) apn="net.019" ;;
	we4g|018) apn="internet.018" ;;
	auto) apn="$(detect_apn_from_sim "$AT_PORT")" ;;
	*) apn="$arg" ;;
esac

echo "Using AT port: $AT_PORT"
echo "Setting PDP context 1 APN to: $apn"
printf 'AT+CGDCONT=1,"IP","%s"\r\nAT+QICSGP=1,1,"%s","","",1\r\n' "$apn" "$apn" \
	| socat -T 2 - "$AT_PORT,crnl,b115200,raw,echo=0"

echo "Rebooting modem radio (AT+CFUN=1,1)..."
printf 'AT+CFUN=1,1\r\n' | socat -T 2 - "$AT_PORT,crnl,b115200,raw,echo=0" || true

echo "Waiting 15s for usb0 re-enumeration, then reloading wwan..."
ifdown wwan 2>/dev/null || true
sleep 15
ifup wwan
echo "Done. Check 'ip addr show usb0' and 'ping -c 4 1.1.1.1'."
