package org.chatterbox.direct;

import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.nio.charset.StandardCharsets;

// A device-local origin lets WebView use its media APIs while the server continues to use HTTP.
// Only account API and event-stream traffic is forwarded. The APK supplies all executable UI.
final class AccountLink implements Closeable {
    final URI server;
    final String origin;
    final String key = UUID.randomUUID().toString();
    final ServerSocket listener;
    private final ExecutorService pool = new ThreadPoolExecutor(0, 24, 30, TimeUnit.SECONDS, new SynchronousQueue<>());
    private final Set<Socket> clients = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final Set<HttpURLConnection> upstreams = Collections.newSetFromMap(new ConcurrentHashMap<>());
    AccountLink(URI server, InetAddress local, int port) throws IOException {
        this.server = server;
        listener = new ServerSocket();
        try { listener.bind(new InetSocketAddress(local, port)); }
        catch (IOException e) { listener.close(); throw e; }
        origin = "http://" + local.getHostAddress() + ":" + listener.getLocalPort();
        new Thread(() -> {
            while (!listener.isClosed()) {
                try {
                    Socket client = listener.accept();
                    clients.add(client);
                    try { pool.execute(() -> relay(client)); }
                    catch (RejectedExecutionException e) { clients.remove(client); client.close(); }
                } catch (IOException e) { if (listener.isClosed()) break; }
            }
        }, "account-listener").start();
    }
    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int c; (c = in.read()) != -1 && bytes.size() < 8192;) {
            if (c == 10) return bytes.toString("ISO-8859-1").trim();
            bytes.write(c);
        }
        throw new IOException("Invalid request header");
    }
    private static void write(OutputStream out, String s) throws IOException { out.write(s.getBytes(StandardCharsets.ISO_8859_1)); }
    private void relay(Socket client) {
        HttpURLConnection remote = null;
        boolean started = false;
        try {
            client.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(client.getInputStream());
            OutputStream out = client.getOutputStream();
            String[] req = line(in).split(" ");
            if (req.length != 3) return;
            Map<String,String> h = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
            for (int i=0; ; i++) {
                String field = line(in);
                if (field.isEmpty()) break;
                int colon = field.indexOf(':');
                if (i >= 64 || colon <= 0) return;
                h.put(field.substring(0, colon), field.substring(colon+1).trim());
            }
            List<String> cookies = Arrays.asList((h.containsKey("Cookie") ? h.get("Cookie") : "").split(";\\s*"));
            URI route = URI.create(req[1]);
            String p = route.getRawPath();
            if (!("GET".equals(req[0]) || "POST".equals(req[0]) || "HEAD".equals(req[0])) ||
                !origin.equals("http://" + h.get("Host")) || !origin.equals((h.containsKey("Origin") ? h.get("Origin") : origin)) ||
                !cookies.contains("cb_phone=" + key) || route.isAbsolute() || route.getRawAuthority()!=null ||
                p == null || !(p.startsWith("/api/") || "/events".equals(p)) || !route.normalize().equals(route)) {
                write(out,"HTTP/1.0 403 Forbidden\r\nContent-Length: 0\r\n\r\n"); return;
            }
            if ("/events".equals(p) && "GET".equals(req[0])) {
                eventStream(client, out, cookies);
                return;
            }
            remote = (HttpURLConnection)server.resolve(route).toURL().openConnection(Proxy.NO_PROXY);
            upstreams.add(remote);
            remote.setInstanceFollowRedirects(false);
            remote.setConnectTimeout(7000);
            remote.setReadTimeout("/events".equals(p) ? 90000 : 60000);
            remote.setRequestMethod(req[0]);
            for (String field : new String[]{"Content-Type","X-CSRF-Token","Accept"})
                if (h.containsKey(field)) remote.setRequestProperty(field,h.get(field));
            remote.setRequestProperty("Accept-Encoding","identity");
            remote.setRequestProperty("Origin",server.toString());
            for (String cookie : cookies) if (cookie.matches("cb_session=[A-Za-z0-9_-]+")) remote.setRequestProperty("Cookie",cookie);
            byte[] buffer = new byte[16384];
            if ("POST".equals(req[0])) {
                int length = Integer.parseInt((h.containsKey("Content-Length") ? h.get("Content-Length") : "0"));
                if (length < 0 || h.containsKey("Transfer-Encoding")) throw new IOException("Invalid body length");
                remote.setDoOutput(true);
                remote.setFixedLengthStreamingMode(length);
                try (OutputStream body = remote.getOutputStream()) {
                    while (length > 0) {
                        int n = in.read(buffer,0,Math.min(length,buffer.length));
                        if (n < 0) throw new EOFException();
                        body.write(buffer,0,n); length-=n;
                    }
                }
            }
            int status = remote.getResponseCode();
            started = true;
            write(out,"HTTP/1.0 " + status + " Response\r\nConnection: close\r\n");
            for (String field : new String[]{"Content-Type","Content-Disposition","Cache-Control","Set-Cookie","Retry-After","X-Content-Type-Options","Content-Security-Policy"}) {
                String value = remote.getHeaderField(field);
                if (value != null && !value.contains("\r") && !value.contains("\n")) write(out,field + ": " + value + "\r\n");
            }
            write(out,"\r\n"); out.flush();
            if (!"HEAD".equals(req[0])) try (InputStream body = status >=400 ? remote.getErrorStream() : remote.getInputStream()) {
                if (body != null) for (int n; (n=body.read(buffer))!=-1;) { out.write(buffer,0,n); out.flush(); }
            }
        } catch (Exception e) {
            if (!started) try { write(client.getOutputStream(),"HTTP/1.0 503 Offline\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":\"Server unreachable. Check Wi-Fi or Tailscale and the laptop server.\"}"); } catch (IOException ignored) {}
        } finally {
            if (remote!=null) { upstreams.remove(remote); remote.disconnect(); }
            clients.remove(client);
            try { client.close(); } catch(IOException ignored) {}
        }
    }
    private void eventStream(Socket client, OutputStream out, List<String> cookies) throws IOException {
        try (Socket events = new Socket()) {
            clients.add(events);
            try {
                events.connect(new InetSocketAddress(server.getHost(), server.getPort() < 0 ? 80 : server.getPort()), 7000);
                events.setSoTimeout(90000);
                OutputStream request = events.getOutputStream();
                write(request, "GET /events HTTP/1.0\r\nHost: " + server.getAuthority()
                        + "\r\nOrigin: " + server + "\r\nAccept: text/event-stream\r\n");
                for (String cookie : cookies) if (cookie.matches("cb_session=[A-Za-z0-9_-]+"))
                    write(request, "Cookie: " + cookie + "\r\n");
                write(request, "Connection: close\r\n\r\n");
                request.flush();
                // A reader can otherwise stay subscribed until the next server heartbeat after Back/logout.
                client.setSoTimeout(0);
                Thread watcher = new Thread(() -> {
                    try { client.getInputStream().read(); } catch (IOException ignored) { }
                    try { events.close(); } catch (IOException ignored) { }
                }, "account-events-close");
                watcher.setDaemon(true);
                watcher.start();
                InputStream response = events.getInputStream();
                byte[] bytes = new byte[8192];
                for (int n; (n=response.read(bytes))!=-1;) { out.write(bytes,0,n); out.flush(); }
            } finally { clients.remove(events); }
        }
    }

    public void close() {
        try { listener.close(); } catch(IOException ignored) {}
        pool.shutdownNow();
        for (Socket client:clients) try { client.close(); } catch(IOException ignored) {}
        new Thread(() -> { for (HttpURLConnection remote:upstreams) remote.disconnect(); }, "account-cancel-requests").start();
    }
}
