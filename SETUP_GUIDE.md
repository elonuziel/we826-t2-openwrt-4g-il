# WE826-T2 (Quectel EC200A-EU) + OpenWrt + Antigravity Setup Guide

Covers **Windows 10 LTSC**, **Windows 11**, **Antigravity with WSL**, and **native Ubuntu**. Keep your PC connected to **Wi-Fi (for internet)** while wired to the router's **YELLOW LAN** port over Ethernet so Antigravity stays online throughout setup.

## Direct Download & Reference Links

- **Recommended (Custom Build with EC200A-EU Drivers):** [OpenWrt Firmware Selector](https://firmware-selector.openwrt.org/) — search for `ZBT-WE826 (16M)` and append the exact EC200A-EU package list in Phase 2 below.
- **Direct Official 24.10.5 Image (16 MB Flash, bare):** [openwrt-24.10.5-ramips-mt7620-zbtlink_zbt-we826-16m-squashfs-sysupgrade.bin](https://downloads.openwrt.org/releases/24.10.5/targets/ramips/mt7620/openwrt-24.10.5-ramips-mt7620-zbtlink_zbt-we826-16m-squashfs-sysupgrade.bin)
- **Device Wiki & Techdata:** [OpenWrt Wiki — ZBT WE-826](https://openwrt.org/toh/zbtlink/we-826) | [ZBT WE826-T 16M Techdata](https://openwrt.org/toh/hwdata/zbt/zbt_we826t_16m)

## Phase 1: Wiring, SIM & Dual-Network Setup (Keep Wi-Fi Online)

1. **SIM check:** Make sure your active Cellcom (or other Israeli) SIM has **SIM PIN lock disabled** and that both 4G antennas are screwed on tightly.
2. **Physical cable:** Plug an Ethernet cable from your PC into any **YELLOW LAN** port on the WE826-T2. *(Never plug your PC into the blue WAN port.)*
3. **Set static Ethernet IP with NO Gateway** (so Wi-Fi keeps your internet while Ethernet reaches `192.168.1.1`):

### On Windows 10 LTSC, Windows 11, or Windows + WSL

- Press `Win + R`, type `ncpa.cpl`, press **Enter**.
- Right-click **Ethernet** → **Properties** → double-click **Internet Protocol Version 4 (TCP/IPv4)**.
- Select **Use the following IP address**:
  - **IP address:** `192.168.1.10`
  - **Subnet mask:** `255.255.255.0`
  - **Default gateway:** *(leave completely blank!)*
  - **DNS:** *(leave blank)*
- Click **OK** → **OK**. *(This automatically works for WSL too.)*

### On Native Ubuntu (Desktop or Server with NetworkManager)

Run in an Ubuntu terminal (replace `eth0` / `enp...` with your Ethernet interface name from `nmcli device status`):

```bash
nmcli device status
# Example using connection name "Wired connection 1" (adjust if different):
nmcli connection modify "Wired connection 1" ipv4.method manual ipv4.addresses 192.168.1.10/24 ipv4.gateway "" ipv4.never-default yes
nmcli connection up "Wired connection 1"
```

*Note for all OSes: If your home Wi-Fi already uses `192.168.1.x`, use a phone hotspot for PC internet during initial setup, then ask Antigravity to move the WE826 LAN subnet to `192.168.8.1`.*

## Phase 2: Build & Flash Clean OpenWrt 24.10.x (EC200A-EU Tuned)

1. Open [https://firmware-selector.openwrt.org](https://firmware-selector.openwrt.org).
2. Search for **`ZBT-WE826 (16M)`** and select the latest **24.10.x** stable release.
3. Click **Customize installed packages and/or first boot script** and **append** this lean package list specifically for your **Quectel EC200A-EU** (`usb0` ECM/RNDIS + AT serial):

```text
kmod-usb-net-cdc-ether kmod-usb-net-rndis kmod-usb-serial-option usbutils picocom socat watchcat luci-app-watchcat
```

4. Click **Request Build** and download the **`SYSUPGRADE`** `.bin` file.
5. **Flash from your stock ZBT "Local upgrade" screen (`http://192.168.1.1`):**
   - Go to the **Upgrade** tab (**Local upgrade**).
   - Click **upload** and choose the downloaded `sysupgrade.bin`.
   - Ensure **keep configuration upgrade or not** is set to **`do not save`**.
   - Click **upgrade** and wait 3–5 minutes without unplugging power.
   - *(Fallback if the stock UI rejects the file: unplug power, hold Reset, plug power back in while holding Reset for ~8 seconds, release, and open `http://192.168.1.1` for U-Boot web recovery.)*

## Phase 3: First Login & Passwordless SSH (All 4 Environments)

1. Open `http://192.168.1.1`, log in as `root` (empty password), and set a strong **root password** under **System → Administration**.
2. Generate an SSH key and add the `we826` alias for your platform:

### Option 1 — Windows 10 LTSC (Native PowerShell)

```powershell
# Check if OpenSSH client is installed:
ssh -V
# If not installed, run in Administrator PowerShell:
# Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0

New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.ssh" | Out-Null
ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\id_ed25519_we826" -N '""'
Get-Content "$env:USERPROFILE\.ssh\id_ed25519_we826.pub"
```

Append the `we826` host config in PowerShell:

```powershell
@"
Host we826
    HostName 192.168.1.1
    User root
    IdentityFile ~/.ssh/id_ed25519_we826
    StrictHostKeyChecking accept-new
"@ | Add-Content -Path "$env:USERPROFILE\.ssh\config"
```

### Option 2 — Windows 11 (Native PowerShell)

OpenSSH is pre-installed on Windows 11. Run the exact same `New-Item`, `ssh-keygen`, `Get-Content`, and `Add-Content` commands from **Option 1** above.

### Option 3 — Antigravity with WSL (Ubuntu on Windows)

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_we826 -N ""
cat ~/.ssh/id_ed25519_we826.pub
cat << 'EOF' >> ~/.ssh/config
Host we826
    HostName 192.168.1.1
    User root
    IdentityFile ~/.ssh/id_ed25519_we826
    StrictHostKeyChecking accept-new
EOF
chmod 600 ~/.ssh/config
```

### Option 4 — Native Ubuntu

```bash
sudo apt-get update && sudo apt-get install -y openssh-client
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_we826 -N ""
cat ~/.ssh/id_ed25519_we826.pub
cat << 'EOF' >> ~/.ssh/config
Host we826
    HostName 192.168.1.1
    User root
    IdentityFile ~/.ssh/id_ed25519_we826
    StrictHostKeyChecking accept-new
EOF
chmod 600 ~/.ssh/config
```

### Upload Public Key & Verify (All 4 Environments)

3. Copy the printed `ssh-ed25519 ...` line and paste it into OpenWrt LuCI under **System → Administration → SSH-Keys**, then click **Save & Apply**.
4. Test passwordless SSH from your terminal:

```bash
ssh we826 "uname -a && cat /tmp/sysinfo/model"
```

## Phase 4: Hand Control to Antigravity

1. Unzip `we826-antigravity-kit.zip` into a workspace folder:
   - **Win10 LTSC / Win11:** `C:\we826-ops\`
   - **WSL / Ubuntu:** `~/we826-ops/`
2. Open that folder in **Antigravity**.
3. Approve the first `ssh we826 ...` command (or allow local-network SSH in Antigravity's terminal sandbox settings).
4. Paste **Prompt 1** from `PROMPTS.md`, then **Prompt 2** and **Prompt 3**.

## Phase 5: Final Cutover (After 4G Works)

- **Windows 10 LTSC / Windows 11:** `Win + R` → `ncpa.cpl` → right-click **Ethernet** → **Properties** → **TCP/IPv4** → switch back to **Obtain an IP address automatically** and **Obtain DNS server address automatically**.
- **Native Ubuntu:**
  ```bash
  nmcli connection modify "Wired connection 1" ipv4.method auto ipv4.addresses "" ipv4.gateway "" ipv4.never-default no
  nmcli connection up "Wired connection 1"
  ```
- Disconnect PC Wi-Fi and test browsing/speed directly through the WE826-T2.
