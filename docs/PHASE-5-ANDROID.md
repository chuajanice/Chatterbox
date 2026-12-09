# Phase 5 — Android application preparation

## Decision

Use the existing mobile website for the student LAN chat demo. A phone on the same Wi-Fi can open the host computer's HTTP address. The server must be running. No APK, app store account, or paid service is needed for registration, sign-in, and messaging.

## What was checked

- The project owner confirmed registration, sign-in, and sending messages. The device and browser were unspecified.
- The automated migration, authentication, chat, and group-call suites passed. Call tests exercise signaling and simulated media. Physical microphones and cameras still need a device test.
- An isolated HTTP server served the manifest, its start URL, and all three PNG icons at their declared dimensions. The manifest requests standalone display.
- The browser layout test could not start because the Chromium executable was missing. Touch layout, keyboard behavior, and home-screen launch on a physical Android phone remain unverified.

## Calls and home-screen access

General and public rooms hide call controls. Open Online devices and select another user, or open a private group, to see voice and video controls in the conversation header. The browser requires a secure context to capture audio and video. An ordinary HTTP LAN address on a phone does not qualify. Showing the controls alone cannot enable a call.

On Android, check the browser menu for Add to Home screen. It may offer a shortcut that reopens the LAN URL. The current HTTP LAN origin cannot register the service worker or meet Chrome's secure-origin criteria for automatic PWA install promotion. The manifest alone does not establish installability or offline chat.

## When an APK would be justified

Revisit native packaging if working Android calls over the HTTP-only LAN are a project requirement. Capacitor could reuse the chat UI, but wrapping the LAN page alone does not establish microphone or camera support. A prototype would need to validate Android permissions and media capture, LAN connectivity, and authenticated API and event-stream access from the packaged app. Test a two-phone call in both directions before adopting it.

## Remaining device checks

On Android, open the LAN URL, focus the message field in portrait mode, send a DM with the keyboard open, and reopen the conversation from any home-screen shortcut the browser offers. Record the Android and browser versions, whether the composer stays visible, and whether the shortcut restores the session.
