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
    }

    private final Listener listener;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private Socket socket;
    private ServerSocket server;
    private DataOutputStream output;
    private boolean closed;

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

    void start(boolean owner, InetAddress address, int port, String code) {
        new Thread(() -> {
            try {
                Socket peer;
                if (owner) peer = track(listen(address, port).accept());
                else {
                    peer = track(new Socket());
                    peer.connect(new InetSocketAddress(address, port), 8000);
                }
                peer.setSoTimeout(15000);
                DataInputStream in = new DataInputStream(peer.getInputStream());
                DataOutputStream out = new DataOutputStream(peer.getOutputStream());
                String hello = "ChatterboxDirect/1 " + code;
                if (owner) {
                    if (!hello.equals(Wire.read(in))) throw new IOException("Incorrect pairing code");
                    Wire.write(out, "OK");
                } else {
                    Wire.write(out, hello);
                    if (!"OK".equals(Wire.read(in))) throw new IOException("Pairing declined");
                }
                peer.setSoTimeout(0);
                synchronized (this) { if (closed) return; output = out; }
                listener.ready();
                while (true) listener.received(Wire.read(in));
            } catch (IOException e) {
                finish(e.getMessage());
            }
        }, "direct-reader").start();
    }

    synchronized void send(String text) {
        if (closed || output == null) return;
        writer.execute(() -> {
            try {
                Wire.write(output, text);
                listener.sent(text);
            } catch (IOException e) { finish(e.getMessage()); }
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
