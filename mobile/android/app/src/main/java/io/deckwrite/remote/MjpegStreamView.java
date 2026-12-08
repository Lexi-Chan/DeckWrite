package io.deckwrite.remote;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.util.AttributeSet;
import android.widget.ImageView;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class MjpegStreamView extends ImageView {

    private volatile boolean running = false;
    private Thread workerThread = null;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    public MjpegStreamView(Context context) {
        super(context);
    }

    public MjpegStreamView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public MjpegStreamView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void startStream(final String mjpegUrl) {
        stopStream();
        running = true;
        workerThread = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    HttpURLConnection conn = null;
                    try {
                        URL url = new URL(mjpegUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setConnectTimeout(4000);
                        conn.setReadTimeout(8000);
                        conn.setUseCaches(false);

                        InputStream in = new BufferedInputStream(conn.getInputStream(), 16384);
                        ByteArrayOutputStream frameBuf = new ByteArrayOutputStream(65536);
                        int prev = -1;
                        int curr;
                        boolean readingJpeg = false;

                        while (running && (curr = in.read()) != -1) {
                            if (!readingJpeg) {
                                if (prev == 0xFF && curr == 0xD8) {
                                    frameBuf.reset();
                                    frameBuf.write(0xFF);
                                    frameBuf.write(0xD8);
                                    readingJpeg = true;
                                }
                            } else {
                                frameBuf.write(curr);
                                if (prev == 0xFF && curr == 0xD9) {
                                    readingJpeg = false;
                                    final byte[] jpegBytes = frameBuf.toByteArray();
                                    final Bitmap bmp = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.length);
                                    if (bmp != null && running) {
                                        mainHandler.post(new Runnable() {
                                            @Override
                                            public void run() {
                                                if (running) {
                                                    setImageBitmap(bmp);
                                                }
                                            }
                                        });
                                    }
                                    frameBuf.reset();
                                } else if (frameBuf.size() > 1024 * 1024) {
                                    readingJpeg = false;
                                    frameBuf.reset();
                                }
                            }
                            prev = curr;
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        if (conn != null) conn.disconnect();
                    }

                    if (running) {
                        try {
                            Thread.sleep(1000);
                        } catch (InterruptedException ignored) {
                            break;
                        }
                    }
                }
            }
        });
        workerThread.start();
    }

    public void stopStream() {
        running = false;
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
    }
}
