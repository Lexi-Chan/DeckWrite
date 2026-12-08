package io.deckwrite.remote;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

public class DeckControlActivity extends Activity {

    private DeckHost host;
    private TextView txtDeckStatus;
    private MjpegStreamView mjpegView;
    private Button btnTogglePreview;
    private Button btnRecordNow;
    private EditText edtDelayMins;
    private EditText edtDurationMins;
    private EditText edtDrive;
    private EditText edtLabel;
    private Spinner spnTvStandard;
    private Spinner spnQualityMode;
    private LinearLayout layoutSchedulesList;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean previewPlaying = true;
    private boolean pollActive = false;
    private boolean driveInitialized = false;
    private String defaultVideoNode = "/dev/video0";
    private String defaultAudioId = "";
    private String defaultAudioBackend = "pulse";

    private final Runnable pollTask = new Runnable() {
        @Override
        public void run() {
            if (!pollActive) return;
            refreshRemoteInfo();
            mainHandler.postDelayed(this, 2000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_deck_control);

        host = (DeckHost) getIntent().getSerializableExtra("host");
        if (host == null) {
            finish();
            return;
        }

        TextView txtHostHeader = (TextView) findViewById(R.id.txtHostHeader);
        txtDeckStatus = (TextView) findViewById(R.id.txtDeckStatus);
        mjpegView = (MjpegStreamView) findViewById(R.id.mjpegView);
        btnTogglePreview = (Button) findViewById(R.id.btnTogglePreview);
        btnRecordNow = (Button) findViewById(R.id.btnRecordNow);
        Button btnFormatNow = (Button) findViewById(R.id.btnFormatNow);
        Button btnStopAuthor = (Button) findViewById(R.id.btnStopAuthor);
        Button btnAbort = (Button) findViewById(R.id.btnAbort);
        Button btnEject = (Button) findViewById(R.id.btnEject);
        Button btnOpenLegacyBrowser = (Button) findViewById(R.id.btnOpenLegacyBrowser);
        Button btnSchedule = (Button) findViewById(R.id.btnSchedule);

        edtDelayMins = (EditText) findViewById(R.id.edtDelayMins);
        edtDurationMins = (EditText) findViewById(R.id.edtDurationMins);
        edtDrive = (EditText) findViewById(R.id.edtDrive);
        edtLabel = (EditText) findViewById(R.id.edtLabel);
        spnTvStandard = (Spinner) findViewById(R.id.spnTvStandard);
        spnQualityMode = (Spinner) findViewById(R.id.spnQualityMode);
        layoutSchedulesList = (LinearLayout) findViewById(R.id.layoutSchedulesList);

        txtHostHeader.setText(host.friendlyName + " (" + host.baseUrl + ")");

        ArrayAdapter<String> stdAdapter = new ArrayAdapter<String>(
            this, android.R.layout.simple_spinner_item, new String[] { "NTSC", "PAL" }
        );
        stdAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spnTvStandard.setAdapter(stdAdapter);

        ArrayAdapter<String> qualAdapter = new ArrayAdapter<String>(
            this, android.R.layout.simple_spinner_item, new String[] { "Adapt <2.35G", "Exact 2.35G", "Fixed 2500k" }
        );
        qualAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spnQualityMode.setAdapter(qualAdapter);

        btnTogglePreview.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                previewPlaying = !previewPlaying;
                if (previewPlaying) {
                    btnTogglePreview.setText("Pause Preview");
                    mjpegView.startStream(host.baseUrl + "/api/remote/preview.mjpeg");
                } else {
                    btnTogglePreview.setText("Resume Preview");
                    mjpegView.stopStream();
                }
            }
        });

        btnRecordNow.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runBackgroundAction("Starting recording...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSONObject payload = buildJobPayload();
                            DeckApiClient.sendSoapAction(
                                host.baseUrl,
                                "StartRecording",
                                "<PayloadJson>" + DeckApiClient.escapeXml(payload.toString()) + "</PayloadJson>"
                            );
                        } catch (Exception e) {
                            showToast("Start error: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnFormatNow.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final String drv = edtDrive.getText().toString().trim();
                runBackgroundAction("Formatting disc in " + drv + "...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            DeckApiClient.sendSoapAction(
                                host.baseUrl,
                                "FormatDisc",
                                "<Drive>" + DeckApiClient.escapeXml(drv) + "</Drive><FormatMode>quick</FormatMode>"
                            );
                            showToast("Disc formatted — next start runs Record & Burn directly.");
                        } catch (Exception e) {
                            showToast("Format error: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnStopAuthor.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runBackgroundAction("Stopping & authoring DVD...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            DeckApiClient.sendSoapAction(host.baseUrl, "StopRecording", "");
                        } catch (Exception e) {
                            showToast("Stop error: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnAbort.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runBackgroundAction("Aborting active job...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            DeckApiClient.sendSoapAction(host.baseUrl, "AbortRecording", "");
                        } catch (Exception e) {
                            showToast("Abort error: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnEject.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final String drv = edtDrive.getText().toString().trim();
                runBackgroundAction("Ejecting tray...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            DeckApiClient.sendSoapAction(
                                host.baseUrl,
                                "EjectDisc",
                                "<Drive>" + DeckApiClient.escapeXml(drv) + "</Drive>"
                            );
                        } catch (Exception e) {
                            showToast("Eject error: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnOpenLegacyBrowser.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(host.baseUrl + "/remote"));
                startActivity(browserIntent);
            }
        });

        btnSchedule.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final int delayMins = parsePositiveInt(edtDelayMins.getText().toString(), 15);
                runBackgroundAction("Scheduling recording...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSONObject req = new JSONObject();
                            req.put("delayMinutes", delayMins);
                            req.put("payload", buildJobPayload());
                            DeckApiClient.sendSoapAction(
                                host.baseUrl,
                                "ScheduleRecording",
                                "<ScheduleJson>" + DeckApiClient.escapeXml(req.toString()) + "</ScheduleJson>"
                            );
                            showToast("Scheduled recording queued.");
                        } catch (Exception e) {
                            showToast("Schedule error: " + e.getMessage());
                        }
                    }
                });
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        pollActive = true;
        mainHandler.post(pollTask);
        if (previewPlaying) {
            mjpegView.startStream(host.baseUrl + "/api/remote/preview.mjpeg");
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        pollActive = false;
        mainHandler.removeCallbacks(pollTask);
        mjpegView.stopStream();
    }

    private void runBackgroundAction(final String initialNotice, final Runnable task) {
        showToast(initialNotice);
        new Thread(new Runnable() {
            @Override
            public void run() {
                task.run();
                refreshRemoteInfo();
            }
        }).start();
    }

    private void refreshRemoteInfo() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final JSONObject info = DeckApiClient.getRemoteInfo(host.baseUrl);
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            applyRemoteInfo(info);
                        }
                    });
                } catch (final Exception e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            txtDeckStatus.setText("Connection warning: " + e.getMessage());
                        }
                    });
                }
            }
        }).start();
    }

    private void applyRemoteInfo(JSONObject info) {
        JSONObject job = info.optJSONObject("jobState");
        JSONObject caps = info.optJSONObject("capabilities");
        JSONArray schedules = info.optJSONArray("schedules");

        if (caps != null && !driveInitialized) {
            driveInitialized = true;
            JSONArray drives = caps.optJSONArray("opticalDrives");
            if (drives != null && drives.length() > 0) {
                edtDrive.setText(drives.optJSONObject(0).optString("device", "/dev/sr0"));
            } else {
                String osName = caps.optString("hostOs", "linux");
                if ("win32".equals(osName)) edtDrive.setText("D:");
                else if ("darwin".equals(osName)) edtDrive.setText("drutil:1");
                else edtDrive.setText("/dev/sr0");
            }
            JSONArray vids = caps.optJSONArray("linuxVideoDevices");
            if (vids != null && vids.length() > 0) {
                defaultVideoNode = vids.optJSONObject(0).optString("device", "/dev/video0");
            }
            JSONArray auds = caps.optJSONArray("linuxAudioDevices");
            if (auds != null && auds.length() > 0) {
                defaultAudioId = auds.optJSONObject(0).optString("id", "");
                defaultAudioBackend = auds.optJSONObject(0).optString("backend", "pulse");
            }
        }

        if (job != null) {
            String phase = job.optString("phase", "idle").toUpperCase(Locale.US);
            int rem = job.optInt("remainingSeconds", 0);
            int elapsed = job.optInt("elapsedSeconds", 0);
            double mb = job.optDouble("tempMpgBytes", 0) / (1024.0 * 1024.0);
            int vKbps = job.optInt("videoBitrateKbps", 2500);
            int aKbps = job.optInt("audioBitrateKbps", 96);

            StringBuilder sb = new StringBuilder();
            sb.append("Phase: ").append(phase);
            if ("RECORDING".equals(phase)) {
                sb.append("  •  Elapsed ").append(formatClock(elapsed)).append(" / Left ").append(formatClock(rem));
            }
            if (!job.isNull("burnProgressPct")) {
                sb.append("  •  Burn ").append(job.optInt("burnProgressPct")).append("%");
            } else if (!job.isNull("authorProgressPct")) {
                sb.append("  •  Author ").append(job.optInt("authorProgressPct")).append("%");
            }
            sb.append("\nSpec: ").append(vKbps).append(" kbps MPEG-2 / ").append(aKbps).append(" kbps AC-3");
            sb.append(String.format(Locale.US, "  •  MPG %.1f MB", mb));
            String err = job.optString("errorMessage", "");
            if (!err.isEmpty() && !"null".equals(err)) {
                sb.append("\nError: ").append(err);
            }
            txtDeckStatus.setText(sb.toString());

            JSONArray preFormatted = job.optJSONArray("preFormattedDrives");
            String currentDrive = edtDrive.getText().toString().trim();
            boolean preFmt = false;
            if (preFormatted != null) {
                for (int i = 0; i < preFormatted.length(); i++) {
                    if (currentDrive.equals(preFormatted.optString(i))) {
                        preFmt = true;
                        break;
                    }
                }
            }
            btnRecordNow.setText(preFmt ? "Record & Burn" : "Format, Record & Burn");
        }

        renderSchedules(schedules);
    }

    private void renderSchedules(JSONArray schedules) {
        layoutSchedulesList.removeAllViews();
        if (schedules == null || schedules.length() == 0) {
            TextView empty = new TextView(this);
            empty.setText("No scheduled recordings queued.");
            empty.setTextColor(0xFF94A3B8);
            empty.setTextSize(12);
            layoutSchedulesList.addView(empty);
            return;
        }

        for (int i = 0; i < schedules.length(); i++) {
            final JSONObject item = schedules.optJSONObject(i);
            if (item == null) continue;
            final String id = item.optString("id");
            String status = item.optString("status", "pending");
            String when = item.optString("scheduledAt", "");
            JSONObject payload = item.optJSONObject("payload");
            String lbl = payload != null ? payload.optString("volumeLabel", "DVD") : "DVD";
            int mins = payload != null ? Math.max(1, payload.optInt("durationSeconds", 3600) / 60) : 60;

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setBackgroundColor(0xFF0B0D10);
            row.setPadding(16, 12, 16, 12);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
            );
            lp.bottomMargin = 10;
            row.setLayoutParams(lp);

            TextView txt = new TextView(this);
            txt.setLayoutParams(new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            txt.setText(lbl + " [" + status.toUpperCase(Locale.US) + "]\n" + when + " • " + mins + " min");
            txt.setTextColor(0xFFE2E8F0);
            txt.setTextSize(12);
            row.addView(txt);

            if ("pending".equals(status)) {
                Button btnCancel = new Button(this);
                btnCancel.setText("Cancel");
                btnCancel.setTextSize(11);
                btnCancel.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        runBackgroundAction("Cancelling schedule...", new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    DeckApiClient.postJson(host.baseUrl + "/api/schedule/" + Uri.encode(id) + "/cancel", new JSONObject());
                                } catch (Exception e) {
                                    showToast("Cancel failed: " + e.getMessage());
                                }
                            }
                        });
                    }
                });
                row.addView(btnCancel);
            }

            layoutSchedulesList.addView(row);
        }
    }

    private JSONObject buildJobPayload() throws Exception {
        JSONObject p = new JSONObject();
        p.put("captureEngine", "linux-v4l2");
        p.put("drive", edtDrive.getText().toString().trim());
        p.put("volumeLabel", edtLabel.getText().toString().trim());
        p.put("tvStandard", spnTvStandard.getSelectedItemPosition() == 1 ? "pal" : "ntsc");
        p.put("aspectRatio", "16:9");
        p.put("formatMode", "quick");
        int qIdx = spnQualityMode.getSelectedItemPosition();
        p.put("qualityMode", qIdx == 1 ? "lock-235" : (qIdx == 2 ? "fixed-2500" : "adaptive-235"));
        int mins = parsePositiveInt(edtDurationMins.getText().toString(), 120);
        p.put("durationSeconds", mins * 60);
        p.put("linuxVideoDevice", defaultVideoNode);
        if (!defaultAudioId.isEmpty()) {
            p.put("linuxAudioDevice", defaultAudioId);
        }
        p.put("linuxAudioBackend", defaultAudioBackend);
        p.put("cpuProfile", "standard");
        return p;
    }

    private static int parsePositiveInt(String val, int fallback) {
        try {
            int parsed = Integer.parseInt(val.trim());
            return Math.max(0, parsed);
        } catch (Throwable ignored) {
            return fallback;
        }
    }

    private static String formatClock(int totalSec) {
        int s = Math.max(0, totalSec);
        int h = s / 3600;
        int m = (s % 3600) / 60;
        int sec = s % 60;
        return String.format(Locale.US, "%02d:%02d:%02d", h, m, sec);
    }

    private void showToast(final String msg) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(DeckControlActivity.this, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }
}
