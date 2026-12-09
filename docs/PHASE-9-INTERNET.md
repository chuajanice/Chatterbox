# Private internet communication

For a personal student demo, Tailscale provides an encrypted network between enrolled devices on separate internet connections. Its Personal plan is free for eligible personal use. The laptop can host persistent web chat, and two Android phones can host their own temporary native text and voice session. Internet mode is opt-in.

## One phone and a laptop — web chat

1. Connect the laptop and phone to the same private Tailscale network. Use the Personal plan for your personal project. Keep access restricted to the participating devices. Keep the laptop awake during the demo.
2. Stop the existing Chatterbox process before switching modes so there is a single writer to your data. From the same project folder and with the same database settings, run `npm run start:private` (Windows PowerShell also accepts `npm.cmd run start:private`).
3. Open the printed HTTP address on both devices. Sign in to the existing accounts. The server listens on the laptop’s Tailscale IPv4 address. An unavailable CLI or VPN address stops startup. If a firewall rule is necessary, scope inbound TCP 3000 to that local address and the intended peer’s Tailscale address. Keep public port forwarding off.
4. Put the phone on a different internet connection to test chat, files and live updates. The private address is a separate browser origin, so its session and offline queue are separate from the LAN URL. Finish delivering pending LAN texts on their original URL.
5. Stop the private process with Ctrl+C. To use the regular LAN setup again, run `npm start`.

## Two Android phones — voice and temporary text

Install the current [v0.3 APK](../android-direct/demo/chatterbox-direct.apk) and connect Tailscale on both phones. Permit inbound connections on the host, keep the app included in the Android VPN, and allow peer access to TCP 39841 in your tailnet policy.

1. Switch on **Internet via Tailscale** in Chatterbox Direct on both phones.
2. One phone taps **Host internet chat** and gives its displayed address and fresh six-digit code to the intended peer.
3. The other enters the host address and code and taps **Join internet chat**. Send a text, then choose **Voice call**. The recipient can accept or decline.
4. Use **Disconnect** before hosting or joining a new session. Switch internet mode off for Wi-Fi Direct discovery. This native session is independent of laptop web accounts and history.

## Signaling, relay and cost

The web app retains its authenticated same-origin API and event stream. The native app sends call invitations and audio on its paired socket inside the VPN. Tailscale attempts a direct encrypted path and provides relay fallback when network conditions prevent it. This design needs no public signaling host, user-managed STUN/TURN server or cloud subscription. Private web startup disables the built-in LAN STUN responder. Browser microphone restrictions at an HTTP address still apply. Use the native app for the internet voice test. Both endpoints need internet service; cellular data charges depend on the user's plan.

For diagnostics use `tailscale status` or `tailscale ping <peer-IP>` on the laptop. Record real-device results in the [physical-test checklist](PHYSICAL-TESTS.md).

[Personal plan eligibility and pricing](https://tailscale.com/pricing) · [Direct and relayed paths](https://tailscale.com/docs/reference/device-connectivity) · [Tailscale addresses](https://tailscale.com/docs/concepts/tailscale-ip-addresses)
