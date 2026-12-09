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
    private TextView status, transcript;
    private Button open, send;
    private EditText code, message;

    private Button dial, accept, hangup;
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
    private Button discoverButton;
    private EditText hostAddress;
    private String hostDetails;

    private void toggleMode(boolean enabled) {
        if (!internetMode && channel != null && permitted() && group != null) manager.removeGroup(channel, null);
        internetMode = enabled;
        clearGroup();
        internetPanel.setVisibility(enabled ? View.VISIBLE : View.GONE);
        discoverButton.setVisibility(enabled ? View.GONE : View.VISIBLE);
        open.setVisibility(enabled ? View.GONE : View.VISIBLE);
        code.setVisibility(View.VISIBLE);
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
        ScrollView scroll = new ScrollView(this);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(16 * getResources().getDisplayMetrics().density);
        panel.setPadding(pad, pad, pad, pad);
        if (Build.VERSION.SDK_INT >= 35) {
            scroll.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                        | android.view.WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        scroll.addView(panel);
        setContentView(scroll);
        status = label("Turn on Wi-Fi and Location, then discover nearby phones.");
        Switch mode = new Switch(this);
        mode.setText("Internet via Tailscale");
        panel.addView(mode);
        internetPanel = new LinearLayout(this);
        internetPanel.setOrientation(LinearLayout.VERTICAL);
        panel.addView(internetPanel);
        hostAddress = new EditText(this);
        hostAddress.setSingleLine(true);
        hostAddress.setHint("Host phone’s Tailscale IPv4 address");
        internetPanel.addView(hostAddress);
        button(internetPanel, "Host internet chat", v -> internetLink(true));
        button(internetPanel, "Join internet chat", v -> internetLink(false));
        internetPanel.setVisibility(View.GONE);
        mode.setOnCheckedChangeListener((view, checked) -> toggleMode(checked));
        discoverButton = button(panel, "Discover phones", v -> {
            if (permitted()) discover();
            else requestPermissions(new String[]{permission()}, 7);
        });
        peers = new LinearLayout(this);
        peers.setOrientation(LinearLayout.VERTICAL);
        panel.addView(peers);
        code = new EditText(this);
        code.setHint("Six-digit code from the other phone");
        code.setInputType(InputType.TYPE_CLASS_NUMBER);
        code.setFilters(new InputFilter[]{new InputFilter.LengthFilter(6)});
        panel.addView(code);
        open = button(panel, "Open direct chat", v -> openLink());
        button(panel, "Disconnect", v -> leave());
        transcript = label("");
        transcript.setTextIsSelectable(true);
        message = new EditText(this);
        message.setHint("Message");
        message.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4000)});
        panel.addView(message);
        send = button(panel, "Send", v -> {
            String text = message.getText().toString().trim();
            if (link != null && !text.isEmpty()) {
                link.send(text);
                message.setText("");
            }
        });
        voiceStatus = label("");
        dial = button(panel, "Voice call", v -> requestVoice());
        accept = button(panel, "Accept", v -> requestVoice());
        hangup = button(panel, "End call", v -> voice.end("Call ended"));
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

    private TextView label(String text) {
        TextView label = new TextView(this);
        label.setText(text);
        panel.addView(label);
        return label;
    }
    private Button button(LinearLayout parent, String title, View.OnClickListener listener) {
        Button button = new Button(this);
        button.setText(title);
        button.setOnClickListener(listener);
        parent.addView(button);
        return button;
    }

    @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        super.onRequestPermissionsResult(request, names, results);
        if (request == 8) {
            if (permissionGeneration != generation || !connected || !voice.id.equals(permissionCall)) return;
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) requestVoice();
            else {
                voice.end("Microphone permission denied");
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
        if (channel != null) manager.discoverPeers(channel, action("Searching for phones…"));
    }

    private void refreshPeers() {
        if (internetMode || channel == null || !permitted()) return;
        manager.requestPeers(channel, list -> {
            if (internetMode) return;
            peers.removeAllViews();
            if (group != null) return;
            for (WifiP2pDevice peer : list.getDeviceList()) {
                button(peers, peer.deviceName.isEmpty() ? "Nearby phone" : peer.deviceName, v -> {
                    WifiP2pConfig config = new WifiP2pConfig();
                    config.deviceAddress = peer.deviceAddress;
                    manager.connect(channel, config, action("Accept the Wi-Fi Direct invitation on the other phone."));
                });
            }
        });
    }

    private void resetLink() {
        connected = false;
        voice.reset("");
        generation++;
        if (link != null) link.close();
        link = null;
        send.setEnabled(false);
        open.setEnabled(group != null);
    }

    private void clearGroup() {
        group = null;
        resetLink();
        ownerCode = null;
        code.setText("");
        transcript.setText("");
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
            open.setEnabled(true);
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
        open.setEnabled(false);
        status.setText(host ? "Waiting for the other phone · " + (route == null ? "Pairing code " + pin : hostDetails) : "Connecting…");
        link = new PeerLink(new PeerLink.Listener() {
            private void ui(Runnable task) {
                runOnUiThread(() -> { if (generation == current) task.run(); });
            }
            public void ready() { ui(() -> { connected = true; dial.setEnabled(true); send.setEnabled(true); status.setText("Direct chat connected"); }); }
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
        transcript.append(sender + ": " + text + "\n");
        if (transcript.length() > 32000) transcript.setText(transcript.getText().subSequence(16000, transcript.length()));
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
