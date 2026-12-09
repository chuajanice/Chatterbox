package org.chatterbox.direct;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.wifi.p2p.*;
import android.net.*;
import java.net.InetAddress;
import java.io.IOException;
import android.os.*;
import android.media.AudioManager;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.widget.*;
import java.security.SecureRandom;
import java.util.Locale;

public final class DirectActivity extends Activity {
    private WifiP2pManager manager;
    private WifiP2pManager.Channel channel;
    private WifiP2pInfo group;
    private PeerLink link;
    private int generation;
    private boolean registered;
    private String ownerCode;
    private LinearLayout panel, peers;
    private ChatStyle ui;
    private LinearLayout setup, bubbles, composer, callBar;
    private ScrollView feed;
    private TextView status, subtitle, empty;
    private ImageButton options;
    private int transcriptSize;
    private Button open;
    private ImageButton send;
    private EditText code, message;

    private ImageButton dial;
    private Button accept, hangup;
    private TextView voiceStatus;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private boolean foreground, connected;
    private int permissionGeneration;
    private String permissionCall;
    private volatile PhoneAudio audio;
    private volatile String mediaId = "";
    private int previousMode;
    private final VoiceCall voice = new VoiceCall(new VoiceCall.Events() {
        public void signal(String action, String id) {
            if (link != null) link.control(action, id);
        }
        public void changed(VoiceCall.State state, String label) {
            timer.removeCallbacksAndMessages(null);
            stopAudio();
            voiceStatus.setText(label);
            callBar.setVisibility(label.isEmpty() ? View.GONE : View.VISIBLE);
            dial.setEnabled(connected && state == VoiceCall.State.IDLE);
            accept.setVisibility(state == VoiceCall.State.INCOMING ? View.VISIBLE : View.GONE);
            hangup.setVisibility(state == VoiceCall.State.IDLE ? View.GONE : View.VISIBLE);
            hangup.setText(state == VoiceCall.State.INCOMING ? "Decline" : "End call");
            if (state == VoiceCall.State.ACTIVE) startAudio();
            else if (state != VoiceCall.State.IDLE) timer.postDelayed(() -> voice.end("Call timed out"), 30000);
        }
    });

    private void requestVoice() {
        if (!connected || !foreground) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            permissionGeneration = generation;
            permissionCall = voice.id;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 8);
        } else if (voice.state == VoiceCall.State.INCOMING) voice.accept();
        else voice.dial();
    }

    private void startAudio() {
        PeerLink peer = link;
        String id = voice.id;
        PhoneAudio session = new PhoneAudio();
        mediaId = id;
        audio = session;
        AudioManager manager = (AudioManager)getSystemService(AUDIO_SERVICE);
        previousMode = manager.getMode();
        manager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        session.start(new PhoneAudio.Events() {
            public void captured(byte[] pcm) { if (audio == session) peer.audio(id, pcm); }
            public void failed() {
                runOnUiThread(() -> { if (audio == session) voice.end("Microphone or audio output unavailable"); });
            }
        });
        timer.postDelayed(new Runnable() {
            public void run() {
                if (audio != session) return;
                if (SystemClock.elapsedRealtime() - session.lastAudio > 8000) {
                    voice.end("Audio connection lost");
                } else timer.postDelayed(this, 1000);
            }
        }, 1000);
    }

    private void stopAudio() {
        PhoneAudio session = audio;
        audio = null;
        mediaId = "";
        if (session == null) return;
        session.close();
        ((AudioManager)getSystemService(AUDIO_SERVICE)).setMode(previousMode);
        setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
    }

    private boolean internetMode;
    private LinearLayout internetPanel;
    private Button discoverButton, joinInternet, disconnect;
    private EditText hostAddress;
    private String hostDetails;

    private void toggleMode(boolean enabled) {
        if (!internetMode && channel != null && permitted() && group != null) manager.removeGroup(channel, null);
        internetMode = enabled;
        clearGroup();
        internetPanel.setVisibility(enabled ? View.VISIBLE : View.GONE);
        joinInternet.setVisibility(enabled ? View.VISIBLE : View.GONE);
        subtitle.setText(enabled ? "Internet via Tailscale" : "Wi-Fi Direct");
        discoverButton.setVisibility(enabled ? View.GONE : View.VISIBLE);
        open.setVisibility(View.GONE);
        code.setVisibility(enabled ? View.VISIBLE : View.GONE);
        status.setText(enabled ? "Connect Tailscale on both phones, then host or join." : "Discover nearby phones.");
        if (!enabled) { refreshGroup(); refreshPeers(); }
    }

    private void internetLink(boolean host) {
        if (link != null) { status.setText("Disconnect the current session first."); return; }
        ConnectivityManager cm = (ConnectivityManager)getSystemService(CONNECTIVITY_SERVICE);
        Network network = cm.getActiveNetwork();
        NetworkCapabilities caps = network == null ? null : cm.getNetworkCapabilities(network);
        LinkProperties props = network == null ? null : cm.getLinkProperties(network);
        if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || props == null) {
            status.setText("Connect the Tailscale VPN and allow Chatterbox Direct to use it."); return;
        }
        InetAddress local = null;
        for (LinkAddress entry : props.getLinkAddresses()) {
            if (TailAddress.matches(entry.getAddress())) local = entry.getAddress();
        }
        if (local == null) { status.setText("No Tailscale IPv4 address on the active VPN."); return; }
        try {
            InetAddress address = host ? local : TailAddress.parse(hostAddress.getText().toString());
            String pin = host ? newCode() : code.getText().toString();
            if (!pin.matches("[0-9]{6}")) { status.setText("Enter the host's six-digit pairing code."); return; }
            hostDetails = host ? local.getHostAddress() + " · pairing code " + pin : null;
            startLink(host, address, pin, network::bindSocket);
        } catch (IOException error) { status.setText(error.getMessage()); }
    }

    private String newCode() {
        return String.format(Locale.ROOT, "%06d", new SecureRandom().nextInt(1000000));
    }

    private String permission() {
        return Build.VERSION.SDK_INT >= 33 ? Manifest.permission.NEARBY_WIFI_DEVICES
                : Manifest.permission.ACCESS_FINE_LOCATION;
    }
    private boolean permitted() {
        return checkSelfPermission(permission()) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ui = new ChatStyle(this);
        LinearLayout root = ui.stack(false);
        root.setBackgroundColor(ui.bg);
        root.setFocusableInTouchMode(true);
        if (Build.VERSION.SDK_INT >= 35) {
            if ((getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                    != android.content.res.Configuration.UI_MODE_NIGHT_YES) {
                root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            }
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                        | android.view.WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        setContentView(root);
        LinearLayout header = ui.stack(true);
        header.setBackgroundColor(ui.panel);
        ui.pad(header, 16, 8);
        root.addView(header);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.chatterbox);
        header.addView(mark, ui.dp(40), ui.dp(40));
        LinearLayout brand = ui.stack(false);
        ui.pad(brand, 12, 0);
        ui.flex(header, brand);
        brand.addView(ui.text("Chatterbox", 20, ui.ink, true));
        subtitle = ui.text("Wi-Fi Direct", 13, ui.muted, false);
        brand.addView(subtitle);
        dial = ui.icon("Voice call", R.drawable.ic_call, false, v -> requestVoice());
        header.addView(dial);
        options = ui.icon("Connection settings", R.drawable.ic_settings, false, v -> {
            boolean show = setup.getVisibility() != View.VISIBLE;
            setup.setVisibility(show ? View.VISIBLE : View.GONE);
            if (show) feed.smoothScrollTo(0, 0);
        });
        header.addView(options);

        feed = new ScrollView(this);
        feed.setFillViewport(true);
        root.addView(feed, new LinearLayout.LayoutParams(-1, 0, 1));
        panel = ui.stack(false);
        ui.pad(panel, 16, 16);
        feed.addView(panel);
        feed.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, oright, ob) -> {
            int side = Math.max(ui.dp(16), (r - l - ui.dp(680)) / 2);
            if (panel.getPaddingLeft() != side) panel.setPadding(side, ui.dp(16), side, ui.dp(16));
        });
        setup = ui.stack(false);
        setup.setBackground(ui.shape(ui.panel, 20, true));
        ui.pad(setup, 16, 16);
        panel.addView(setup);
        setup.addView(ui.text("Connection", 22, ui.ink, true));
        status = ui.text("Turn on Wi-Fi and Location, then discover nearby phones.", 15, ui.muted, false);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        ui.add(setup, status, 6);
        Switch mode = new Switch(this);
        mode.setText("Internet via Tailscale");
        mode.setTextSize(15);
        mode.setTextColor(ui.ink);
        int[][] switchStates = {{android.R.attr.state_checked}, {}};
        mode.setThumbTintList(new android.content.res.ColorStateList(switchStates, new int[]{ui.accent, ui.muted}));
        mode.setTrackTintList(new android.content.res.ColorStateList(switchStates, new int[]{ui.border, ui.surface}));
        mode.setMinHeight(ui.dp(48));
        ui.add(setup, mode, 8);
        internetPanel = ui.stack(false);
        setup.addView(internetPanel);
        hostAddress = ui.field("Host phone’s Tailscale IPv4 address");
        internetPanel.addView(hostAddress);
        ui.add(internetPanel, ui.button("Host internet chat", 0, false, v -> internetLink(true)), 8);
        internetPanel.setVisibility(View.GONE);
        mode.setOnCheckedChangeListener((view, checked) -> toggleMode(checked));
        discoverButton = ui.button("Discover phones", R.drawable.ic_wifi, true, v -> {
            if (permitted()) discover();
            else requestPermissions(new String[]{permission()}, 7);
        });
        ui.add(setup, discoverButton, 6);
        peers = ui.stack(false);
        setup.addView(peers);
        code = ui.field("Six-digit pairing code");
        code.setInputType(InputType.TYPE_CLASS_NUMBER);
        code.setFilters(new InputFilter[]{new InputFilter.LengthFilter(6)});
        ui.add(setup, code, 10);
        joinInternet = ui.button("Join internet chat", 0, true, v -> internetLink(false));
        ui.add(setup, joinInternet, 8);
        joinInternet.setVisibility(View.GONE);
        open = ui.button("Open direct chat", R.drawable.ic_chat, false, v -> openLink());
        ui.add(setup, open, 8);
        disconnect = ui.button("Disconnect", 0, false, v -> leave());
        ui.add(setup, disconnect, 8);
        disconnect.setTextColor(ui.danger);
        disconnect.setVisibility(View.GONE);

        empty = ui.text("No messages yet", 16, ui.muted, false);
        empty.setGravity(android.view.Gravity.CENTER);
        ui.pad(empty, 8, 28);
        panel.addView(empty);
        bubbles = ui.stack(false);
        panel.addView(bubbles);

        callBar = ui.stack(false);
        callBar.setBackgroundColor(ui.panel);
        ui.pad(callBar, 12, 4);
        root.addView(callBar);
        voiceStatus = ui.text("", 15, ui.ink, true);
        voiceStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        callBar.addView(voiceStatus);
        LinearLayout actions = ui.stack(true);
        callBar.addView(actions);
        accept = ui.button("Accept", 0, true, v -> requestVoice());
        hangup = ui.button("End call", 0, false, v -> voice.end("Call ended"));
        ui.flex(actions, accept);
        ui.flex(actions, hangup);
        hangup.setTextColor(ui.danger);
        composer = ui.stack(true);
        composer.setBackgroundColor(ui.panel);
        ui.pad(composer, 12, 8);
        root.addView(composer);
        message = ui.field("Message");
        message.setSingleLine(false);
        message.setMaxLines(4);
        message.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        message.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4000)});
        ui.flex(composer, message);
        send = ui.icon("Send message", R.drawable.ic_send, true, v -> {
            String text = message.getText().toString().trim();
            if (link != null && !text.isEmpty()) {
                link.send(text);
                message.setText("");
            }
        });
        LinearLayout.LayoutParams sendParams = new LinearLayout.LayoutParams(ui.dp(48), ui.dp(48));
        sendParams.setMarginStart(ui.dp(8));
        composer.addView(send, sendParams);
        resetLink();
        manager = (WifiP2pManager)getSystemService(WIFI_P2P_SERVICE);
        if (manager != null) channel = manager.initialize(this, getMainLooper(), () -> {
            channel = null;
            if (internetMode) return;
            clearGroup();
            status.setText("Wi-Fi Direct stopped. Reopen the app to reconnect.");
        });
        if (channel == null) status.setText("Wi-Fi Direct is unavailable on this phone.");
    }

    @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        super.onRequestPermissionsResult(request, names, results);
        if (request == 8) {
            if (permissionGeneration != generation || !connected || !voice.id.equals(permissionCall)) return;
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) requestVoice();
            else {
                voice.end("Microphone permission denied");
                callBar.setVisibility(View.VISIBLE);
                voiceStatus.setText("Allow microphone access to make or accept a voice call.");
            }
            return;
        }
        if (request == 7 && permitted()) { refreshGroup(); discover(); }
        else status.setText("Discovery requires the nearby-device permission (Location on older phones).");
    }

    private WifiP2pManager.ActionListener action(String ok) {
        return new WifiP2pManager.ActionListener() {
            public void onSuccess() { status.setText(ok); }
            public void onFailure(int reason) { status.setText("Wi-Fi Direct request failed (" + reason
                    + "). Check Wi-Fi and Location, then retry."); }
        };
    }

    private void discover() {
        if (channel != null) {
            disconnect.setVisibility(View.VISIBLE);
            manager.discoverPeers(channel, action("Searching for phones…"));
        }
    }

    private void refreshPeers() {
        if (internetMode || channel == null || !permitted()) return;
        manager.requestPeers(channel, list -> {
            if (internetMode) return;
            peers.removeAllViews();
            if (group != null) return;
            for (WifiP2pDevice peer : list.getDeviceList()) {
                ui.add(peers, ui.button(peer.deviceName.isEmpty() ? "Nearby phone" : peer.deviceName, 0, false, v -> {
                    WifiP2pConfig config = new WifiP2pConfig();
                    config.deviceAddress = peer.deviceAddress;
                    manager.connect(channel, config, action("Accept the Wi-Fi Direct invitation on the other phone."));
                }), 6);
            }
        });
    }

    private void resetLink() {
        connected = false;
        setup.setVisibility(View.VISIBLE);
        composer.setVisibility(View.GONE);
        options.setVisibility(View.GONE);
        dial.setVisibility(View.GONE);
        empty.setVisibility(View.GONE);
        open.setVisibility(group == null || internetMode ? View.GONE : View.VISIBLE);
        code.setVisibility(internetMode || (group != null && !group.isGroupOwner) ? View.VISIBLE : View.GONE);
        subtitle.setText(internetMode ? "Internet via Tailscale" : "Wi-Fi Direct");
        subtitle.setTextColor(ui.muted);
        voice.reset("");
        generation++;
        if (link != null) link.close();
        link = null;
        send.setEnabled(false);
        open.setEnabled(group != null);
        disconnect.setVisibility(group != null ? View.VISIBLE : View.GONE);
    }

    private void clearGroup() {
        group = null;
        resetLink();
        ownerCode = null;
        code.setText("");
        bubbles.removeAllViews();
        empty.setVisibility(View.GONE);
        transcriptSize = 0;
        message.setText("");
        peers.removeAllViews();
    }

    private void refreshGroup() {
        if (internetMode || channel == null || !permitted()) return;
        manager.requestConnectionInfo(channel, info -> {
            if (internetMode) return;
            if (!info.groupFormed || info.groupOwnerAddress == null) {
                if (group != null) { clearGroup(); status.setText("Disconnected. Discover phones to pair again."); }
                return;
            }
            if (group != null && group.isGroupOwner == info.isGroupOwner &&
                    group.groupOwnerAddress.equals(info.groupOwnerAddress)) return;
            clearGroup();
            group = info;
            peers.removeAllViews();
            disconnect.setVisibility(View.VISIBLE);
            open.setEnabled(true);
            open.setVisibility(View.VISIBLE);
            code.setVisibility(info.isGroupOwner ? View.GONE : View.VISIBLE);
            if (info.isGroupOwner) {
                ownerCode = newCode();
                status.setText("Tap Open direct chat first, then share code " + ownerCode + " with the other phone.");
            } else status.setText("Enter the code shown on the group owner's phone, then open direct chat.");
        });
    }

    private void openLink() {
        if (group == null || link != null) return;
        String pin = group.isGroupOwner ? ownerCode : code.getText().toString();
        if (!pin.matches("[0-9]{6}")) { status.setText("Enter the six-digit pairing code."); return; }
        startLink(group.isGroupOwner, group.groupOwnerAddress, pin, null);
    }

    private void startLink(boolean host, InetAddress address, String pin, PeerLink.SocketRoute route) {
        int current = ++generation;
        disconnect.setVisibility(View.VISIBLE);
        open.setEnabled(false);
        status.setText(host ? "Waiting for the other phone · " + (route == null ? "Pairing code " + pin : hostDetails) : "Connecting…");
        link = new PeerLink(new PeerLink.Listener() {
            private void ui(Runnable task) {
                runOnUiThread(() -> { if (generation == current) task.run(); });
            }
            public void ready() { ui(() -> {
                connected = true;
                setup.setVisibility(View.GONE);
                composer.setVisibility(View.VISIBLE);
                options.setVisibility(View.VISIBLE);
                dial.setVisibility(View.VISIBLE);
                empty.setText("No messages yet");
                empty.setVisibility(bubbles.getChildCount() == 0 ? View.VISIBLE : View.GONE);
                subtitle.setText(internetMode ? "Connected · Tailscale" : "Connected · Wi-Fi Direct");
                subtitle.setTextColor(ui.online);
                dial.setEnabled(true);
                send.setEnabled(true);
                status.setText("Direct chat connected");
            }); }
            public void control(String action, String id) { ui(() -> {
                voice.receive(action, id);
                if (!foreground && voice.state == VoiceCall.State.INCOMING) voice.end("Call declined");
            }); }
            public void audio(String id, byte[] pcm) {
                PhoneAudio session = audio;
                if (session != null && id.equals(mediaId)) session.offer(pcm);
            }
            public void sent(String text) { ui(() -> append("You", text)); }
            public void received(String text) { ui(() -> append("Peer", text)); }
            public void ended(String reason) { ui(() -> {
                resetLink();
                status.setText(reason + ". Open chat on both phones to retry."
                        + (ownerCode == null ? "" : " Pairing code " + ownerCode));
            }); }
        });
        link.start(host, address, 39841, pin, route);
    }

    private void append(String sender, String text) {
        boolean mine = "You".equals(sender);
        boolean follow = mine || !feed.canScrollVertically(1);
        empty.setVisibility(View.GONE);
        LinearLayout row = ui.stack(false);
        row.setGravity(mine ? android.view.Gravity.END : android.view.Gravity.START);
        row.setPadding(mine ? ui.dp(38) : 0, 0, mine ? 0 : ui.dp(38), 0);
        TextView author = ui.text(sender, 12, ui.muted, true);
        row.addView(author, -2, -2);
        TextView bubble = ui.text(text, 16, mine ? android.graphics.Color.WHITE : ui.ink, false);
        bubble.setTextIsSelectable(true);
        bubble.setBackground(mine ? ui.gradient(16) : ui.shape(ui.surface, 16, false));
        ui.pad(bubble, 14, 10);
        row.addView(bubble, -2, -2);
        int size = sender.length() + text.length() + 3;
        row.setTag(size);
        transcriptSize += size;
        ui.add(bubbles, row, 10);
        if (transcriptSize > 32000) {
            while (transcriptSize > 16000 && bubbles.getChildCount() > 1) {
                transcriptSize -= (Integer)bubbles.getChildAt(0).getTag();
                bubbles.removeViewAt(0);
            }
        }
        if (follow) feed.post(() -> feed.smoothScrollTo(0, panel.getHeight()));
    }

    private void leave() {
        clearGroup();
        if (internetMode) { status.setText("Disconnected"); return; }
        if (channel == null || !permitted()) return;
        manager.cancelConnect(channel, null);
        manager.removeGroup(channel, action("Disconnected"));
    }

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        public void onReceive(Context context, Intent intent) {
            if (WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION.equals(intent.getAction())) refreshPeers();
            else refreshGroup();
        }
    };

    @Override protected void onStart() {
        super.onStart();
        foreground = true;
        IntentFilter filter = new IntentFilter(WifiP2pManager.WIFI_P2P_PEERS_CHANGED_ACTION);
        filter.addAction(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION);
        filter.addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED);
        else registerReceiver(receiver, filter);
        registered = true;
        refreshGroup();
        refreshPeers();
    }

    @Override protected void onStop() {
        foreground = false;
        voice.end("Call ended when leaving the app");
        if (registered) unregisterReceiver(receiver);
        registered = false;
        super.onStop();
    }

    @Override protected void onDestroy() {
        resetLink();
        if (channel != null && !internetMode && isFinishing() && permitted()) manager.removeGroup(channel, null);
        if (Build.VERSION.SDK_INT >= 27 && channel != null) channel.close();
        super.onDestroy();
    }
}
