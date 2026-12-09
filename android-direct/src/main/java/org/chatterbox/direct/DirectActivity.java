package org.chatterbox.direct;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.wifi.p2p.*;
import android.os.*;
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
        button(panel, "Discover phones", v -> {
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
        resetLink();
        manager = (WifiP2pManager)getSystemService(WIFI_P2P_SERVICE);
        if (manager != null) channel = manager.initialize(this, getMainLooper(), () -> {
            channel = null;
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
        if (channel == null || !permitted()) return;
        manager.requestPeers(channel, list -> {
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
        if (channel == null || !permitted()) return;
        manager.requestConnectionInfo(channel, info -> {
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
                ownerCode = String.format(Locale.ROOT, "%06d", new SecureRandom().nextInt(1000000));
                status.setText("Tap Open direct chat first, then share code " + ownerCode + " with the other phone.");
            } else status.setText("Enter the code shown on the group owner's phone, then open direct chat.");
        });
    }

    private void openLink() {
        if (group == null || link != null) return;
        String pin = group.isGroupOwner ? ownerCode : code.getText().toString();
        if (!pin.matches("[0-9]{6}")) { status.setText("Enter the six-digit pairing code."); return; }
        int current = ++generation;
        open.setEnabled(false);
        status.setText(group.isGroupOwner ? "Waiting for the other phone. Pairing code " + pin : "Connecting…");
        link = new PeerLink(new PeerLink.Listener() {
            private void ui(Runnable task) {
                runOnUiThread(() -> { if (generation == current) task.run(); });
            }
            public void ready() { ui(() -> { send.setEnabled(true); status.setText("Direct chat connected"); }); }
            public void sent(String text) { ui(() -> append("You", text)); }
            public void received(String text) { ui(() -> append("Peer", text)); }
            public void ended(String reason) { ui(() -> {
                resetLink();
                status.setText(reason + ". Open chat on both phones to retry."
                        + (ownerCode == null ? "" : " Pairing code " + ownerCode));
            }); }
        });
        link.start(group.isGroupOwner, group.groupOwnerAddress, 39841, pin);
    }

    private void append(String sender, String text) {
        transcript.append(sender + ": " + text + "\n");
        if (transcript.length() > 32000) transcript.setText(transcript.getText().subSequence(16000, transcript.length()));
    }

    private void leave() {
        clearGroup();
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
        if (registered) unregisterReceiver(receiver);
        registered = false;
        super.onStop();
    }

    @Override protected void onDestroy() {
        resetLink();
        if (channel != null && isFinishing() && permitted()) manager.removeGroup(channel, null);
        if (Build.VERSION.SDK_INT >= 27 && channel != null) channel.close();
        super.onDestroy();
    }
}
