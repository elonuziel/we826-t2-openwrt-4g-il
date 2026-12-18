# Antigravity Prompts for WE826-T2 + Quectel EC200A-EU (Israel)

Copy and paste these prompts into Antigravity inside your `we826-ops` workspace (where `AGENTS.md` is located).

## Prompt 1: Initial Hardware Audit & Safe Backup

```text
Connect to the router via `ssh we826` following AGENTS.md.
1. Pull a clean baseline backup of `/etc/config` into `./backups/`.
2. Inspect and report:
   - OpenWrt version, free flash space (`df -h /overlay`), and RAM (`free -m`).
   - USB modem (`lsusb`), network interfaces (`ip -br link` — check for `usb0` or `eth1`), and serial ports (`/dev/ttyUSB*`).
   - Probe the Quectel EC200A-EU via AT commands (`ATI`, `AT+CPIN?`, `AT+CIMI`, `AT+COPS?`, `AT+CSQ`, `AT+QCFG="usbnet"`, `AT+CGDCONT?`) to confirm which SIM/carrier is inserted (IMSI prefix), whether it is registered, and its current USB mode.
3. Do NOT change any router settings yet—summarize what you found and propose the exact UCI + AT configuration plan.
```

## Prompt 2: Configure Quectel EC200A-EU 4G LTE, Israel Wi-Fi & Security

Replace `[CARRIER_APN]` (e.g., `internetg` for Cellcom, or `net.hotm` for HOT Mobile), `[YOUR_WIFI_NAME]`, and `[YOUR_WIFI_PASSWORD]` before sending.

```text
Now configure the router for reliable main/backup home internet in Israel:
1. Back up `/etc/config` locally first.
2. On the Quectel EC200A-EU modem (via AT port):
   - Confirm USB mode is ECM (`AT+QCFG="usbnet",1` if not already ECM/RNDIS) and set PDP context 1 APN to `[CARRIER_APN]` (`AT+CGDCONT=1,"IP","[CARRIER_APN]"`).
   - Re-register cleanly if needed (`AT+CFUN=1,1`) and wait for `usb0` to come back up.
3. Configure OpenWrt `wwan` interface (`proto='dhcp'` on `usb0` or whichever interface the EC200A exposes), attach `wwan` to the `wan` firewall zone, and verify it receives an IP and default route.
4. Configure 2.4 GHz Wi-Fi:
   - Country code: `IL`
   - SSID: `[YOUR_WIFI_NAME]`
   - Encryption: `psk2+ccmp`
   - Password: `[YOUR_WIFI_PASSWORD]`
   - Width: `HT20`
5. Set timezone to `Asia/Jerusalem` (`IST-2IDT,M3.4.4/26,M10.5.0`) and verify NTP sync.
6. Verify firewall hygiene: SSH and LuCI accessible on `lan` only, blocked on `wan`.
7. Test live connectivity (`ping 1.1.1.1`, DNS resolution, and `AT+QENG="servingcell"` for LTE band/RSRP/SINR) and report the results.
```

## Prompt 3: Add Auto-Recovery Watchdog & Carrier-Switch Script

```text
Make the router self-healing and easy to switch SIMs later:
1. Back up `/etc/config` locally first.
2. Configure `watchcat` to ping `1.1.1.1` every 60 seconds; if connectivity fails for 5 minutes, automatically restart `wwan` (and only reboot as a last resort if `wwan` recovery fails).
3. Create a lightweight executable script `/root/switch-carrier.sh` on the router that accepts a carrier name (`cellcom`, `hot`, `partner`, `pelephone`, `golan`, `019`, `we4g`, or a custom APN string), sends `AT+CGDCONT=1,"IP","<APN>"` and `AT+CFUN=1,1` to the EC200A AT port, and reloads `wwan`.
4. Test `/root/switch-carrier.sh --help` (without interrupting my working connection) and show me the exact one-line command to use if I swap SIMs later.
```

## Prompt 4: Switch to Another Israeli SIM Later

```text
I swapped the SIM card in the WE826-T2 to [CARRIER_NAME: e.g., Cellcom / HOT Mobile / Partner / Pelephone / Golan].
Connect via `ssh we826`, back up `/etc/config`, verify the detected SIM (`AT+CIMI` / `AT+CPIN?`), update the APN using `/root/switch-carrier.sh`, verify registration, `usb0` DHCP lease, DNS, and LTE signal quality (`AT+QENG="servingcell"`), and confirm internet is working.
```

## Prompt 5 (Optional Later): Avoid Subnet Conflict as a Home Backup Router

Use this only if your main home router already uses `192.168.1.1` and you want to connect both routers together later.

```text
My main home router already uses 192.168.1.1.
Plan the safest way to move the WE826-T2 LAN IP to `192.168.8.1` (and update my local SSH config alias `we826` after the switch) without locking us out. Wait for my confirmation before applying.
```
