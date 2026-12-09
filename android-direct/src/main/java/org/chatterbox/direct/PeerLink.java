package org.chatterbox.direct;

import java.io.*;
import java.net.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class PeerLink implements Closeable {
    interface Listener {
        void ready();
        void received(String text);
        void sent(String text);
        void ended(String reason);
        default void control(String action, String id) {}
        default void audio(String id, byte[] pcm) {}
    }

    private final Listener listener;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private Socket socket;
    private ServerSocket server;
    private DataOutputStream output;
    private boolean closed, audioQueued;

    PeerLink(Listener listener) { this.listener = listener; }

    private synchronized ServerSocket listen(InetAddress address, int port) throws IOException {
        if (closed) throw new IOException("Closed");
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(address, port), 1);
        return server;
    }

    private synchronized Socket track(Socket next) throws IOException {
        if (closed) {
            next.close();
            throw new IOException("Closed");
        }
        socket = next;
        return next;
    }

    interface SocketRoute { void bind(Socket socket) throws IOException; }

    void start(boolean owner, InetAddress address, int port, String code) {
        start(owner, address, port, code, null);
    }

    void start(boolean owner, InetAddress address, int port, String code, SocketRoute vpn) {
        new Thread(() -> {
            try {
                Socket peer;
                if (owner) {
                    peer = track(listen(address, port).accept());
                    if (vpn != null && !TailAddress.matches(peer.getInetAddress())) throw new IOException("Expected a private VPN peer");
                }
                else {
                    peer = track(new Socket());
                    if (vpn != null) vpn.bind(peer);
                    peer.connect(new InetSocketAddress(address, port), 8000);
                }
                peer.setSoTimeout(15000);
                DataInputStream in = new DataInputStream(peer.getInputStream());
                DataOutputStream out = new DataOutputStream(peer.getOutputStream());
                String hello = "ChatterboxDirect/2 " + code;
                if (owner) {
                    if (!hello.equals(Wire.read(in))) throw new IOException("Incorrect pairing code");
                    Wire.write(out, "OK");
                } else {
                    Wire.write(out, hello);
                    if (!"OK".equals(Wire.read(in))) throw new IOException("Pairing declined");
                }
                peer.setTcpNoDelay(true);
                peer.setSoTimeout(0);
                synchronized (this) { if (closed) return; output = out; }
                listener.ready();
                while (true) {
                    int kind = in.readUnsignedByte();
                    if (kind == 1) listener.received(Wire.read(in));
                    else if (kind == 2) listener.control(Wire.read(in), Wire.read(in));
                    else if (kind == 3) {
                        String id = Wire.read(in);
                        int count = in.readUnsignedShort();
                        if (count < 2 || count > 640 || count % 2 != 0) throw new IOException("Invalid audio frame");
                        byte[] pcm = new byte[count];
                        in.readFully(pcm);
                        listener.audio(id, pcm);
                    } else throw new IOException("Unknown frame type");
                }
            } catch (IOException e) {
                finish(e.getMessage());
            }
        }, "direct-reader").start();
    }

    synchronized void send(String text) {
        if (closed || output == null) return;
        writer.execute(() -> {
            try {
                output.writeByte(1);
                Wire.write(output, text);
                listener.sent(text);
            } catch (IOException e) { finish(e.getMessage()); }
        });
    }

    synchronized void control(String action, String id) {
        if (closed || output == null) return;
        writer.execute(() -> {
            try {
                output.writeByte(2);
                Wire.write(output, action);
                Wire.write(output, id);
            } catch (IOException e) { finish(e.getMessage()); }
        });
    }

    synchronized void audio(String id, byte[] pcm) {
        if (closed || output == null || audioQueued) return;
        audioQueued = true;
        writer.execute(() -> {
            try {
                output.writeByte(3);
                Wire.write(output, id);
                output.writeShort(pcm.length);
                output.write(pcm);
                output.flush();
            } catch (IOException e) { finish(e.getMessage()); }
            finally { synchronized (PeerLink.this) { audioQueued = false; } }
        });
    }

    private synchronized void finish(String reason) {
        if (closed) return;
        close();
        listener.ended(reason == null ? "Peer disconnected" : reason);
    }

    @Override public synchronized void close() {
        closed = true;
        try { if (server != null) server.close(); } catch (IOException ignored) {}
        try { if (socket != null) socket.close(); } catch (IOException ignored) {}
        writer.shutdownNow();
    }
}
