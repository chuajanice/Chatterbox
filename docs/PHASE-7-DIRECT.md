# Phase 7 — Android Wi-Fi Direct

Chatterbox Direct is a standalone Android test app for two nearby phones. Android negotiates a Wi-Fi Direct group. One phone listens on the group-owner address and the other opens a TCP connection to it. Both can send text once paired. The laptop, internet, Chatterbox login, SQLite database and uploads are outside this path. Direct chat is temporary. Closing it can clear the transcript.

## Two-phone acceptance test (pending)

1. Install the [same demo APK](../android-direct/demo/chatterbox-direct.apk) on two Wi-Fi Direct-capable phones running Android 6 or later. The APK can be sideloaded directly from the downloaded file. If prompted, allow this install source for the installation.
2. Turn on Wi-Fi and Location on both phones. Android requires Location mode for discovery. To demonstrate independence from the server, stop the laptop server and turn off mobile data. Keep Wi-Fi enabled.
3. Open **Chatterbox Direct** on both phones, tap **Discover phones**, and grant the requested permission. On Android 13 and later this is Nearby Wi-Fi Devices. On older releases the app asks for Location.
4. On one phone select the other and accept Android's connection invitation on the receiving phone. Wait for one phone to display a six-digit code. Android chooses which phone owns the group.
5. Tap **Open direct chat** on the phone displaying the code first. On the second phone enter that code and tap **Open direct chat**. Both should show **Direct chat connected**. If the code was mistyped, reopen chat on both phones, owner first.
6. Send distinct texts in both directions, including an emoji. Check each appears on the receiving phone. Tap **Disconnect**, discover again, and repeat. Record both models, Android versions, discovery, pairing, two-way delivery and reconnect results. If a step fails, record the exact status on each screen.

The test APK has a demo signature. A build made with Android Studio uses your own debug signing key and may require uninstalling the demo first. To build from source, open the **android-direct** folder in Android Studio or run its Gradle wrapper with **assembleDebug** using JDK 17 and Android SDK 35.

## Verification

The Android sources compiled with the API 35 SDK. Android Build Tools produced a signed APK and verified its signature. The JVM transport check exercised the same peer connection and text framing classes used by the APK, over loopback. It covered two-way Unicode and multiline text, wrong pairing code, disconnect, reconnect and oversized frame rejection. To repeat it from android-direct with a JDK:

```sh
mkdir -p build/check
javac -d build/check src/main/java/org/chatterbox/direct/Wire.java src/main/java/org/chatterbox/direct/PeerLink.java src/main/java/org/chatterbox/direct/TailAddress.java checks/DirectCheck.java
java -cp build/check org.chatterbox.direct.DirectCheck
```

Physical Wi-Fi discovery, OS invitation handling, installation and radio behavior still require the two-phone test above.

## File transfer and call signaling

The text protocol accepts bounded UTF-8 frames. A file-transfer extension would need a frame type, receiver acceptance, a size limit, streamed binary chunks and completion or cancellation. Android's system file picker could let each user choose a source or destination without broad storage permissions. Sending a file as one text frame would exceed the current limit.

The existing web call flow posts signals to the laptop. Two native peers could exchange typed session descriptions and ICE candidates on the direct socket after pairing. This needs separate message types, a negotiation state machine, testing of larger signaling payloads, and verification that media actually uses the Wi-Fi Direct interface. Voice and file transfer are investigation findings in this phase.

[Android Wi-Fi Direct guide](https://developer.android.com/develop/connectivity/wifi/wifip2p)
