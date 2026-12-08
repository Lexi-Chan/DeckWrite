package io.deckwrite.remote;

import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Low-overhead PCM stream player for /api/remote/preview.pcm (22050 Hz, mono, 16-bit LE).
 * Uses AudioManager.STREAM_MUSIC AudioTrack constructor for full compatibility from Android 4.4 (API 19) to API 35+.
 */
public class RemoteAudioPlayer {

    private static final int SAMPLE_RATE = 22050;

    private volatile boolean running = false;
    private Thread worker;
    private volatile HttpURLConnection currentConn;
    private String streamUrl;

    public synchronized void start(String url) {
        if (running && url != null && url.equals(streamUrl)) {
            return;
        }
        stop();
        if (url == null || url.isEmpty()) return;
        streamUrl = url;
        running = true;
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                runLoop();
            }
        }, "DeckWriteAudioPCM");
        worker.start();
    }

    public synchronized void stop() {
        running = false;
        if (currentConn != null) {
            try {
                currentConn.disconnect();
            } catch (Throwable ignored) {}
            currentConn = null;
        }
        if (worker != null) {
            worker.interrupt();
            worker = null;
        }
    }

    private void runLoop() {
        int minBuf = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        if (minBuf <= 0) {
            minBuf = 4096;
        }
        int trackBuf = Math.max(minBuf * 2, 8192);

        while (running) {
            HttpURLConnection conn = null;
            AudioTrack track = null;
            try {
                URL u = new URL(streamUrl);
                conn = (HttpURLConnection) u.openConnection();
                conn.setConnectTimeout(4000);
                conn.setReadTimeout(10000);
                conn.setUseCaches(false);
                conn.connect();
                currentConn = conn;

                if (conn.getResponseCode() != 200) {
                    throw new Exception("HTTP " + conn.getResponseCode());
                }

                @SuppressWarnings("deprecation")
                AudioTrack at = new AudioTrack(
                    AudioManager.STREAM_MUSIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    trackBuf,
                    AudioTrack.MODE_STREAM
                );
                track = at;
                if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                    throw new Exception("AudioTrack init failed");
                }
                track.play();

                InputStream in = conn.getInputStream();
                byte[] buf = new byte[4096];
                byte carry = 0;
                boolean hasCarry = false;

                while (running) {
                    int n = in.read(buf);
                    if (n < 0) break;
                    if (n == 0) continue;

                    byte[] chunk;
                    int writeLen;
                    if (hasCarry) {
                        chunk = new byte[n + 1];
                        chunk[0] = carry;
                        System.arraycopy(buf, 0, chunk, 1, n);
                        hasCarry = false;
                        writeLen = chunk.length;
                    } else {
                        chunk = buf;
                        writeLen = n;
                    }

                    if ((writeLen & 1) == 1) {
                        carry = chunk[writeLen - 1];
                        hasCarry = true;
                        writeLen -= 1;
                    }
                    if (writeLen > 0 && running) {
                        track.write(chunk, 0, writeLen);
                    }
                }
            } catch (Throwable ignored) {
                if (!running) break;
                try {
                    Thread.sleep(900);
                } catch (InterruptedException ie) {
                    break;
                }
            } finally {
                if (track != null) {
                    try { track.pause(); } catch (Throwable ignored) {}
                    try { track.flush(); } catch (Throwable ignored) {}
                    try { track.stop(); } catch (Throwable ignored) {}
                    try { track.release(); } catch (Throwable ignored) {}
                }
                if (conn != null) {
                    try { conn.disconnect(); } catch (Throwable ignored) {}
                }
                currentConn = null;
            }
        }
    }
}
