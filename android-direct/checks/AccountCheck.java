package org.chatterbox.direct;

import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public final class AccountCheck {
    public static void main(String[] args) throws Exception {
        for (String valid : Arrays.asList("192.168.1.4:3000", "http://100.127.0.2:3100/", "10.0.0.1", "172.16.0.1"))
            AccountServer.parse(valid);
        for (String invalid : Arrays.asList("http://localhost", "http://127.0.0.1:3000", "http://100.128.0.1",
                "http://user@192.168.1.4", "http://192.168.1.4/other", "https://192.168.1.4"))
            try { AccountServer.parse(invalid); throw new AssertionError(invalid); } catch(IOException expected) { }

        HttpServer upstream = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        upstream.createContext("/api/messages", exchange -> {
            if (!"cb_session=demo".equals(exchange.getRequestHeaders().getFirst("Cookie")) ||
                    !"test-csrf".equals(exchange.getRequestHeaders().getFirst("X-CSRF-Token")))
                throw new IOException("Wrong upstream request headers");
            byte[] body=exchange.getRequestBody().readAllBytes();
            exchange.sendResponseHeaders(200,body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        upstream.start();
        URI endpoint=URI.create("http://127.0.0.1:"+upstream.getAddress().getPort());
        try(AccountLink link=new AccountLink(endpoint,InetAddress.getByName("127.0.0.1"),0)) {
            URL url=new URL(link.origin+"/api/messages");
            HttpURLConnection anon=(HttpURLConnection)url.openConnection();
            if(anon.getResponseCode()!=403) throw new AssertionError("Expected device cookie");
            anon.disconnect();
            HttpURLConnection post=(HttpURLConnection)url.openConnection();
            post.setRequestMethod("POST");
            post.setRequestProperty("Cookie","cb_phone="+link.key+"; cb_session=demo");
            post.setRequestProperty("X-CSRF-Token","test-csrf");
            byte[] text="Hello 📱".getBytes(StandardCharsets.UTF_8);
            post.setDoOutput(true);
            post.setFixedLengthStreamingMode(text.length);
            try(OutputStream out=post.getOutputStream()){out.write(text);}
            if(post.getResponseCode()!=200 || !Arrays.equals(text,post.getInputStream().readAllBytes()))
                throw new AssertionError("Message relay failed");
            post.disconnect();
        } finally {upstream.stop(0);}
        System.out.println("PASS mobile server addresses, local device authorization and authenticated post");
    }
}
