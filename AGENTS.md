# WE826-T2 OpenWrt Agent Instructions (Quectel EC200A-EU)

You are managing a **ZBT WE826-T2 (4G EU Version, MediaTek MT7620A, 16 MB Flash, 128 MB RAM)** with a **Quectel EC200A-EU (`EC200AEUHAR01A26M16`)** internal 4G modem running **OpenWrt 25.12.x** (`apk`) in **Israel** for a **main/backup home internet** setup.

## Connection & Execution Rules

- **Access method:** Run all router commands from the local terminal (Windows 10 LTSC PowerShell, Windows 11 PowerShell, WSL, or native Ubuntu Bash) using the configured SSH alias:
  `ssh we826 "<command>"`
- **Do NOT** try to install or run an Antigravity remote server on the router (the router is 32-bit MIPS with `musl` libc and 16 MB flash).
- **Keep flash usage lean:** Always check free overlay space (`df -h /overlay`) before installing any package. Do not install heavy packages.

## Mandatory Safety Guardrails

1. **Backup before any edit:** Before changing `/etc/config/*`, pull a timestamped backup into `./backups/`:
   - **Ubuntu / WSL (Bash):**
     `mkdir -p backups && ssh we826 "tar czf - /etc/config" > "backups/etc-config-$(date +%Y%m%d-%H%M%S).tar.gz"`
   - **Windows 10 LTSC / Windows 11 (PowerShell):**
     `New-Item -ItemType Directory -Force -Path backups | Out-Null; $ts = Get-Date -Format "yyyyMMdd-HHmmss"; cmd /c "ssh we826 ""tar czf - /etc/config"" > backups\etc-config-$ts.tar.gz"`
2. **Never lock out LAN/SSH:**
   - Keep `lan` on `192.168.1.1/24` (unless explicitly asked to move the subnet to avoid a home-router conflict).
   - Keep Dropbear SSH enabled on `lan` and never block `lan` input in `/etc/config/firewall`.
   - Never expose SSH (`22`) or LuCI (`80`/`443`) to the `wan` / cellular firewall zone.
3. **Safe reloads:** Prefer `uci set`, verify with `uci changes`, then `uci commit` and reload only the affected service (`/etc/init.d/network reload`, `/etc/init.d/firewall reload`, or `wifi reload`).
4. **No plaintext secrets in git/logs:** Never echo or commit Wi-Fi passwords, router root passwords, or SIM PINs into tracked files.

## Quectel EC200A-EU Specifics (IMPORTANT)

- The **Quectel EC200A-EU** is **NOT** a QMI/MBIM modem. It exposes a USB Ethernet interface (**`usb0`**, via `kmod-usb-net-cdc-ether` or `kmod-usb-net-rndis`, typically handing out `192.168.43.x` via DHCP) plus serial AT ports (`/dev/ttyUSB*` via `kmod-usb-serial-option`).
- **Network interface:** Configure OpenWrt interface `wwan` with `proto='dhcp'` on `device='usb0'` (verify actual interface name via `ip link`—usually `usb0` or `eth1`) and add `wwan` to the `wan` firewall zone.
- **AT command control:** Find the responding AT port (typically `/dev/ttyUSB1` or `/dev/ttyUSB2`) using `socat` or `chat`:
  - Check SIM & carrier: `AT+CPIN?`, `AT+CIMI`, `AT+COPS?`, `AT+CREG?`, `AT+CEREG?`
  - Check LTE signal & band: `AT+CSQ`, `AT+QENG="servingcell"`
  - Set APN (PDP context 1): `AT+CGDCONT=1,"IP","<APN>"` (and if needed, `AT+QICSGP=1,1,"<APN>","","",1`), then `AT+CFUN=1,1` to re-register cleanly.
  - Check USB network mode: `AT+QCFG="usbnet"` (`1` = ECM, `3` = RNDIS; ECM `1` is preferred on OpenWrt).
- **SMS (`sms-tool` / `luci-app-sms-tool-js`):** `/dev/ttyUSB0` outputs binary diagnostic frames — **always** pass `-d /dev/ttyUSB2` to `sms_tool` (its default is `/dev/ttyUSB0`). Default EC200A-EU SMS storage is `ME` (180 slots) vs `SM` (10 slots); `sms_tool_js` uses `storage='ME'`, `pnumber='972'`, and `/dev/ttyUSB2` for read/send/USSD/AT.
- **WE826-T2 LEDs & Wi-Fi LED fix:** Of the 8 physical LEDs (`Power`, `Wi-Fi`, `USB`, `WAN`, `LAN1–4`), only **`green:wifi`** (`gpio-552`, actually the **blue** Wi-Fi LED) is controllable by OpenWrt. On OpenWrt 25.12, the default `system.led_wifi_led.dev='wlan0'` is stale — set it to **`phy0-ap0`** so it shows live Wi-Fi link/activity. `green:power`, `green:usb`, and `rt2800soc-phy0::*` have no visible effect.
- **Speedtest packages (`apk`):** `speedtest-netperf` (`~0.3 MiB`) and `iperf3` (`~0.1 MiB`) fit easily; **never** install `speedtest-go` (`29 MiB`). Disable `netserver` (`12865`) if client-only; use `-H netperf-eu.bufferbloat.net` if `netperf.bufferbloat.net` fails.

## Israel Cellular & Wi-Fi Reference

- **Wi-Fi country code:** `IL` (2.4 GHz, `HT20` width for stability, `psk2+ccmp`).
- **Primary Israeli 4G LTE bands:** B3 (1800 MHz), B1 (2100 MHz), B7 (2600 MHz).
- **Carrier APNs & IMSI Prefixes (MCC 425 = Israel; leave username/password blank):**

| Carrier | MCC-MNC (IMSI prefix) | Primary APN | Fallback / Notes |
| :--- | :--- | :--- | :--- |
| Cellcom | `42502` | `internetg` | Try `sphone` if data does not start |
| HOT Mobile | `42507` | `net.hotm` | Recreate profile / toggle `AT+CFUN=0` then `1` if stuck |
| Partner / 012 Mobile | `42501` | `uinternet` | Sometimes `internet.partner` |
| Pelephone | `42503` | `internet.pelephone.net.il` | Works for most Pelephone MVNOs |
| Golan Telecom | `42508` | `internet.golantelecom.net.il` | May require roaming enabled + modem reboot |
| 019 Mobile | MVNO | `net.019` | Rare legacy alternative: `019mobile` |
| we4G (018) | MVNO | `internet.018` | Sometimes `we` or `internet018` |

## Standard Diagnostic Commands

- Hardware & storage: `cat /tmp/sysinfo/model && df -h /overlay && free -m`
- USB modem & interfaces: `lsusb && ip -br link && ls -la /dev/ttyUSB* 2>/dev/null`
- Quick AT probe (replace ttyUSB2 if needed): `printf 'ATI\r\nAT+CPIN?\r\nAT+COPS?\r\nAT+CSQ\r\nAT+CGDCONT?\r\n' | socat - /dev/ttyUSB2,crnl,b115200,raw,echo=0`
- Connectivity test: `ping -c 4 1.1.1.1 && nslookup google.com`
