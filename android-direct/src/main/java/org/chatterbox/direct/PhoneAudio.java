package org.chatterbox.direct;

import android.media.*;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

final class PhoneAudio implements AutoCloseable {
    interface Events { void captured(byte[] pcm); void failed(); }
    private static final int RATE = 16000;
    private final ArrayBlockingQueue<byte[]> playback = new ArrayBlockingQueue<>(6);
    private volatile boolean closed;
    volatile long lastAudio = android.os.SystemClock.elapsedRealtime();

    void offer(byte[] pcm) {
        lastAudio = android.os.SystemClock.elapsedRealtime();
        if (!playback.offer(pcm)) { playback.poll(); playback.offer(pcm); }
    }
    void start(Events events) {
        new Thread(() -> {
            AudioRecord mic = null;
            try {
                int size = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (size <= 0) throw new IllegalStateException();
                mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(2560, size));
                if (closed) return;
                mic.startRecording();
                if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException();
                byte[] frame = new byte[640];
                int used = 0;
                while (!closed) {
                    int n = mic.read(frame, used, frame.length - used, AudioRecord.READ_NON_BLOCKING);
                    if (n < 0) throw new IllegalStateException();
                    used += n;
                    if (used == frame.length && !closed) {
                        events.captured(Arrays.copyOf(frame, used));
                        used = 0;
                    }
                    if (n == 0) Thread.sleep(5);
                }
            } catch (Exception e) { if (!closed) events.failed(); }
            finally { if (mic != null) mic.release(); }
        }, "direct-microphone").start();
        new Thread(() -> {
            AudioTrack speaker = null;
            try {
                int size = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (size <= 0) throw new IllegalStateException();
                speaker = new AudioTrack(AudioManager.STREAM_VOICE_CALL, RATE, AudioFormat.CHANNEL_OUT_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(2560, size), AudioTrack.MODE_STREAM);
                speaker.play();
                while (!closed) {
                    byte[] pcm = playback.poll(100, TimeUnit.MILLISECONDS);
                    if (pcm == null) continue;
                    int offset = 0;
                    while (!closed && offset < pcm.length) {
                        int n = speaker.write(pcm, offset, pcm.length - offset, AudioTrack.WRITE_NON_BLOCKING);
                        if (n < 0) throw new IllegalStateException();
                        offset += n;
                        if (n == 0) Thread.sleep(5);
                    }
                }
            } catch (Exception e) { if (!closed) events.failed(); }
            finally { if (speaker != null) speaker.release(); }
        }, "direct-earpiece").start();
    }
    @Override public void close() { closed = true; playback.clear(); }
}
