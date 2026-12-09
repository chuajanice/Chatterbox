package org.chatterbox.direct;

import java.io.*;
import java.net.*;
import java.util.concurrent.*;

public final class DirectCheck {
    private static class Events implements PeerLink.Listener {
        final BlockingQueue<String> log = new LinkedBlockingQueue<>();
        public void control(String action, String id) { log.add(action + " " + id); }
        public void audio(String id, byte[] pcm) { log.add(id + " " + java.util.Arrays.toString(pcm)); }
        public void ready() { log.add("open"); }
        public void received(String text) { log.add("rx " + text); }
        public void sent(String text) { log.add("tx " + text); }
        public void ended(String reason) { log.add("closed"); }
        void expect(String value) throws Exception {
            String actual = log.poll(5, TimeUnit.SECONDS);
            if (!value.equals(actual)) throw new AssertionError("Expected " + value + ", got " + actual);
        }
    }

    public static void main(String[] args) throws Exception {
        for (String valid : new String[]{"100.64.0.1", "100.127.255.255"})
            if (!TailAddress.parse(valid).getHostAddress().equals(valid)) throw new AssertionError(valid);
        for (String invalid : new String[]{"0.0.0.0", "127.0.0.1", "100.63.255.255", "100.128.0.1", "host", "100.64.0.256"}) {
            try { TailAddress.parse(invalid); throw new AssertionError(invalid); }
            catch (UnknownHostException expected) { }
        }
        InetAddress loopback = InetAddress.getLoopbackAddress();
        int port;
        try (ServerSocket probe = new ServerSocket(0, 1, loopback)) { port = probe.getLocalPort(); }
        for (boolean wrongCode : new boolean[]{false, true, false}) {
            Events host = new Events();
            try (PeerLink owner = new PeerLink(host)) {
                owner.start(true, loopback, port, "123456");
                // The owner starts listening on a worker. Retry connection refusal during startup.
                for (int attempt = 0; ; attempt++) {
                    Events guest = new Events();
                    try (PeerLink client = new PeerLink(guest)) {
                        client.start(false, loopback, port, wrongCode ? "000000" : "123456",
                                socket -> socket.bind(new InetSocketAddress(loopback, 0)));
                        String first = guest.log.poll(5, TimeUnit.SECONDS);
                        if ("closed".equals(first) && host.log.isEmpty() && attempt < 5) {
                            Thread.sleep(50);
                            if (host.log.isEmpty()) continue;
                        }
                        if (wrongCode) {
                            if (!"closed".equals(first)) throw new AssertionError("Pairing code rejection failed");
                            host.expect("closed");
                        } else {
                            if (!"open".equals(first)) throw new AssertionError("Client failed to open");
                            host.expect("open");
                            String id = java.util.UUID.randomUUID().toString();
                            client.control("invite", id);
                            host.expect("invite " + id);
                            owner.control("accept", id);
                            guest.expect("accept " + id);
                            client.audio(id, new byte[]{0, -1, 4, 8});
                            host.expect(id + " [0, -1, 4, 8]");
                            owner.audio(id, new byte[]{9, -2});
                            guest.expect(id + " [9, -2]");
                            owner.control("end", id);
                            guest.expect("end " + id);
                            client.send("Kumusta 👋\nSecond line");
                            host.expect("rx Kumusta 👋\nSecond line");
                            guest.expect("tx Kumusta 👋\nSecond line");
                            owner.send("Received");
                            guest.expect("rx Received");
                            host.expect("tx Received");
                        }
                    }
                    if (!wrongCode) host.expect("closed");
                    break;
                }
            }
        }
        byte[] bad = {0x7f, -1, -1, -1};
        try {
            Wire.read(new DataInputStream(new ByteArrayInputStream(bad)));
            throw new AssertionError("Oversized frame accepted");
        } catch (IOException expected) { }
        System.out.println("PASS direct two-way text, Unicode, code rejection, disconnect, reconnect frame limit, call signaling and bidirectional PCM");
    }
}
