package org.chatterbox.direct;

import java.net.*;
import java.io.IOException;

// Accept only a literal LAN or tailnet IPv4 address supplied and confirmed by the user.
final class AccountServer {
    static URI parse(String input) throws IOException {
        try {
            String text = input.trim();
            URI u = new URI(text.contains("://") ? text : "http://" + text);
            String host = u.getHost();
            if (!"http".equals(u.getScheme()) || host == null || u.getUserInfo() != null ||
                u.getRawQuery() != null || u.getFragment() != null ||
                !(u.getPath().isEmpty() || u.getPath().equals("/"))) throw new IllegalArgumentException();
            String[] parts = host.split("\\.");
            if (parts.length != 4) throw new IllegalArgumentException();
            int[] oct = new int[4];
            for (int i=0; i<4; i++) {
                if (!parts[i].matches("0|[1-9][0-9]{0,2}")) throw new IllegalArgumentException();
                oct[i] = Integer.parseInt(parts[i]);
                if (oct[i] > 255) throw new IllegalArgumentException();
            }
            boolean privateIp = oct[0] == 10 || oct[0] == 192 && oct[1] == 168 ||
                oct[0] == 172 && oct[1] >= 16 && oct[1] <= 31 ||
                oct[0] == 100 && oct[1] >= 64 && oct[1] <= 127;
            if (!privateIp || u.getPort() == 0 || u.getPort() > 65535) throw new IllegalArgumentException();
            return new URI("http", null, host, u.getPort(), null, null, null);
        } catch (Exception e) { throw new IOException("Enter the laptop’s complete LAN or Tailscale address, including its port."); }
    }
}
