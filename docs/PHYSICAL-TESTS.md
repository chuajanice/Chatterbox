# Physical tests to complete after Phase 10

Updated through Phase 8. No hardware results are required now. Registration, sign-in and sending messages were previously confirmed by the project owner. The device and browser for those checks were unspecified. All boxes below are pending. Append Phase 9 and 10 device checks as those phases are implemented.

For each run, record the date, build or commit, phone models, Android and browser versions, network setup, result and the first unexpected screen or error. Use test accounts and a disposable attachment.

## One Android phone and the laptop

- [ ] **Phase 4 · LAN without internet.** Turn off mobile data and disconnect the internet uplink while keeping Wi-Fi. Open the laptop's HTTP LAN address. Verify presence, contacts, direct texts in both directions and private attachment download. Restart the laptop server and verify message history and file contents.
- [ ] **Phase 4 · browser call controls.** Open General, then a direct chat. Record where the voice/video buttons appear and what the phone reports about microphone/camera availability over LAN HTTP. Record browser restrictions separately from native-call results.
- [ ] **Phase 5 · Android usability.** Send a message in portrait with the keyboard open. Verify that the composer and send button remain reachable. If the browser offers a home-screen shortcut, launch it and check the server address and sign-in session. Record when the shortcut is unavailable.
- [ ] **Phase 6 · offline queue.** With an authenticated tab open, disconnect Wi-Fi, queue two different texts, then reconnect. Confirm both arrive once, in order, and the queued labels disappear. Repeat with the laptop server stopped and restarted. Check previously loaded conversations while offline.
- [ ] **Phases 7–8 · install and permissions.** Install Chatterbox Direct v0.2. Launch it, try discovery with permission denied, then enable the permission and retry. The app should remain usable. Microphone access should be requested only when placing or accepting a call.

## Two Wi-Fi Direct-capable Android phones

Use the same APK version on both. Turn off mobile data, stop the laptop server and keep Wi-Fi enabled. Follow the [pairing guide](PHASE-7-DIRECT.md).

- [ ] **Phase 7 · discover and pair.** Both phones can discover one another. Select a peer, accept Android's invitation, enter the pairing code and confirm both show a connected chat. Reject an invitation or mistype the code, then pair successfully.
- [ ] **Phase 7 · direct texts and recovery.** Send distinct messages and an emoji in each direction. Disconnect, pair again and repeat. Confirm the new session works without restarting the laptop.
- [ ] **Phase 8 · consent and invitations.** Call A → B. Confirm B shows Accept and Decline. Decline, cancel before pickup and let a separate invitation expire after about 30 seconds. Both phones should return to chat, with the microphone inactive.
- [ ] **Phase 8 · microphone permission.** Deny microphone permission on an incoming call, confirm both exit the attempt, then grant permission and retry. Direct text should still work throughout.
- [ ] **Phase 8 · real audio.** Accept a call, speak distinct phrases from both ends and verify each listener hears the other. Check volume, delay, dropouts and echo for at least one minute. Hang up, reverse caller and recipient, and repeat. Separate the phones or use headphones to avoid acoustic feedback.
- [ ] **Phase 8 · interruption and cleanup.** During a call, disable Wi-Fi on one phone. Both should exit the call after disconnect or media timeout. Reconnect and redial. Repeat by leaving the app during a call. Verify the microphone indicator clears where supported, the audio route returns to normal and text still works after reconnection.

## Later phases

Phase 9 and Phase 10 are pending. Extend this checklist with their actual device and deployment requirements before the final handoff.
