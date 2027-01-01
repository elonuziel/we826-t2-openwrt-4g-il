# ZBT WE826-T2 + Quectel EC200A-EU on OpenWrt 25.12.7 (Israel)

End-to-end, reproducible configuration guide and helper scripts for running **OpenWrt 25.12.7** (`apk`) on a **ZBT WE826-T2 (16 MB Flash, 128 MB RAM)** with an internal **Quectel EC200A-EU (`EC200AEUHAR01A26M16`)** 4G LTE modem in Israel — including automatic SIM carrier detection across power cycles, watchdog recovery, optimized networking, auto-channel Wi-Fi, and lightweight USB SMB file sharing.

> **Security note:** Backups (`backups/`), firmware binaries (`*.bin`), SSH keys, and Wi-Fi/root passwords are excluded via `.gitignore` and never stored in this repository.

---

## Hardware & Software Stack

| Component | Details |
| :--- | :--- |
| **Router** | Zbtlink ZBT-WE826 (16M) (`ramips/mt7620`, MediaTek MT7620A, 16 MB Flash, 128 MB RAM) |
| **Modem** | Quectel EC200A-EU (`EC200AEUHAR01A26M16`), USB ID `2c7c:6005` |
| **OS** | OpenWrt `25.12.7` (`r33553-be3d18fc70`, kernel `6.12.122`, package manager: `apk`) |
| **Modem mode** | USB ECM (`usb0` via `kmod-usb-net-cdc-ether`, `AT+QCFG="usbnet",1`) + AT ports `/dev/ttyUSB0`–`2` |
| **Overlay usage** | `2.4M` / `7.7M` used (`5.3M` free, `32%`) *after* `owut` sysupgrade to `25.12.7` (LTE, watchdog, `picocom`/`socat`, `ksmbd`, and `sms-tool` baked in; `luci-app-sms-tool-js`, `vnstat2`/`luci-app-vnstat2`, `nlbwmon`/`luci-app-nlbwmon`, `luci-theme-material`, `luci-mod-dashboard`, `speedtest-netperf`, and `iperf3` on overlay) |

---

## Repository Contents

- [`README.md`](README.md) — Complete end-to-end setup log, exact commands, gotchas, and benchmarks.
- [`AGENTS.md`](AGENTS.md) — Guardrails, Quectel EC200A-EU notes, and Israeli carrier APN table.
- [`SETUP_GUIDE.md`](SETUP_GUIDE.md) — Initial flashing, dual-network PC wiring, and SSH key setup (Windows/WSL/Ubuntu).
- [`PROMPTS.md`](PROMPTS.md) — Reusable setup/maintenance prompts.
- [`scripts/openwrt_apk_proxy.py`](scripts/openwrt_apk_proxy.py) — Temporary local HTTP reverse proxy over `ssh -R` to install signed `apk` packages on a fresh bare OpenWrt router that has no WAN internet yet.
- [`scripts/switch-carrier.sh`](scripts/switch-carrier.sh) — Router script to switch Israeli carrier APNs manually or auto-detect from `AT+CIMI`.
- [`scripts/sim-auto-apn.sh`](scripts/sim-auto-apn.sh) — Boot-time script that checks the inserted SIM's IMSI prefix against PDP context 1 and switches APN automatically only if the SIM changed.
- [`scripts/rc.local`](scripts/rc.local) — Minimal `/etc/rc.local` hook launching `sim-auto-apn.sh` in the background on boot.
- [`scripts/luci/12_sim_quota.js`](scripts/luci/12_sim_quota.js) — Custom LuCI *Status → Overview* widget displaying live combined `vnstat2` `usb0` + synced Qin F22 cellular usage vs. a 100 GB cap, with optional `/etc/sim_quota.json` calibration (`offset_bytes`), **Daily Pace** (`GB/day` budget & avg), and reset countdown (day `2`).
- [`scripts/luci/luci-sim-quota.json`](scripts/luci/luci-sim-quota.json) — Minimal read-only `rpcd` ACL allowing the Overview widget to run `/usr/bin/vnstat -i usb0 --json m` and read `/etc/sim_quota.json` and `/etc/sim_quota_phone.json`.
- [`scripts/luci/sim-quota.uc`](scripts/luci/sim-quota.uc) — LAN-only `ucode` CGI endpoint (`/www/cgi-bin/sim-quota`) for two-way combined quota sync with the companion [qin_F22](https://github.com/elonuziel/qin_F22) repo (`qin_gestures` `v1.8`).
- [`scripts/speedlog.sh`](scripts/speedlog.sh) — Optional hourly cron script logging LTE serving cell/signal (`RSRP`, `RSRQ`, `RSSI`, `SINR`), ping, and 5 MB DL / 5 MB UL throughput to a rolling CSV (`/etc/speedlog.csv`).

---

## End-to-End Setup

### 1. Initial Wiring, Flash & SSH Alias

1. Flash OpenWrt `25.12.7` (`zbtlink_zbt-we826-16m-squashfs-sysupgrade.bin`) without keeping old config. See [`SETUP_GUIDE.md`](SETUP_GUIDE.md) for wiring and static Ethernet (`192.168.1.10/24`, **no gateway**) so your PC stays online via Wi-Fi during setup.
2. Generate an SSH key and add the `we826` alias in `~/.ssh/config`:
   ```bash
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_we826 -N ""
   cat << 'EOF' >> ~/.ssh/config
   Host we826
       HostName 192.168.1.1
       User root
       IdentityFile ~/.ssh/id_ed25519_we826
       StrictHostKeyChecking accept-new
   EOF
   chmod 600 ~/.ssh/config
   cat ~/.ssh/id_ed25519_we826.pub | ssh root@192.168.1.1 \
     "mkdir -p /etc/dropbear && cat >> /etc/dropbear/authorized_keys && chmod 600 /etc/dropbear/authorized_keys"
   ```
3. Set a strong router `root` password:
   ```bash
   ssh we826 passwd
   ```
4. Always pull a baseline `/etc/config` backup into `./backups/` before editing:
   ```bash
   mkdir -p backups && ssh we826 "tar czf - /etc/config" > "backups/etc-config-$(date +%Y%m%d-%H%M%S).tar.gz"
   ```

---

### 2. Install Quectel EC200A-EU & Watchdog Packages (`apk`)

On OpenWrt `25.12.7` (`apk` instead of `opkg`), install the lean modem + diagnostic + watchdog stack:

```bash
apk update && apk add \
  kmod-usb-net-cdc-ether kmod-usb-net-rndis kmod-usb-serial-option \
  usbutils picocom socat watchcat luci-app-watchcat
```

#### Offline Chicken-and-Egg Workaround (No WAN Yet)
On a fresh bare image with no WAN cable plugged in and no 4G drivers installed yet, the router cannot reach `downloads.openwrt.org`. Run [`scripts/openwrt_apk_proxy.py`](scripts/openwrt_apk_proxy.py) from your internet-connected PC instead:

```bash
python3 scripts/openwrt_apk_proxy.py
```

It starts a temporary HTTP reverse proxy on `127.0.0.1:18080`, forwards it into the router via `ssh -R 18080:127.0.0.1:18080 we826`, passes a temporary `--repositories-file` pointing to `127.0.0.1:18080`, and tears everything down on exit. `apk` still verifies the official OpenWrt signatures against `/etc/apk/keys/openwrt-25.12.pem`, and `/etc/apk/repositories.d/distfeeds.list` is never modified.

Verify modem detection (no reboot was needed):
```bash
ssh we826 "df -h /overlay && lsusb && ip -o link | grep usb0 && ls -la /dev/ttyUSB*"
```
Expected: `2c7c:6005` in `lsusb`, interface `usb0`, and `/dev/ttyUSB0`–`/dev/ttyUSB2`.

---

### 3. Configure the Quectel EC200A-EU Modem

Probe the modem on `/dev/ttyUSB2`:
```bash
ssh we826 "printf 'ATI\r\nAT+CPIN?\r\nAT+CIMI\r\nAT+COPS?\r\nAT+CEREG?\r\nAT+CSQ\r\nAT+QCFG=\"usbnet\"\r\nAT+CGDCONT?\r\n' | socat -T 2 - /dev/ttyUSB2,crnl,b115200,raw,echo=0"
```

Key modem settings applied:
- **USB mode (ECM):** `AT+QCFG="usbnet",1` (confirmed already set to `1`).
- **Roaming enabled:** `AT+QCFG="roamservice",2` (`1` = disabled, `2` = enabled — helpful for Israeli RAN-sharing networks like HOT Mobile / Partner).
- **LTE-only scan mode:** `AT+QCFG="nwscanmode",3`
  - **Why this mattered:** On auto (`0`), the modem dropped from weak LTE onto 2G GSM and got rejected with `+CEER: "12 Location Area not allowed"`, even when strong LTE cells were available. Setting `nwscanmode=3` immediately stabilized registration and connectivity.
- **Full LTE band mask (kept unlocked):** `0xd3,0x1a0080800d5` (covers B1, B3, B5, B7, B8, B20, B28, B38, B40, B41 — works across all Israeli carriers and SIM swaps).
  - *Quectel EC200A syntax gotcha:* `AT+QCFG="band",<gsm_wcdma>,<lte>` expects **hex without the `0x` prefix** (e.g., `AT+QCFG="band",d3,1a0080800d5`; adding `0x` returns `+CME ERROR: 50`).
- **PDP Context 1 APN:** Set via `AT+CGDCONT=1,"IP","<APN>"` and `AT+QICSGP=1,1,"<APN>","","",1`, followed by `AT+CFUN=1,1`.

#### Israeli Carrier APN Auto-Detection (`AT+CIMI`)

| Carrier | IMSI Prefix | Primary APN | Fallback / Notes |
| :--- | :--- | :--- | :--- |
| Cellcom | `42502` | `internetg` | `sphone` |
| HOT Mobile | `42507` | `net.hotm` | Toggle `AT+CFUN=0`/`1` if stuck |
| Partner / 012 | `42501` | `uinternet` | `internet.partner` |
| Pelephone | `42503` | `internet.pelephone.net.il` | Covers most Pelephone MVNOs |
| Golan Telecom | `42508` | `internet.golantelecom.net.il` | Requires roaming enabled |
| 019 Mobile | MVNO | `net.019` | Pass explicitly to `switch-carrier.sh` |
| we4G (018) | MVNO | `internet.018` | Pass explicitly to `switch-carrier.sh` |

---

### 4. OpenWrt Network, Firewall, Wi-Fi & System Configuration

Replace `<YOUR_WIFI_SSID>` and `<YOUR_WIFI_PASSWORD>` before running:

```bash
ssh we826 "sh -s" << 'EOF'
# Cellular WAN on usb0 (ECM DHCP) with direct DNS and LTE-friendly MTU
uci set network.wwan=interface
uci set network.wwan.proto='dhcp'
uci set network.wwan.device='usb0'
uci set network.wwan.mtu='1400'
uci set network.wwan.peerdns='0'
uci delete network.wwan.dns 2>/dev/null || true
uci add_list network.wwan.dns='1.1.1.1'
uci add_list network.wwan.dns='9.9.9.9'

# Attach wwan to wan firewall zone
# Leave flow_offloading='0' if using nlbwmon for accurate per-device accounting
# (set flow_offloading='1' only if you push ~50+ Mbps and prefer lower CPU over nlbwmon accuracy)
uci add_list firewall.@zone[1].network='wwan'
uci set firewall.@defaults[0].flow_offloading='0'

# Bind SSH (Dropbear) to LAN only
uci set dropbear.main.Interface='lan'

# 2.4 GHz Wi-Fi (Israel, HT20, WPA2-CCMP, ACS across channels 1/6/11)
uci set wireless.radio0.country='IL'
uci set wireless.radio0.htmode='HT20'
uci set wireless.radio0.channel='auto'
uci set wireless.radio0.channels='1 6 11'
uci set wireless.radio0.disabled='0'
uci set wireless.default_radio0.ssid='<YOUR_WIFI_SSID>'
uci set wireless.default_radio0.encryption='psk2+ccmp'
uci set wireless.default_radio0.key='<YOUR_WIFI_PASSWORD>'

# Israel timezone & DST
uci set system.@system[0].zonename='Asia/Jerusalem'
uci set system.@system[0].timezone='IST-2IDT,M3.4.4/26,M10.5.0'

# Fix Wi-Fi LED on OpenWrt 25.12 (default 'wlan0' does not exist; AP interface is 'phy0-ap0')
uci set system.led_wifi_led.dev='phy0-ap0'

uci changes
uci commit network firewall dropbear wireless system

/etc/init.d/system reload
/etc/init.d/led restart
/etc/init.d/network reload
/etc/init.d/firewall reload
/etc/init.d/dropbear restart
wifi reload
EOF
```

Notes:
- **Firewall hygiene:** `wan` zone (`wan`, `wan6`, `wwan`) keeps `input='REJECT'` and `forward='REJECT'`. SSH (`22`) and LuCI (`80`/`443`) are blocked on `wan`.
- **Wi-Fi ACS:** `wpad-basic-mbedtls` on OpenWrt `25.12.x` includes `acs_survey`. On boot/reload, `hostapd` scans and picks the least-crowded channel automatically (it selected channel `6`, `2.437 GHz`, `20 dBm`, avoiding channel `1`). `rt2800soc` logs harmless `missing noise floor` messages during the survey.
- **No need for `packet_steering` / `irqbalance`:** The MT7620A is single-core, and hardware flow offloading does not accelerate USB (`usb0`).
- **MTU `1400` on `wwan` (`usb0`) + `mtu_fix='1'`:** Combined with `fw4`'s automatic egress TCP MSS clamping (`maxseg size set rt mtu` → `1360`), lowering `usb0` MTU from `1500` to `1400` eliminated oversized-frame stalls on weak indoor LTE (`files.pythonhosted.org` DF ping avg dropped from `631 ms` / `1,441 ms` max with bursts of loss to `169 ms` / `401 ms` max with `0%` loss; `PySide6_WebEngine` download throughput rose from `432 kB/s` to `1,007 kB/s`).
- **`HT20` on 2.4 GHz:** Switching `wireless.radio0.htmode` from `HT40` to `HT20` (auto-selected channel `11`, `2.462 GHz`) stabilized PC-to-router latency at a flat `1 ms` (`0%` loss).
- **Why not `sqm-scripts` / CAKE:** On OpenWrt `25.12.x`, `sqm-scripts` pulls in 17 packages (`+1.3 MiB`, including `iptables-nft`), and fixed-rate shaping wastes bandwidth on variable-rate LTE. Built-in `fq_codel` stays active on `usb0`.

---

### 5. Watchdog Recovery (`watchcat`)

Two-stage watchdog: restart `wwan` after 5 minutes of failed pings to `1.1.1.1`, and reboot only as a last resort after 15 minutes of continuous failure.

```bash
ssh we826 "sh -s" << 'EOF'
uci -q delete watchcat.@watchcat[0] || true

uci set watchcat.wwan_recover=watchcat
uci set watchcat.wwan_recover.mode='restart_iface'
uci set watchcat.wwan_recover.period='5m'
uci set watchcat.wwan_recover.pinghosts='1.1.1.1'
uci set watchcat.wwan_recover.pingperiod='60s'
uci set watchcat.wwan_recover.pingsize='standard'
uci set watchcat.wwan_recover.addressfamily='ipv4'
uci set watchcat.wwan_recover.interface='@wwan'
uci set watchcat.wwan_recover.reset_failure_timer='1'

uci set watchcat.last_resort_reboot=watchcat
uci set watchcat.last_resort_reboot.mode='ping_reboot'
uci set watchcat.last_resort_reboot.period='15m'
uci set watchcat.last_resort_reboot.pinghosts='1.1.1.1'
uci set watchcat.last_resort_reboot.pingperiod='60s'
uci set watchcat.last_resort_reboot.pingsize='standard'
uci set watchcat.last_resort_reboot.addressfamily='ipv4'
uci set watchcat.last_resort_reboot.forcedelay='30'

uci commit watchcat
/etc/init.d/watchcat enable
/etc/init.d/watchcat restart
EOF
```

> **Tip:** If testing with no active SIM inserted, temporarily run `ssh we826 "/etc/init.d/watchcat stop"` so `last_resort_reboot` doesn't reboot the router every 15 minutes.

---

### 6. Automatic SIM / Carrier Switching (PC-Free!)

Copy the three scripts from [`scripts/`](scripts/) onto the router:

```bash
scp scripts/switch-carrier.sh scripts/sim-auto-apn.sh we826:/root/
scp scripts/rc.local we826:/etc/rc.local
ssh we826 "chmod +x /root/switch-carrier.sh /root/sim-auto-apn.sh"
```

- **Manual switch (or auto-detect):**
  ```bash
  ssh we826 "/root/switch-carrier.sh auto"     # detect from AT+CIMI
  ssh we826 "/root/switch-carrier.sh cellcom"  # or hot, partner, pelephone, golan, 019, we4g, or custom APN
  ```
- **Boot-time auto-detect (no PC needed):** On power-cycle after a SIM swap, `/etc/rc.local` runs `/root/sim-auto-apn.sh` in the background. It waits for `AT+CPIN? READY`, checks `AT+CIMI` against the stored `AT+CGDCONT=1` APN, and:
  - Does **nothing** if the APN already matches (fast boot, no modem reset).
  - Runs `/root/switch-carrier.sh auto` if you swapped to a different major Israeli carrier (`42501`/`42502`/`42503`/`42507`/`42508`).
  - Logs and exits safely for unknown prefixes (e.g., MVNOs/foreign SIMs).
- **BusyBox `tr` gotcha fixed:** OpenWrt's BusyBox `tr` does not enable POSIX character classes, so `tr '[:upper:]' '[:lower:]'` mangled `"auto"` into `"alto"` and set the APN to literally `"auto"`. `switch-carrier.sh` uses `tr 'A-Z' 'a-z'` instead.

Test safely without disrupting a working connection:
```bash
ssh we826 "/root/switch-carrier.sh --help && /root/sim-auto-apn.sh --dry-run"
```

---

### 7. Optional: USB Thumb Drive Shared Over LAN (`ksmbd`)

#### Why `ksmbd` instead of `samba4`?
Simulated install sizes on OpenWrt `25.12.6` (starting from `13.4 MiB` installed):

| Package Set | Total Installed Size | Delta | Fits 16 MB Flash? |
| :--- | :--- | :--- | :--- |
| **`ksmbd-server`** + storage + FAT32/ext4/exFAT + `luci-app-ksmbd` | **15.4 MiB** | **+2.0 MiB** (`~1.0M` JFFS2) | **Yes (recommended)** |
| `vsftpd` + storage + FAT32/ext4 | `14.5 MiB` | `+1.1 MiB` | Yes (FTP only) |
| `samba4-server` + storage + FAT32/ext4 | `56.3 MiB` | `+42.9 MiB` | **No** |

Install and enable auto-mount + LAN-only guest SMB share:

```bash
ssh we826 "apk add kmod-usb-storage block-mount kmod-fs-vfat kmod-fs-ext4 kmod-fs-exfat ksmbd-server luci-app-ksmbd"

ssh we826 "sh -s" << 'EOF'
uci set fstab.@global[0].anon_mount='1'
uci commit fstab

uci set ksmbd.@globals[0].interface='lan'
uci set ksmbd.@globals[0].description='WE826 USB Share'
uci set ksmbd.usb=share
uci set ksmbd.usb.name='usb'
uci set ksmbd.usb.path='/mnt'
uci set ksmbd.usb.read_only='no'
uci set ksmbd.usb.guest_ok='yes'
uci set ksmbd.usb.force_root='1'
uci set ksmbd.usb.create_mask='0666'
uci set ksmbd.usb.dir_mask='0777'
uci commit ksmbd

/etc/init.d/ksmbd enable
/etc/init.d/ksmbd restart
EOF
```

Access from LAN devices (WAN/4G remains blocked by firewall):
- **Windows:** `\\192.168.1.1\usb`
- **Linux:** `smb://192.168.1.1/usb`
- **macOS:** `Cmd + K` → `smb://192.168.1.1/usb`
- **LuCI:** *Services → Network Shares*

> Store files inside the mounted drive subfolder (e.g., `/mnt/sda1`), not directly in `/mnt`. Stick to low-power USB flash drives rather than spinning HDDs, since the USB port shares power with the internal 4G modem.

---

### 8. SMS Support (`sms-tool` CLI + `luci-app-sms-tool-js` Web UI)

The Quectel EC200A-EU exposes AT ports on `/dev/ttyUSB1` (USB interface `03`) and `/dev/ttyUSB2` (USB interface `04`). **Do not use `/dev/ttyUSB0`** — it is the diagnostic port and streams binary data.

1. **Install `sms-tool` from the official OpenWrt `25.12` `apk` feed** (16 KiB installed, PDU mode for Hebrew/Unicode SMS):
   ```bash
   ssh we826 "apk add sms-tool"
   ```

2. **Install `luci-app-sms-tool-js` (optional web UI, third-party `.apk`)** — not present in the official OpenWrt `25.12` `apk` feeds, so install the release from [4IceG/luci-app-sms-tool-js](https://github.com/4IceG/luci-app-sms-tool-js/releases/latest) (`39 KB`, `noarch`; pulls in `chat` and `comgt` automatically):
   ```powershell
   # Windows PowerShell: download, verify SHA-256, upload, and install
   $url = "https://github.com/4IceG/luci-app-sms-tool-js/releases/download/2.0.43-r20261227/luci-app-sms-tool-js-2.0.43-r20261227.apk"
   $out = "$env:TEMP\luci-app-sms-tool-js-2.0.43-r20261227.apk"
   Invoke-WebRequest -Uri $url -OutFile $out
   (Get-FileHash $out -Algorithm SHA256).Hash.ToLower()
   # Expected: dc9f1b08071c8227ede9b66afbccb1404c52f75194e5669f07463fdd0f783677
   scp -O $out we826:/tmp/
   ssh we826 "apk add --allow-untrusted /tmp/luci-app-sms-tool-js-2.0.43-r20261227.apk && rm -f /tmp/luci-app-sms-tool-js-2.0.43-r20261227.apk"
   ```
   *(Because the package is outside official OpenWrt feeds, `--allow-untrusted` is required.)*

3. **Configure `/etc/config/sms_tool_js` for EC200A-EU + Israel** (`storage='ME'` matches the modem's default `AT+CPMS?` storage of 180 slots vs. 10 on `SM`; `pnumber='972'` replaces the default Polish prefix `48`; `pdu='0'` keeps PDU decoding enabled):
   ```bash
   ssh we826 "sh -s" << 'EOF'
   uci set sms_tool_js.@sms_tool_js[0].storage='ME'
   uci set sms_tool_js.@sms_tool_js[0].pnumber='972'
   uci set sms_tool_js.@sms_tool_js[0].readport='/dev/ttyUSB2'
   uci set sms_tool_js.@sms_tool_js[0].sendport='/dev/ttyUSB2'
   uci set sms_tool_js.@sms_tool_js[0].ussdport='/dev/ttyUSB2'
   uci set sms_tool_js.@sms_tool_js[0].atport='/dev/ttyUSB2'
   uci commit sms_tool_js
   rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
   /etc/init.d/rpcd restart
   EOF
   ```

4. **LuCI menu paths:**
   - **Modem → SMS Messages → Received Messages**
   - **Modem → SMS Messages → Send Messages**
   - **Modem → SMS Messages → USSD Codes**
   - **Modem → SMS Messages → AT Commands**
   - **Modem → SMS Messages → Configuration**

5. **CLI usage** (always pass `-d /dev/ttyUSB2`, since `sms_tool` defaults to `/dev/ttyUSB0`):
   ```bash
   ssh we826 "sms_tool -d /dev/ttyUSB2 status"                        # storage usage (ME default, or -s SM)
   ssh we826 "sms_tool -d /dev/ttyUSB2 recv"                          # read inbox (PDU/Hebrew/Unicode)
   ssh we826 "sms_tool -d /dev/ttyUSB2 -j recv"                       # JSON output
   ssh we826 "sms_tool -d /dev/ttyUSB2 send +972501234567 'Message'"  # send SMS
   ssh we826 "sms_tool -d /dev/ttyUSB2 delete 1"                      # delete by index (or 'all')
   ```

Verified on Cellcom IL without disrupting `usb0`: `AT+CPIN?` `READY`, `AT+CMGF?` `0` (PDU mode), `AT+CSCA?` `"+972521100059",145`, storage `ME` (`0/180`) and `SM` (`0/10`), and `ping 1.1.1.1` unaffected.

---

### 9. Optional: Data Usage Tracking (`vnstat2` + `nlbwmon`)

Because OpenWrt symlinks `/var -> /tmp` (RAM), both trackers lose history on reboot unless pointed at persistent storage under `/etc/`. Disabling `flow_offloading` (`flow_offloading='0'`) ensures **accurate** counts for both total and per-device traffic (at typical `5–35 Mbps` LTE speeds on the MT7620A, CPU overhead is small):

| Package Set | Role | Simulated Size | Accurate with `flow_offloading='0'`? |
| :--- | :--- | :--- | :--- |
| **`vnstat2` + `luci-app-vnstat2`** | Interface-level hourly/daily/monthly totals & graphs (`usb0`) | `10 pkgs`, `+2.4 MiB` | **Yes** (reads raw `usb0` counters) |
| **`nlbwmon` + `luci-app-nlbwmon`** | Per-device LAN/Wi-Fi usage breakdown (per billing period) | `4 pkgs`, `+0.1 MiB` | **Yes** (full `conntrack` visibility) |

> **Tip:** With `flow_offloading='1'`, offloaded flows bypass `conntrack` and `nlbwmon` undercounts per-device usage (`vnstat2` stays accurate either way). Also note that because the EC200A-EU assigns `usb0` a `192.168.43.x` IP and `nlbwmon`'s default `local_network` includes `192.168.0.0/16`, router-originated traffic on `usb0` appears as an unnamed `-` host unless narrowed to `'lan'`.

Install and configure for a billing cycle renewing on the **2nd of each month** (adjust `MonthRotate` / `database_interval` to match your plan):

```bash
ssh we826 "apk add vnstat2 luci-app-vnstat2 nlbwmon luci-app-nlbwmon"

ssh we826 'sh -e -s' << 'EOF'
/etc/init.d/vnstat stop || true
/etc/init.d/nlbwmon stop || true
mkdir -p /etc/vnstat /etc/nlbwmon

# vnstat2: usb0 only, decimal GB (UnitMode 1), persistent /etc/vnstat, 30m save, renew day 2
# Cap usb0 to 60 Mbit (disable USB 2.0 425 Mbit auto-detection) to reject bogus wraparound spikes
sed -i \
  -e 's|^;\?Interface .*|Interface "usb0"|' \
  -e 's|^;\?DatabaseDir .*|DatabaseDir "/etc/vnstat"|' \
  -e 's|^;\?UnitMode .*|UnitMode 1|' \
  -e 's|^;\?BandwidthDetection .*|BandwidthDetection 0|' \
  -e 's|^;\?SaveInterval .*|SaveInterval 30|' \
  -e 's|^;\?MonthRotate .*|MonthRotate 2|' \
  /etc/vnstat.conf
grep -q '^;\?MaxBWusb0 ' /etc/vnstat.conf \
  && sed -i 's|^;\?MaxBWusb0 .*|MaxBWusb0 60|' /etc/vnstat.conf \
  || sed -i '/^#MaxBWeth0 /a MaxBWusb0 60' /etc/vnstat.conf

uci -q delete vnstat.@vnstat[0].interface || true
uci add_list vnstat.@vnstat[0].interface='usb0'
uci commit vnstat

# nlbwmon: persistent /etc/nlbwmon, 1h commit, gzip archives (6 mos), renew day 2
uci set nlbwmon.@nlbwmon[0].database_directory='/etc/nlbwmon'
uci set nlbwmon.@nlbwmon[0].database_interval='2'
uci set nlbwmon.@nlbwmon[0].commit_interval='1h'
uci set nlbwmon.@nlbwmon[0].database_compress='1'
uci set nlbwmon.@nlbwmon[0].database_generations='6'
uci commit nlbwmon

# Preserve databases & config across sysupgrades
for p in /etc/vnstat.conf /etc/vnstat/ /etc/nlbwmon/ /etc/hotplug.d/ntp/50-vnstat; do
  grep -qxF "$p" /etc/sysupgrade.conf || echo "$p" >> /etc/sysupgrade.conf
done

# Start vnstat only after NTP sync (avoid no-RTC sysfixtime btime collision on fast reboots);
# keep K50vnstat so shutdown still flushes vnstat.db cleanly.
cat << 'NTP_EOF' > /etc/hotplug.d/ntp/50-vnstat
#!/bin/sh
TIMEVALIDFILE="/var/state/vnstat-ntp-started"

[ "$ACTION" = "stratum" ] || exit 0
[ -f "$TIMEVALIDFILE" ] && exit 0

touch "$TIMEVALIDFILE"
logger -t vnstat-ntp "NTP synced; starting vnstatd"
/etc/init.d/vnstat start
NTP_EOF
chmod 644 /etc/hotplug.d/ntp/50-vnstat
rm -f /etc/rc.d/S60vnstat
touch /var/state/vnstat-ntp-started

/etc/init.d/vnstat start
/etc/init.d/nlbwmon enable && /etc/init.d/nlbwmon start
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache && /etc/init.d/rpcd restart
EOF
```

- **LuCI paths:** *Status → Traffic Monitor (vnStat)* (accurate total) and *Services → Bandwidth Monitor* (per-device estimate).
- **CLI quick check:** `ssh we826 "vnstat -i usb0"`
- **Zero-package modem counter:** Quectel EC200A-EU exposes `AT+QAUGDCNT?` (`0` by default), though on `EC200AEUHAR01A26M16` `AT+QGDCNT?` returns `+CME ERROR: 50` (so use `vnstat2` as the router counter).

#### Optional: Friendlier UI & 100 GB Overview Card

Install the official Material theme (`luci-theme-material`, auto-activated with `bootstrap` kept as fallback) and card-style Dashboard (`luci-mod-dashboard`) — both are tiny single packages (`+0.1 MiB` combined):

```bash
ssh we826 "apk add luci-theme-material luci-mod-dashboard"
scp -O scripts/luci/12_sim_quota.js we826:/www/luci-static/resources/view/status/include/12_sim_quota.js
scp -O scripts/luci/luci-sim-quota.json we826:/usr/share/rpcd/acl.d/luci-sim-quota.json
ssh we826 "chmod 644 /www/luci-static/resources/view/status/include/12_sim_quota.js /usr/share/rpcd/acl.d/luci-sim-quota.json && rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache && /etc/init.d/rpcd restart"
```

Create `/etc/sim_quota.json` (optional; defaults apply if missing) to adjust the monthly cap, reset day, or calibrate against Cellcom's official counter (`offset_bytes` is signed — positive if the carrier reports higher than `vnstat2`, negative if lower):

```json
{
  "quota_bytes": 100000000000,
  "reset_day": 2,
  "offset_bytes": 0
}
```

The Overview card displays the usage bar, remaining GB and reset countdown, **Daily Pace** (`GB/day budget · GB/day avg (day N)`), and down/up breakdown (showing `offset ±X` only when non-zero). Add `12_sim_quota.js`, `luci-sim-quota.json`, `/etc/sim_quota.json`, `/www/cgi-bin/sim-quota`, `/etc/sim_quota_phone.json`, and `/etc/sim_quota.token` to `/etc/sysupgrade.conf` so they survive future sysupgrades. Hard-refresh LuCI (`Ctrl+F5`) to see the **Dashboard** page and the **SIM Monthly Data (Cellcom 100 GB)** card on *Status → Overview*.

> **32-bit boot spike note (fixed 2026-12-30):** On MT7620A, a reboot combined with an NTP `btime` jump on startup (no hardware RTC) can trigger a bogus 32-bit counter wraparound in `vnstat2` (e.g., `2.56 GiB rx / 3.93 GiB tx` recorded in one 5-minute bucket at `19:30` right as `vnstatd` started at `19:32:12`). Stop `vnstat`, pull `/etc/vnstat/vnstat.db`, delete the spike row from `fiveminute` and subtract it from `hour`/`day`/`month`/`year`/`top`/`interface`, verify `PRAGMA integrity_check`, upload, and restart `vnstat`.

#### Combined Quota Sync (Qin F22 ↔ WE826-T2)

When the 100 GB Cellcom plan is shared with a **Qin F22 Pro** running the companion [qin_F22](https://github.com/elonuziel/qin_F22) repo (`qin_gestures` `v1.8`), deploy the LAN-only `ucode` CGI endpoint (zero extra packages needed on OpenWrt 25.12):

```bash
scp -O scripts/luci/sim-quota.uc we826:/www/cgi-bin/sim-quota
ssh we826 "chmod 755 /www/cgi-bin/sim-quota"
```

- **Endpoint:** `http://192.168.1.1/cgi-bin/sim-quota` (behind `uhttpd` `rfc1918_filter='1'` + `wan` firewall `input='REJECT'`, plus an in-script RFC1918 `REMOTE_ADDR` check).
- **Optional token auth:** Create `/etc/sim_quota.token` with a random string and enter the same value in *Qin Gestures → Shared 100 GB Data Quota → Router…* (`Authorization: Bearer <token>` header — OpenWrt `uhttpd` strips arbitrary `X-*` CGI headers; never commit the token to git).
- **Contract:**
  - `GET` returns `{ ok, router_rx, router_tx, router_bytes, router_updated, phone_active, phone_rx, phone_tx, phone_bytes, phone_ts, phone_cycle, offset_bytes, quota_bytes, reset_day, cycle_start, next_reset, days_left, days_elapsed, combined_bytes, remaining_bytes, pct, safe_pace_bytes, avg_pace_bytes, server_ts }`.
  - `POST` accepts `{ "rx": <int>, "tx": <int>, "ts": <epoch_sec>, "cycle": "YYYY-MM-DD", "device": "qin-f22" }`, writes `/etc/sim_quota_phone.json` atomically, and returns the freshly recomputed combined JSON.
- **No double-counting:** The Qin F22 sends **cellular-only** traffic (excluding metered WE826 Wi-Fi `wlan0`). Because DumberOS 21's `BpfNetMaps.swapActiveStatsMap()` fails with `code 22 (EINVAL)` (making Android's built-in *Settings → Mobile data usage* report `0 MB`), `qin_gestures` `v1.8` automatically falls back to persistent `/proc/net/dev` metered `ccmni*` counters (excluding IMS `ccmni1`). Both the CGI endpoint and `12_sim_quota.js` ignore stale phone entries whose `cycle` does not match the current `cycle_start`.
- **Verified live (2026-12-31):** End-to-end two-way sync confirmed with `qin_gestures` `v1.8` (CI run `52828729812`), updating `/etc/sim_quota_phone.json` atomically. Calibrated `/etc/sim_quota.json` `offset_bytes` to `82119169740` (`+82.12 GB`) for the `2026-12-02` cycle to match `85.00 GB / 100.00 GB` (`85.0%`, `15.00 GB` left) — remember to reset `offset_bytes` to `0` on `2027-01-02`.
- **LuCI offset editor & monthly auto-reset (2027-01-02):** Added an **Edit Offset** modal dialog (`ui.showModal`, polling-safe) to the Overview widget (`12_sim_quota.js`) with signed GB/MB/Bytes input, **Set to 0**, live preview, and a **Reset offset automatically every billing month** toggle (`reset_offset_monthly` + `offset_cycle` in `/etc/sim_quota.json`). Granted authenticated LuCI `write` ACL strictly to `/etc/sim_quota.json` (`luci-sim-quota.json`) and updated `sim-quota.uc` to expose and atomically persist monthly offset resets when the billing cycle rolls over. Deployed and verified live on router (`ucode -c`, `node --check`, MD5 match, `GET /cgi-bin/sim-quota`).

---

### 10. Switch PC Ethernet Back to DHCP

Once 4G works, switch your PC Ethernet interface back from the temporary static setup profile (`192.168.1.10/24`, no gateway) to DHCP (e.g., on Ubuntu with NetworkManager):

```bash
nmcli connection modify "we826-setup" connection.autoconnect no
nmcli connection up "Wired connection 1"
```

---

### 11. Full Backup & Sysupgrade Notes

To preserve custom scripts, traffic databases, and the Overview quota widget across `owut` / `sysupgrade`, add `/root/`, `/etc/sysupgrade.conf`, `/etc/vnstat.conf`, `/etc/vnstat/`, `/etc/nlbwmon/`, `/etc/hotplug.d/ntp/50-vnstat`, `/www/luci-static/resources/view/status/include/12_sim_quota.js`, and `/usr/share/rpcd/acl.d/luci-sim-quota.json` to `/etc/sysupgrade.conf`. After a `vnstat2` reinstall/upgrade, remove `/etc/rc.d/S60vnstat` again (keep `K50vnstat`) so `vnstatd` stays gated on NTP sync. When running `owut` against `25.12.x`, exclude the third-party SMS UI (`owut download -V 25.12.7 -r luci-app-sms-tool-js`) and reinstall it afterwards via `apk add --allow-untrusted`.

```bash
ssh we826 "tar czf - /etc/config /etc/rc.local /root/switch-carrier.sh /root/sim-auto-apn.sh" \
  > "backups/we826-full-backup-$(date +%Y%m%d-%H%M%S).tar.gz"
```

---

## Measured Benchmarks (Cellcom IL, Router-Originated)

Measured directly on the WE826-T2 via Cloudflare (`speed.cloudflare.com`), `nwscanmode=3`, `20 MB` download / `5 MB` upload:

| Metric | Result | Notes |
| :--- | :--- | :--- |
| **Ping `1.1.1.1` (20 pkts)** | **26.53 ms avg** (`18.16`–`33.62` ms) | `0%` packet loss |
| **Ping `8.8.8.8` (10 pkts)** | **25.98 ms avg** (`19.04`–`38.12` ms) | `0%` packet loss |
| **DNS lookup** | `0.04`–`0.05 s` | `cloudflare.com` / `example.org` |
| **Download (20 MB, HTTP)** | **26.40 Mbps** (`3.30 MB/s`) | `6.06 s` |
| **Download (20 MB, HTTPS)** | **24.10 Mbps** (`3.01 MB/s`) | `6.64 s` (includes MT7620A TLS CPU overhead) |
| **Upload (5 MB, HTTP)** | **21.29 Mbps** (`2.66 MB/s`) | `1.97 s` |

### LTE Band Comparison (Indoor, Cellcom IL)

| Band | Frequency | Width | RSRP | RSRQ | SINR | Ping (`1.1.1.1`) | Download (20 MB) | Upload (5 MB) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Band 7** | 2600 MHz | 20 MHz | `-105 dBm` | `-16 dB` | `-4` | `26.53 ms` | **26.40 Mbps** | **21.29 Mbps** |
| **Band 3** | 1800 MHz | 20 MHz | `-95 dBm` | `-13 dB` | `-1` | `24.70 ms` | `15.70 Mbps` | `13.49 Mbps` |
| **Band 28** | 700 MHz | 10 MHz | `-84 dBm` | `-17 dB` | `-3` | `32.48 ms` (`~22 ms` steady) | `4.73 Mbps` | `9.49 Mbps` |

All bands were left unlocked (`d3,1a0080800d5`) for automatic failover and SIM-swap compatibility — the modem later returned to Band 7 automatically with improved signal (`-99 dBm`, `SINR +2`).

A later indoor spot check (Dec 2026, with `MTU 1400` + `HT20` + `roamservice=2`) confirmed why keeping all bands unlocked matters:

| Band | Frequency | Width | RSRP | RSRQ | SINR | Ping (`1.1.1.1`) | Download (10 MB HTTPS) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Band 3 (auto)** | 1800 MHz | 20 MHz | `-106` to `-108 dBm` | `-13` to `-17 dB` | `-2` to `-3 dB` | `33.7 ms` (`0%` loss) | **9.3–9.7 Mbps** |
| **Band 28** | 700 MHz | 10 MHz | `-103 dBm` | `-18 dB` | `+1 dB` | **`27.1 ms`** (`0%` loss) | `4.6 Mbps` |
| **Band 7** | 2600 MHz | 20 MHz | `-117 dBm` | `-14 dB` | `-6 dB` | `151.1 ms` (`20%` loss) | `3.3 Mbps` |
| **Band 1** | 2100 MHz | — | — | — | — | Did not register | — |

---

## Troubleshooting Notes

- **WE826-T2 front-panel LEDs (8 total) vs. LuCI LED Configuration:** OpenWrt uses the generic `zbt-we826` Device Tree, which exposes `green:power`, `green:usb`, and `green:wifi` (plus virtual `rt2800soc-phy0::{assoc,quality,radio}` entries from the Wi-Fi driver). Only **`green:wifi`** actually controls a physical LED on the WE826-T2:

  | Front-Panel LED | Actual Color / Source | OpenWrt Control |
  | :--- | :--- | :--- |
  | **Wi-Fi** | Blue (`gpio-552`, active low) | **`green:wifi`** *(set `dev='phy0-ap0'`, not the default `wlan0`, so it reflects live Wi-Fi link/tx/rx)* |
  | **Power** | Red (hardwired to power rail) | None *(`green:power` / `gpio-550` has no visible effect)* |
  | **USB** | Blue, blinking (internal EC200A-EU modem status over USB bus `2c7c:6005`) | None *(`green:usb` / `gpio-551` has no visible effect)* |
  | **WAN, LAN1–LAN4** | Ethernet switch `switch0` (MT7620A) hardware PHY LEDs | None |

  Changing or removing the unused `green:*` / `rt2800soc-phy0::*` entries from the LuCI dropdown requires patching the DTS and rebuilding firmware.
- **Lightweight speedtest / benchmark tools on 16 MB flash (`apk`):** Prefer **`speedtest-netperf`** (`~0.3 MiB` w/ deps) for WAN throughput + bufferbloat and **`iperf3`** (`~0.1 MiB` w/ deps) for LAN/Wi-Fi tests (optional `coremark` is `24 KiB`). Avoid `speedtest-go` (`29 MiB`, will not fit on flash) and `python3-speedtest-cli` (heavy Python dependency). Two gotchas:
  - Installing `netperf` auto-enables `netserver` on TCP port `12865` (no WAN firewall rule); if client-only, run `/etc/init.d/netserver stop && /etc/init.d/netserver disable`.
  - If the default `netperf.bufferbloat.net` server fails to connect, specify a working server explicitly (e.g., `speedtest-netperf.sh -H netperf-eu.bufferbloat.net -4 -p 1.1.1.1 -i 5 -s 15`). For unthrottled cellular measurements, run a speedtest from a wired Ethernet client behind the router to avoid CPU overhead on the MT7620A.
- **Optional hourly signal + speed cron logger (`scripts/speedlog.sh`):** Logs `timestamp,band,width_mhz,pci,rsrp,rsrq,rssi,sinr,ping_ms,dl_mbps,ul_mbps` to `/etc/speedlog.csv` (rolling cap of `MAX_ROWS=1000` rows, ~75 KB / ~6 weeks; uses ~10 MB/run ≈ ~7.2 GB/month). Requires `socat`, `uclient-fetch`, and `netperf`:
  ```bash
  scp -O scripts/speedlog.sh we826:/root/speedlog.sh
  ssh we826 "chmod +x /root/speedlog.sh && (grep -qxF '/etc/speedlog.csv' /etc/sysupgrade.conf || echo '/etc/speedlog.csv' >> /etc/sysupgrade.conf)"
  printf '0 * * * * /root/speedlog.sh\n' | ssh we826 "cat > /etc/crontabs/root && chmod 600 /etc/crontabs/root && /etc/init.d/cron enable && /etc/init.d/cron restart"
  ```
  View with `ssh we826 "cat /etc/speedlog.csv"`; stop anytime with `ssh we826 "rm /etc/crontabs/root && /etc/init.d/cron stop"`.
- **`vnstat2` phantom ~7 GB spike after reboot (fixed 2026-12-30):** During a fast reboot on the no-RTC WE826-T2, `S00sysfixtime` restored the clock to the saved shutdown timestamp (`19:30:23`), and `S60vnstat` started at `19:32:12` *before* `S98sysntpd` stepped the clock forward (`+631 s` to `19:40:04`). That made the new boot's `btime` (`19:29:33`) match the DB's previous `btime` within `BootVariation` (`15 s`), so `vnstatd` treated `usb0`'s reset-to-zero counter as a **32-bit wraparound** (`2^32 - old + new`: `2.75 GB rx` / `4.22 GB tx`, matching row `2026-12-30 19:30:00` to the exact byte). Because `vnstatd` auto-detected USB 2.0's `425 Mbit` link speed, the resulting `73.3` / `112.6 Mbit/s` rates over the 300 s bucket slipped past sanity checks. **Mitigations applied:**
  1. **NTP-gated startup:** Removed `/etc/rc.d/S60vnstat` (kept `K50vnstat` for clean shutdown flush) and added `/etc/hotplug.d/ntp/50-vnstat` (preserved in `/etc/sysupgrade.conf`) to start `vnstatd` once per boot on `ACTION=stratum`.
  2. **Realistic LTE speed cap:** Set `BandwidthDetection 0` and `MaxBWusb0 60` in `/etc/vnstat.conf` (verified `Monitoring (1): usb0 (60 Mbit)` in `logread -e vnstat`). Adjust `MaxBWusb0` upward if your tower ever exceeds 60 Mbps; do **not** force `64bitInterfaceCounters 1` on 32-bit `mipsel`.
- **Stuck in `LIMSRV` / `+CEER: "12 Location Area not allowed"`:** Ensure `AT+QCFG="nwscanmode",3` (LTE-only) is set so the modem stays off restricted/decommissioned 2G GSM cells.
- **Check auto-APN logs after a reboot:** `ssh we826 "logread -e sim-auto-apn"`
- **Check signal & serving cell:**
  ```bash
  ssh we826 "printf 'AT+COPS?\r\nAT+CEREG?\r\nAT+CGPADDR=1\r\nAT+QENG=\"servingcell\"\r\n' | socat -T 2 - /dev/ttyUSB2,crnl,b115200,raw,echo=0"
  ```
- **Avoid `socat -T` vs `-t` trap:** When piping a slow command like `AT+COPS=?`, use lowercase `-t 45` (wait after stdin EOF), not uppercase `-T 45` (inactivity timeout, which exits right after EOF).

---

## License

This project is licensed under the [MIT License](LICENSE).
