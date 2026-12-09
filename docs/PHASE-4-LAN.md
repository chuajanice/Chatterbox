# Phase 4 LAN test on Windows and Android

Use a laptop and phone on the same Wi-Fi. Start in the Chatterbox project folder on branch `jan`. This procedure uses a separate SQLite database and upload directory. Keep the same PowerShell window open through the restart test.

## 1. Check the local address and start a test instance

```powershell
ipconfig
$lanTest = Join-Path $env:TEMP ("Chatterbox-LAN-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $lanTest | Out-Null
$env:CHATTERBOX_STORAGE = 'sqlite'
$env:CHATTERBOX_DB_PATH = Join-Path $lanTest 'test.sqlite'
$env:CHATTERBOX_FILES_DIR = Join-Path $lanTest 'uploads'
$env:CHATTERBOX_HOST = '0.0.0.0'
$env:PORT = '3000'
$env:HTTPS = '0'
npm.cmd start
```

Read the current Wi-Fi IPv4 address and subnet mask from `ipconfig`. On the laptop open `http://localhost:3000/api/health`. On the phone use the laptop’s address, for example `http://192.168.254.115:3000/api/health` if that is still its address. Both should return `{"ok":true,"status":"running"}`. Disable mobile data on the phone and use a Wi-Fi network or hotspot with no internet uplink to verify offline LAN operation.

If the laptop passes and the phone times out, check the phone’s Wi-Fi address and subnet mask. With the reference /24 mask, both addresses should begin with the same three numbers. In a second PowerShell window check the listener and active network profile:

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess
Get-NetConnectionProfile | Select-Object InterfaceAlias,NetworkCategory
Get-NetFirewallApplicationFilter -Program (Get-Command node.exe).Source | Get-NetFirewallRule | Select-Object DisplayName,Enabled,Direction,Action,Profile
```

The expected listening address is `0.0.0.0`. If the devices are on guest Wi-Fi, client isolation may prevent them from connecting.

## 2. Verify accounts, chat and voice

The phone can check reachability over HTTP. Chatterbox requires HTTPS for LAN sign-in, and the phone browser needs a secure origin and microphone permission for a voice call. If trusted certificates already cover the laptop’s current IP on both devices, stop the HTTP instance with Ctrl+C, set `$env:HTTPS = '1'`, and run `npm.cmd start` again. Use the printed HTTPS addresses. If trusted HTTPS is deferred, record the HTTP result and leave the following checks pending.

| Check | Pass condition |
| --- | --- |
| Accounts and contacts | Register a test account on each device. Each user sees the other online with the correct name and can add them to favorites. |
| Real-time messaging | Send a direct message in each direction. Both appear without refreshing. |
| Private file sharing | Upload a small text file from the laptop. Download it on the phone and compare its contents. |
| Restart | Stop Chatterbox with Ctrl+C and restart it in the same terminal. Both users can reopen the DM, see the earlier messages and download the same file. |
| One-to-one voice | With internet unavailable and Wi-Fi still connected, call from the phone. Accept on the laptop, confirm each person can hear the other, then hang up and check that both screens leave the call. Use headphones or separate the devices to avoid feedback. |

Report which devices and browsers you used, whether internet was disconnected, which rows passed, and the exact error at the first failure. The automated suites use loopback and simulated call participants. The physical results establish LAN reachability and real microphone audio.
