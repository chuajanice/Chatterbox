package org.chatterbox.direct;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.hardware.display.*;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import android.util.*;
import java.io.ByteArrayOutputStream;

// Android owns the consent prompt. The service exists only for the accepted sharing session.
public final class ScreenService extends Service {
    interface Sink { void frame(String jpeg); void stopped(); }
    static volatile Sink sink;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private HandlerThread worker;
    private long lastFrame;
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        if (intent == null || sink == null || projection != null) { stopSelf(); return START_NOT_STICKY; }
        NotificationManager nm=(NotificationManager)getSystemService(NOTIFICATION_SERVICE);
        Notification.Builder note;
        if(Build.VERSION.SDK_INT>=26) {
            nm.createNotificationChannel(new NotificationChannel("share","Screen sharing",NotificationManager.IMPORTANCE_LOW));
            note=new Notification.Builder(this,"share");
        } else note=new Notification.Builder(this);
        startForeground(23,note.setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("Chatterbox is sharing your screen").setOngoing(true).build());
        try {
            MediaProjectionManager manager=(MediaProjectionManager)getSystemService(MEDIA_PROJECTION_SERVICE);
            projection=manager.getMediaProjection(Activity.RESULT_OK,intent.getParcelableExtra("consent"));
            projection.registerCallback(new MediaProjection.Callback(){@Override public void onStop(){stopSelf();}},new Handler(Looper.getMainLooper()));
            DisplayMetrics metrics=getResources().getDisplayMetrics();
            int w=Math.max(2,Math.min(720,metrics.widthPixels)), h=Math.max(2,w*metrics.heightPixels/Math.max(1,metrics.widthPixels));
            reader=ImageReader.newInstance(w,h,PixelFormat.RGBA_8888,2);
            worker=new HandlerThread("call-screen");worker.start();
            reader.setOnImageAvailableListener(r->{
                try(Image image=r.acquireLatestImage()){
                    if(image==null || sink==null || SystemClock.elapsedRealtime()-lastFrame<150) return;
                    lastFrame=SystemClock.elapsedRealtime();
                    Image.Plane plane=image.getPlanes()[0];
                    java.nio.ByteBuffer pixels=plane.getBuffer();
                    // Some devices omit the final row's padding. Copy exactly the visible pixels.
                    java.nio.ByteBuffer compact=java.nio.ByteBuffer.allocateDirect(w*h*4);
                    for(int y=0;y<h;y++){
                        java.nio.ByteBuffer row=pixels.duplicate();
                        row.position(y*plane.getRowStride());
                        row.limit(row.position()+w*4);
                        compact.put(row);
                    }
                    compact.flip();
                    Bitmap crop=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
                    crop.copyPixelsFromBuffer(compact);
                    ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                    crop.compress(Bitmap.CompressFormat.JPEG,62,bytes);
                    crop.recycle();
                    Sink receiver=sink;
                    if(receiver!=null) receiver.frame(Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP));
                } catch(RuntimeException error){stopSelf();}
            },new Handler(worker.getLooper()));
            display=projection.createVirtualDisplay("Chatterbox call",w,h,metrics.densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,reader.getSurface(),null,null);
        } catch(RuntimeException e){stopSelf();}
        return START_NOT_STICKY;
    }
    @Override public void onDestroy(){
        if(display!=null)display.release();
        if(reader!=null)reader.close();
        if(worker!=null)worker.quitSafely();
        if(projection!=null)projection.stop();
        Sink receiver=sink;sink=null;
        if(receiver!=null)receiver.stopped();
        super.onDestroy();
    }
}
