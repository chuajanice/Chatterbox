package org.chatterbox.direct;

import java.net.InetAddress;
import java.net.UnknownHostException;

final class TailAddress {
    static boolean matches(InetAddress address) {
        byte[] bytes = address.getAddress();
        return bytes.length == 4 && bytes[0] == 100 && (bytes[1] & 0xc0) == 0x40;
    }

    static InetAddress parse(String text) throws UnknownHostException {
        String[] parts = text.trim().split("\\.", -1);
        if (parts.length != 4) throw invalid();
        byte[] bytes = new byte[4];
        for (int i = 0; i < parts.length; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) throw invalid();
            int value = Integer.parseInt(parts[i]);
            if (value > 255) throw invalid();
            bytes[i] = (byte)value;
        }
        InetAddress address = InetAddress.getByAddress(bytes);
        if (!matches(address)) throw invalid();
        return address;
    }

    private static UnknownHostException invalid() {
        return new UnknownHostException("Enter the host phone's Tailscale IPv4 address.");
    }
}
