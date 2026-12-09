# Chatterbox v0.5 · from registration to your first Android chat

## 1. Start the laptop server

Use the **improvement** branch on the laptop and Node.js 22.13 or newer. In PowerShell, from your existing Chatterbox project folder:

```powershell
git fetch origin
git switch improvement
git pull --ff-only origin improvement
npm.cmd ci
npm.cmd start
```

Keep the terminal open. An existing installation should use its usual SQLite path and upload directory (or its configured MySQL database). This branch uses the existing accounts and data. The laptop prints an HTTP address like `http://192.168.1.20:3000`. Use the actual address from your terminal. The phone must be on the same trusted Wi-Fi for this LAN address to work. If Windows asks about the firewall, allow the intended private network. Guest Wi-Fi can isolate devices.

## 2. Register and install on one phone

1. Open the printed address in the phone browser. Enter your display name, username and password, then tap **Create account**. A successful registration shows **Account created**. A duplicate username is reported inline. If you already have an account on this server, go straight to **Open Android app**.
2. If Chatterbox v0.5 is installed, Android can open it from this page. If the browser blocks automatic opening, tap **Open Android app**. Otherwise tap **Download APK**, open the downloaded file, and follow Android’s install prompt. Android may request permission to install from that browser. You can turn that permission off afterward.
3. Open **Chatterbox**. This branch's account-enabled app installs alongside the older **Chatterbox Direct** demo. Select the app named **Chatterbox** for server login. The website can also be used on the laptop, but opening the app requires a phone.
4. Confirm the laptop’s address, including the port. The installed app link can fill it in for you. If you installed the APK directly, type it manually. On the phone, `localhost` points to the phone itself. Use the laptop’s printed IPv4 address instead.
5. Tap **Continue to sign in** and enter the same username and password. A successful login opens account chat once the server sends its live connection update. Use **Server** to change the address. Each server has its own accounts and session.

## 3. Choose a connection

| Situation | What to do | Available features |
| --- | --- | --- |
| Laptop and phone on the same private Wi-Fi | Start the laptop server and sign in from the app. An internet uplink is optional. | Account contacts, General, DMs, groups, rooms, history, search, files, reactions, replies, edits, pins, read receipts, exports, voice and video calls. |
| Laptop and phone on different networks | Follow the Tailscale steps below and sign in at the laptop’s private address. | The same server-backed account features. Audio/video quality depends on both networks. |
| Laptop unavailable, two phones nearby | After a successful account sign-in on each phone, open **Paired chat**. Follow the pairing steps below. | Temporary one-to-one text and native voice after pairing. This session has its own transcript. Account history, rooms, files and group calls require the server. |
| Server unavailable, no paired phone | The app shows a connection warning. Reconnect, tap **Check connection**, or open pairing. | Account actions are locked. You can configure pairing before a peer connects. Sending and calling unlock once connected. |

### Tailscale for different networks

1. Install Tailscale on the Windows laptop and on the Android phone. Open it on both and sign into the same personal Tailscale network (tailnet). Approve Android’s VPN connection prompt. Use private, trusted devices. [Official Tailscale quickstart](https://tailscale.com/docs/how-to/quickstart)
2. On Windows, open PowerShell and run `tailscale status`, then `tailscale ip -4`. Confirm you see the laptop’s Tailscale address (usually displayed as `100.x.y.z`) and that the phone appears in your device list.
3. Stop the ordinary Chatterbox process with Ctrl+C. From the same project folder, run `npm.cmd run start:private`. Keep this window open. Use the private address it prints, including the port. Allow the participating devices to reach the laptop on TCP 3000, or your configured port.
4. On Android, enable Tailscale. Try opening the printed private address in the phone browser while using mobile data or another Wi-Fi network. The registration page should load. Existing accounts work with the same server database.
5. In **Chatterbox → Server**, enter that address and sign in. For this account-based mode, the laptop stays running. The **Internet via Tailscale** switch inside **Paired chat** is for a separate phone-to-phone session. To return to LAN hosting, stop the private launcher and use `npm.cmd start`.

### Offline pairing and calls

1. Sign in on each phone at least once while its account server is reachable. Keep both sessions signed in. Open **Paired chat** on both phones and leave **Internet via Tailscale** off for Wi-Fi Direct.
2. Turn on Wi-Fi and Location. Tap **Discover phones** and grant Nearby Wi-Fi Devices (or Location on older Android releases). Select the other phone and accept Android's invitation.
3. On the phone displaying a six-digit code, tap **Open direct chat** first. On the other phone enter the code and tap **Open direct chat**. The connected state enables the composer and voice button.
4. Exchange a text each way, then tap **Voice call**. The recipient can accept or decline. Allow microphone access when requested. Use **Disconnect** to end the session. See the [Wi-Fi Direct guide](PHASE-7-DIRECT.md) for pairing recovery.

## Permissions, notices and troubleshooting

- **Account calls:** Open a DM or private group to see voice/video controls. General and public rooms have no call button. Allow microphone access for audio and camera access for video. Screen sharing during a video call opens Android’s separate capture-consent prompt. Stop sharing or end the call to release it.
- **Files:** Use the paperclip to select uploads. Tap **Save** to choose a download destination. In the conversation menu choose JSON or HTML to export a chat. Android’s document picker controls the destination.
- **Alerts:** Enable message alerts in the app, then allow Android notifications if prompted. These are live-session notifications. Force-stopping the app ends the connection.
- **Cannot connect:** Confirm the same address loads in the phone browser, check the port, network, VPN and laptop terminal, and tap **Check connection**. A server address from a different installation can have different accounts.
- **Login failed:** Use the username you registered on this server. Keep passwords out of the address field and app links. LAN HTTP uses the local network; use a trusted LAN or Tailscale for remote access.
- **One phone available:** You can verify registration, installation, login, self-visible General messages, attachments, theme, permissions and disconnect/reconnect. Defer live peer calls and Wi-Fi Direct pairing until a second phone is available.
