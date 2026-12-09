package org.chatterbox.direct;

import java.io.*;
import java.net.*;
import java.util.concurrent.*;

public final class DirectCheck {
    private static class Events implements PeerLink.Listener {
        final BlockingQueue<String> log = new LinkedBlockingQueue<>();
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
                        client.start(false, loopback, port, wrongCode ? "000000" : "123456");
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
        System.out.println("PASS direct two-way text, Unicode, code rejection, disconnect, reconnect and frame limit");
    }
}
