# Physical tests for the improvement branch

## Current account-enabled Android release

Use [the v0.5 setup guide](MOBILE-SETUP.md). Record the phone models, Android and WebView versions, server address type, result and first error. The registration website is the browser entry point on this branch.

| Equipment | Physical acceptance check |
| --- | --- |
| One phone + laptop | Register on the phone browser. Check duplicate and invalid entries; confirm registration leaves the browser signed out. Test the APK download on a fresh phone and the installed-app handoff after installation. |
| One phone + laptop | Confirm the laptop address, sign in, send in General, upload and save a file, export chat, log out and sign in again. Switch accounts and check private history isolation. |
| One phone + laptop | Stop the server, verify account actions lock, restart and verify they unlock. Try paired mode while disconnected; send and voice controls should become available only after a peer connects. |
| One phone + laptop | Put the phone on cellular and the laptop on Wi-Fi. Use Tailscale for private registration and Android account chat. Disconnect the VPN and test recovery. |
| Two Android phones | Test DMs, real-time typing/read receipts, attachments, notifications, direct voice/video, camera or microphone denial, screen-sharing consent and stop, hangup and reconnect. |
| Multiple signed-in Android accounts | Verify private group membership, invitations, joining and leaving group calls, group screen sharing and call history. |
| Two nearby Android phones, server stopped | After both have signed in previously, discover, pair, exchange text both ways, make/decline/end a voice call and recover after Wi-Fi drops. |
| Laptop | Rehearse the separate SQLite backup and upload restore from the [recovery guide](PHASE-10-DEMO.md#sqlite-backup-and-recovery-on-windows). Verify account login and files from a reachable rehearsal server when testing with a phone. |

## Historical jan-branch checklist

The following rows describe v0.4 and earlier demos on jan. For improvement use the table above.

Final checklist through Phase 10. Run these when the devices are available. Registration, sign-in and sending messages were previously confirmed by the project owner. The device and browser for those checks were unspecified. All boxes below are pending.

For each run, record the date, build or commit, phone models, Android and browser versions, network setup, result and the first unexpected screen or error. Use test accounts and a disposable attachment.

## One Android phone and the laptop

- [ ] **Phase 4 · LAN without internet.** Turn off mobile data and disconnect the internet uplink while keeping Wi-Fi. Open the laptop's HTTP LAN address. Verify presence, contacts, direct texts in both directions and private attachment download. Restart the laptop server and verify message history and file contents.
- [ ] **Phase 4 · browser call controls.** Open General, then a direct chat. Record where the voice/video buttons appear and what the phone reports about microphone/camera availability over LAN HTTP. Record browser restrictions separately from native-call results.
- [ ] **Phase 5 · Android usability.** Send a message in portrait with the keyboard open. Verify that the composer and send button remain reachable. If the browser offers a home-screen shortcut, launch it and check the server address and sign-in session. Record when the shortcut is unavailable.
- [ ] **Phase 6 · offline queue.** With an authenticated tab open, disconnect Wi-Fi, queue two different texts, then reconnect. Confirm both arrive once, in order, and the queued labels disappear. Repeat with the laptop server stopped and restarted. Check previously loaded conversations while offline.
- [ ] **Phases 7–8 · install and permissions.** Install Chatterbox Direct v0.4. Launch it, try discovery with permission denied, then enable the permission and retry. The app should remain usable. Microphone access should be requested only when placing or accepting a call.

## Two Wi-Fi Direct-capable Android phones

Use the same APK version on both. Turn off mobile data, stop the laptop server and keep Wi-Fi enabled. Follow the [pairing guide](PHASE-7-DIRECT.md).

- [ ] **Phase 7 · discover and pair.** Both phones can discover one another. Select a peer, accept Android's invitation, enter the pairing code and confirm both show a connected chat. Reject an invitation or mistype the code, then pair successfully.
- [ ] **Phase 7 · direct texts and recovery.** Send distinct messages and an emoji in each direction. Disconnect, pair again and repeat. Confirm the new session works without restarting the laptop.
- [ ] **Phase 8 · consent and invitations.** Call A → B. Confirm B shows Accept and Decline. Decline, cancel before pickup and let a separate invitation expire after about 30 seconds. Both phones should return to chat, with the microphone inactive.
- [ ] **Phase 8 · microphone permission.** Deny microphone permission on an incoming call, confirm both exit the attempt, then grant permission and retry. Direct text should still work throughout.
- [ ] **Phase 8 · real audio.** Accept a call, speak distinct phrases from both ends and verify each listener hears the other. Check volume, delay, dropouts and echo for at least one minute. Hang up, reverse caller and recipient, and repeat. Separate the phones or use headphones to avoid acoustic feedback.
- [ ] **Phase 8 · interruption and cleanup.** During a call, disable Wi-Fi on one phone. Both should exit the call after disconnect or media timeout. Reconnect and redial. Repeat by leaving the app during a call. Verify the microphone indicator clears where supported, the audio route returns to normal and text still works after reconnection.

## Different networks (deferred Phase 9 tests)

- [ ] **One phone and laptop · private web chat.** Connect the laptop over Wi-Fi and the phone over cellular (or a different internet uplink), with Tailscale on both. Run the [private launcher](PHASE-9-INTERNET.md), sign in from both devices, exchange texts, upload and download a test file, and verify live updates. Record whether the route is direct or relayed.
- [ ] **Access boundaries.** Disconnect the phone from the VPN and confirm the laptop’s private app address becomes unreachable from its separate network. Restore the VPN and confirm access returns. Stop the private server and confirm the regular LAN startup works again.
- [ ] **Two Android phones · internet voice.** Connect each phone to a different uplink. In Internet via Tailscale mode host and join, check incorrect code handling, exchange text, then accept a voice call. Confirm audio in both directions, end, and reverse roles. Record delay and dropouts.
- [ ] **Native reconnect.** Drop the VPN during a call, observe the timeout or disconnect on both phones, reconnect the VPN and start a fresh session. Turn off internet mode and repeat Wi-Fi Direct pairing locally.

## Phase 10 · final acceptance with one phone and the laptop

- [ ] **Private access.** Download a private test attachment as its recipient. Open the same URL signed out, then as an unrelated test account. Both must be denied. Log out and confirm the previous private chat is absent when switching accounts on the same phone.
- [ ] **Backup and recovery on your Windows installation.** Follow the [isolated restore drill](PHASE-10-DEMO.md#sqlite-backup-and-recovery-on-windows). Use a fresh folder and the matching upload copy. Verify login, a known DM, attachment contents and outsider denial. Return to the original settings afterward.
- [ ] **Release installation.** Verify the v0.4 APK hash against the [demo guide](PHASE-10-DEMO.md), install on the phone and confirm it opens. Record Android version and permission behavior. Check the light and dark theme, keyboard clearance, large text, message alignment and call controls in portrait and landscape.
- [ ] **Final presentation.** Rehearse the one-phone demonstration and record pass, fail or deferred for each scenario. With a second Android phone available, complete the direct and cross-network voice sections above. If demonstrating group browser calls, separately record participant count, supported browser origins, join/leave behavior and audible media.

| Date / build | Devices and networks | Check | Pass / fail / deferred | Observation or error |
| --- | --- | --- | --- | --- |
| | | | | |
