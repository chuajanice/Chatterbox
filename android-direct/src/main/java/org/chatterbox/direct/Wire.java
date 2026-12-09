package org.chatterbox.direct;

import java.io.*;
import java.nio.charset.StandardCharsets;

final class Wire {
    static final int MAX = 16384;

    static void write(DataOutputStream out, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length == 0 || bytes.length > MAX) throw new IOException("Invalid text length");
        out.writeInt(bytes.length);
        out.write(bytes);
        out.flush();
    }

    static String read(DataInputStream in) throws IOException {
        int length = in.readInt();
        if (length < 1 || length > MAX) throw new IOException("Invalid frame length");
        byte[] bytes = new byte[length];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }
}
