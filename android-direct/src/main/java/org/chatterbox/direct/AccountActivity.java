package org.chatterbox.direct;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.webkit.CookieManager;
import android.widget.*;
import java.io.*;
import java.net.*;
import java.security.SecureRandom;
import java.util.*;
import android.graphics.Bitmap;

public final class AccountActivity extends Activity {
    private static final Set<String> ASSETS = new HashSet<>(Arrays.asList("index.html","mobile-screen.js","styles.css","app.js","auth-client.js","group-call-media.js","offline.js","logo.svg","icon-192.png","icon-512.png","manifest.webmanifest","icon-maskable-512.png"));
    private AccountLink link;
    private WebView web;
    private ChatStyle ui;
    private EditText address;
    private TextView notice;
    private boolean signedIn;
    private Button paired;
    private PermissionRequest media;
    private ValueCallback<Uri[]> chooser;
    private boolean sharePending;
    private String savingUrl;
    private SharedPreferences prefs;
    private String endpoint;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ui = new ChatStyle(this);
        prefs = getSharedPreferences("account-setup", MODE_PRIVATE);
        String known = prefs.getString("server","");
        Uri handoff = getIntent().getData();
        String suggested = handoff != null && "chatterbox".equals(handoff.getScheme()) && "open".equals(handoff.getHost())
                ? handoff.getQueryParameter("server") : null;
        setup(suggested == null ? known : suggested);
        if (!known.isEmpty() && (suggested == null || known.equals(suggested))) connect(known);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri data=intent.getData();
        if(data==null || !"chatterbox".equals(data.getScheme()) || !"open".equals(data.getHost())) return;
        String suggested=data.getQueryParameter("server");
        if(suggested==null || suggested.equals(endpoint)) return;
        new AlertDialog.Builder(this).setMessage("Review a different account server? Your current view will close.")
            .setNegativeButton("Stay",null).setPositiveButton("Review",(d,w)->{closeAccount();setup(suggested);}).show();
    }

    private void content(View v) {
        if (Build.VERSION.SDK_INT >= 35) v.setOnApplyWindowInsetsListener((view,insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
            return insets;
        });
        setContentView(v);
    }

    private void setup(String initial) {
        ScrollView scroll = new ScrollView(this);
        LinearLayout panel = ui.stack(false);
        ui.pad(panel,20,24);
        panel.setBackgroundColor(ui.bg);
        scroll.addView(panel);
        ui.add(panel,ui.text("Chatterbox",26,ui.ink,true),0);
        ui.add(panel,ui.text("Connect to your account server",20,ui.ink,true),18);
        ui.add(panel,ui.text("1. Start Chatterbox on the laptop. Open its printed address to register.",15,ui.muted,false),10);
        ui.add(panel,ui.text("2. Join the same Wi-Fi. For different networks, connect both devices to the same Tailscale network and run npm run start:private on the laptop.",15,ui.muted,false),8);
        ui.add(panel,ui.text("3. Confirm the address of your own laptop before entering your password.",15,ui.muted,false),8);
        address = ui.field("http://192.168.1.20:3000");
        address.setText(initial);
        ui.add(panel,address,12);
        ui.add(panel,ui.button("Continue to sign in",0,true,v -> connect(address.getText().toString())),8);
        notice = ui.text("",15,ui.danger,false);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        ui.add(panel,notice,8);
        content(scroll);
    }

    private void connect(String input) {
        try {
            java.net.URI parsed = AccountServer.parse(input);
            endpoint = parsed.toString();
            String host = prefs.getString("origin:"+endpoint,null);
            if (host == null) {
                SecureRandom random = new SecureRandom();
                do {
                    host = "127."+(1+random.nextInt(254))+"."+random.nextInt(256)+"."+(1+random.nextInt(254));
                } while (prefs.getAll().containsValue(host));
                prefs.edit().putString("origin:"+endpoint,host).apply();
            }
            InetAddress local = InetAddress.getByName(host);
            link = new AccountLink(parsed,local,prefs.getInt("port:"+endpoint,0));
            prefs.edit().putString("server",endpoint).putInt("port:"+endpoint,link.listener.getLocalPort()).apply();
            signedIn = prefs.getBoolean("signed:"+endpoint,false);
            showAccount();
        } catch (Exception e) { if(link!=null) closeAccount(); notice.setText("Could not open account server. " + e.getMessage()); }
    }

    private boolean local(Uri uri) {
        return link != null && uri != null && "http".equals(uri.getScheme()) && link.origin.equals("http://"+uri.getEncodedAuthority());
    }
    private void say(String message) { Toast.makeText(this,message,Toast.LENGTH_LONG).show(); }

    private void showAccount() {
        LinearLayout root = ui.stack(false);
        LinearLayout bar = ui.stack(true);
        bar.setBackgroundColor(ui.panel);
        Button server = ui.button("Server",0,false,v -> new AlertDialog.Builder(this).setMessage("Return to server setup? This closes the current account view.")
                .setNegativeButton("Stay",null).setPositiveButton("Server setup",(d,w)->{closeAccount(); setup(endpoint);}).show());
        paired = ui.button("Paired chat",R.drawable.ic_wifi,false,v -> {
            if (!signedIn) { say("Sign in on this phone before starting a paired chat."); return; }
            startActivity(new Intent(this,DirectActivity.class));
        });
        paired.setEnabled(signedIn);
        ui.flex(bar,server); ui.flex(bar,paired);
        root.addView(bar);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web,false);
        web.addJavascriptInterface(new MobileUi(),"ChatterboxMobile");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (!local(u)) return blocked();
                String path = u.getPath();
                if (path == null) return blocked();
                if (path.equals("/api") || path.startsWith("/api/") || path.equals("/events"))
                    return request.isForMainFrame() ? blocked() : null;
                String file = path.equals("/") ? "index.html" : path.substring(1);
                if (!ASSETS.contains(file)) return blocked();
                try {
                    String mime = file.endsWith(".js") ? "application/javascript" : file.endsWith(".css") ? "text/css" :
                        file.endsWith(".svg") ? "image/svg+xml" : file.endsWith(".png") ? "image/png" :
                        file.endsWith(".html") ? "text/html" : "application/json";
                    Map<String,String> headers = new HashMap<>();
                    headers.put("Cache-Control","no-store");
                    headers.put("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'");
                    return new WebResourceResponse(mime,"UTF-8",200,"OK",headers,getAssets().open(file));
                } catch(IOException e) { return blocked(); }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return navigate(Uri.parse(url)); }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest r) { return navigate(r.getUrl()); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest r) {
                if(!local(r.getOrigin()) || !signedIn || media!=null) { r.deny(); return; }
                media=r;
                ArrayList<String> permissions=new ArrayList<>();
                for(String type:r.getResources()) {
                    String p=androidPermission(type);
                    if(p!=null && checkSelfPermission(p)!=PackageManager.PERMISSION_GRANTED) permissions.add(p);
                }
                if(permissions.isEmpty()) finishMedia();
                else requestPermissions(permissions.toArray(new String[0]),40);
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) { if(media==r) media=null; }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if(chooser!=null) chooser.onReceiveValue(null);
                chooser=result;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                startActivityForResult(pick,41); return true;
            }
        });
        web.setDownloadListener((url,agent,disposition,mime,len)->save(Uri.parse(url),URLUtil.guessFileName(url,disposition,mime)));
        root.addView(web,new LinearLayout.LayoutParams(-1,0,1));
        content(root);
        final WebView target=web;
        final String url=link.origin;
        cookies.setCookie(url,"cb_phone="+link.key+"; Path=/; HttpOnly; SameSite=Strict",ok->{
            if(web==target) target.loadUrl(url+"/");
        });
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
    }

    private boolean navigate(Uri uri) {
        if(local(uri) && "/".equals(uri.getPath())) return false;
        if(local(uri)) save(uri,"Chatterbox-download");
        else if("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) {
            try {startActivity(new Intent(Intent.ACTION_VIEW,uri));} catch(ActivityNotFoundException e){say("No browser available.");}
        }
        return true;
    }
    private String androidPermission(String resource) {
        if(PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        if(PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        return null;
    }
    private void finishMedia() {
        if(media==null) return;
        ArrayList<String> allowed=new ArrayList<>();
        for(String type:media.getResources()) {
            String p=androidPermission(type);
            if(p!=null && checkSelfPermission(p)==PackageManager.PERMISSION_GRANTED) allowed.add(type);
        }
        if(allowed.size()!=media.getResources().length || !signedIn) { media.deny(); say("Microphone or camera access was denied."); }
        else media.grant(allowed.toArray(new String[0]));
        media=null;
    }
    @Override public void onRequestPermissionsResult(int request,String[] names,int[] results) {
        super.onRequestPermissionsResult(request,names,results);
        if(request==40) finishMedia();
        if(request==44) alertsResult();
    }

    public final class MobileUi {
        @JavascriptInterface public void enableAlerts() { runOnUiThread(()->{
            if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},44);
            else alertsResult();
        }); }
        @JavascriptInterface public void notifyMessage(String title,String body) { runOnUiThread(()->{
            if(!signedIn || web==null) return;
            NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
            if(Build.VERSION.SDK_INT>=24 && !nm.areNotificationsEnabled())return;
            Notification.Builder builder;
            if(Build.VERSION.SDK_INT>=26){
                nm.createNotificationChannel(new NotificationChannel("chat","Messages",NotificationManager.IMPORTANCE_DEFAULT));
                builder=new Notification.Builder(AccountActivity.this,"chat");
            } else builder=new Notification.Builder(AccountActivity.this);
            PendingIntent tap=PendingIntent.getActivity(AccountActivity.this,0,new Intent(AccountActivity.this,AccountActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            nm.notify(title.hashCode(), builder.setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle(title).setContentText(body.substring(0,Math.min(160,body.length())))
                .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(tap).setAutoCancel(true).build());
        }); }
        @JavascriptInterface public void startShare() { runOnUiThread(()->{
            if(!signedIn || sharePending || web==null) return;
            sharePending=true;
            android.media.projection.MediaProjectionManager m=(android.media.projection.MediaProjectionManager)getSystemService(MEDIA_PROJECTION_SERVICE);
            startActivityForResult(m.createScreenCaptureIntent(),43);
        }); }
        @JavascriptInterface public void stopShare() { runOnUiThread(()->endProjection()); }
        @JavascriptInterface public String serverAddress() { return endpoint; }
        @JavascriptInterface public void session(boolean active) { runOnUiThread(()->{
            if(web!=null) { signedIn=active; paired.setEnabled(active); prefs.edit().putBoolean("signed:"+endpoint,active).apply(); }
        }); }
        @JavascriptInterface public void download(String url,String name) { runOnUiThread(()->save(Uri.parse(url),name)); }
    }

    private void alertsResult() {
        NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        boolean enabled=Build.VERSION.SDK_INT<24 || nm.areNotificationsEnabled();
        if(web!=null)web.evaluateJavascript("window.mobileAlertsResult("+enabled+")",null);
    }
    private void endProjection() {
        sharePending=false;
        ScreenService.sink=null;
        stopService(new Intent(this,ScreenService.class));
    }
    private void save(Uri uri,String name) {
        if(!signedIn || !local(uri) || uri.getPath()==null ||
            !(uri.getPath().startsWith("/api/files/") || uri.getPath().equals("/api/export"))) return;
        if(savingUrl!=null) {say("Finish the current download first.");return;}
        savingUrl=uri.toString();
        startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE,name),42);
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request==43) {
            if(!sharePending || !signedIn || web==null) return;
            sharePending=false;
            if(result!=RESULT_OK || data==null) {
                web.evaluateJavascript("window.mobileShareStopped()",null);
                return;
            }
            final WebView target=web;
            ScreenService.sink=new ScreenService.Sink() {
                private final java.util.concurrent.atomic.AtomicBoolean pending=new java.util.concurrent.atomic.AtomicBoolean();
                public void frame(String jpeg) {
                    if(!pending.compareAndSet(false,true))return;
                    runOnUiThread(()->{
                        if(web==target && ScreenService.sink==this)target.evaluateJavascript("window.mobileShareFrame('"+jpeg+"')",r->pending.set(false));
                        else pending.set(false);
                    });
                }
                public void stopped(){runOnUiThread(()->{if(web==target)target.evaluateJavascript("window.mobileShareStopped()",null);});}
            };
            Intent service=new Intent(this,ScreenService.class).putExtra("consent",data);
            if(Build.VERSION.SDK_INT>=26)startForegroundService(service);else startService(service);
            return;
        }
        if(request==41 && chooser!=null) {
            ArrayList<Uri> files=new ArrayList<>();
            if(result==RESULT_OK && data!=null) {
                if(data.getClipData()!=null) for(int i=0;i<data.getClipData().getItemCount();i++) files.add(data.getClipData().getItemAt(i).getUri());
                else if(data.getData()!=null) files.add(data.getData());
            }
            chooser.onReceiveValue(files.isEmpty()?null:files.toArray(new Uri[0]));chooser=null;
        }
        if(request==42 && savingUrl!=null) {
            String url=savingUrl;savingUrl=null;
            if(result!=RESULT_OK || data==null || data.getData()==null) return;
            Uri dest=data.getData();
            String cookie=CookieManager.getInstance().getCookie(url);
            new Thread(()->{
                try {
                    HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection(Proxy.NO_PROXY);
                    try {
                        c.setConnectTimeout(8000);c.setReadTimeout(60000);c.setInstanceFollowRedirects(false);
                        c.setRequestProperty("Cookie",cookie);
                        if(c.getResponseCode()!=200) throw new IOException("File unavailable or access denied");
                        try(InputStream in=c.getInputStream();OutputStream out=getContentResolver().openOutputStream(dest,"w")) {
                            if(out==null) throw new IOException("Cannot write the selected file");
                            byte[] buffer=new byte[16384];
                            for(int n;(n=in.read(buffer))!=-1;) out.write(buffer,0,n);
                        }
                    } finally {c.disconnect();}
                    runOnUiThread(()->say("File saved."));
                } catch(Exception e){runOnUiThread(()->say("Download failed. "+e.getMessage()));}
            },"account-download").start();
        }
    }

    private void closeAccount() {
        endProjection();
        if(media!=null) {media.deny();media=null;}
        if(chooser!=null) {chooser.onReceiveValue(null);chooser=null;}
        if(web!=null) {
            web.removeJavascriptInterface("ChatterboxMobile");web.stopLoading();
            ((android.view.ViewGroup)web.getParent()).removeView(web);web.destroy();web=null;
        }
        if(link!=null) {link.close();link=null;}
        signedIn=false;
    }
    @Override protected void onDestroy() {closeAccount();super.onDestroy();}
}
