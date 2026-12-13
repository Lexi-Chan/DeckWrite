package io.deckwrite.remote;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class DeckControlActivity extends Activity {

    private static class DeviceChoice {
        final String label;
        final String id;
        final String backend;

        DeviceChoice(String label, String id, String backend) {
            this.label = label;
            this.id = id;
            this.backend = backend;
        }
    }

    private DeckHost host;
    private TextView txtDeckStatus;
    private MjpegStreamView mjpegView;
    private RemoteAudioPlayer audioPlayer;
    private Button btnTogglePreview;
    private Button btnToggleAudio;
    private Button btnRecordNow;
    private EditText edtDelayMins;
    private EditText edtDurationMins;
    private EditText edtDrive;
    private EditText edtLabel;
    private Spinner spnCaptureEngine;
    private Spinner spnVideoDevice;
    private Spinner spnAudioDevice;
    private Spinner spnTvStandard;
    private Spinner spnQualityMode;
    private LinearLayout layoutSchedulesList;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean previewPlaying = true;
    private boolean audioPlaying = true;
    private boolean pollActive = false;
    private boolean driveInitialized = false;
    private boolean engineInitialized = false;

    private String hostOs = "linux";
    private String lastDeviceSignature = "";
    private JSONObject cachedCaps = null;
    private JSONObject cachedBrowserDevices = null;

    private final List<DeviceChoice> activeVideoChoices = new ArrayList<DeviceChoice>();
    private final List<DeviceChoice> activeAudioChoices = new ArrayList<DeviceChoice>();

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

        audioPlayer = new RemoteAudioPlayer();
        audioPlayer.setErrorListener(new RemoteAudioPlayer.ErrorListener() {
            @Override
            public void onAudioError(String message) {
                showToast("Audio stream note: " + message);
            }
        });

        TextView txtHostHeader = (TextView) findViewById(R.id.txtHostHeader);
        txtDeckStatus = (TextView) findViewById(R.id.txtDeckStatus);
        mjpegView = (MjpegStreamView) findViewById(R.id.mjpegView);
        Button btnWakeFeed = (Button) findViewById(R.id.btnWakeFeed);
        btnTogglePreview = (Button) findViewById(R.id.btnTogglePreview);
        btnToggleAudio = (Button) findViewById(R.id.btnToggleAudio);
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
        spnCaptureEngine = (Spinner) findViewById(R.id.spnCaptureEngine);
        spnVideoDevice = (Spinner) findViewById(R.id.spnVideoDevice);
        spnAudioDevice = (Spinner) findViewById(R.id.spnAudioDevice);
        spnTvStandard = (Spinner) findViewById(R.id.spnTvStandard);
        spnQualityMode = (Spinner) findViewById(R.id.spnQualityMode);
        layoutSchedulesList = (LinearLayout) findViewById(R.id.layoutSchedulesList);

        txtHostHeader.setText(host.friendlyName + " (" + host.baseUrl + ")");
        if (host.isOtgMode) {
            btnOpenLegacyBrowser.setText("Open OTG Web App (/otg)");
        }

        ArrayAdapter<String> engAdapter = new ArrayAdapter<String>(
            this,
            android.R.layout.simple_spinner_item,
            new String[] { "Direct Hardware Capture", "Desktop Browser Capture Card" }
        );
        engAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spnCaptureEngine.setAdapter(engAdapter);
        spnCaptureEngine.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                rebuildDeviceSpinners(true);
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {}
        });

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

        rebuildDeviceSpinners(true);

        btnWakeFeed.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                runBackgroundAction("Waking capture input...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSONObject body = new JSONObject();
                            int vPos = spnVideoDevice.getSelectedItemPosition();
                            int aPos = spnAudioDevice.getSelectedItemPosition();
                            if (spnCaptureEngine.getSelectedItemPosition() == 0 && vPos >= 0 && vPos < activeVideoChoices.size()) {
                                body.put("videoDevice", activeVideoChoices.get(vPos).id);
                            }
                            if (spnCaptureEngine.getSelectedItemPosition() == 0 && aPos >= 0 && aPos < activeAudioChoices.size()) {
                                DeviceChoice ac = activeAudioChoices.get(aPos);
                                if (!ac.id.isEmpty()) {
                                    body.put("audioDevice", ac.id);
                                    body.put("audioBackend", ac.backend);
                                }
                            }
                            if (host.isOtgMode) {
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/preview/start", body, host.otgToken);
                            } else {
                                DeckApiClient.postJson(host.baseUrl + "/api/preview/v4l2/start", body);
                            }
                            mainHandler.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (previewPlaying) {
                                        mjpegView.startStream(getPreviewMjpegUrl(), getAuthToken());
                                    }
                                    if (audioPlaying) {
                                        audioPlayer.start(getPreviewPcmUrl(), getAuthToken());
                                    }
                                }
                            });
                            showToast("Capture feed awakened.");
                        } catch (Exception e) {
                            showToast("Wake failed: " + e.getMessage());
                        }
                    }
                });
            }
        });

        btnToggleAudio.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                audioPlaying = !audioPlaying;
                updateAudioButtonState();
                if (audioPlaying) {
                    audioPlayer.start(getPreviewPcmUrl(), getAuthToken());
                } else {
                    audioPlayer.stop();
                }
            }
        });

        btnTogglePreview.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                previewPlaying = !previewPlaying;
                if (previewPlaying) {
                    btnTogglePreview.setText("Pause Video");
                    mjpegView.startStream(getPreviewMjpegUrl(), getAuthToken());
                } else {
                    btnTogglePreview.setText("Resume Video");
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
                            if (host.isOtgMode) {
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/job/start", payload, host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(
                                    host.baseUrl,
                                    "StartRecording",
                                    "<PayloadJson>" + DeckApiClient.escapeXml(payload.toString()) + "</PayloadJson>"
                                );
                            }
                            showToast("Recording job started.");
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
                            if (host.isOtgMode) {
                                JSONObject req = new JSONObject();
                                req.put("drive", drv);
                                req.put("formatMode", "quick");
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/disc/format", req, host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(
                                    host.baseUrl,
                                    "FormatDisc",
                                    "<Drive>" + DeckApiClient.escapeXml(drv) + "</Drive><FormatMode>quick</FormatMode>"
                                );
                            }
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
                            if (host.isOtgMode) {
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/job/stop", new JSONObject(), host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(host.baseUrl, "StopRecording", "");
                            }
                            showToast("Stopping recording & authoring DVD...");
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
                            if (host.isOtgMode) {
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/job/abort", new JSONObject(), host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(host.baseUrl, "AbortRecording", "");
                            }
                            showToast("Abort signal sent.");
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
                            if (host.isOtgMode) {
                                JSONObject req = new JSONObject();
                                req.put("drive", drv);
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/disc/eject", req, host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(
                                    host.baseUrl,
                                    "EjectDisc",
                                    "<Drive>" + DeckApiClient.escapeXml(drv) + "</Drive>"
                                );
                            }
                            showToast("Ejected disc tray for " + drv);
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
                String path = host.isOtgMode ? "/otg" : "/remote";
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(host.baseUrl + path));
                startActivity(browserIntent);
            }
        });

        btnSchedule.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final int delayMins = parsePositiveInt(edtDelayMins.getText().toString(), 15);
                final JSONObject payload;
                try {
                    payload = buildJobPayload();
                } catch (Exception e) {
                    showToast("Invalid recording options: " + e.getMessage());
                    return;
                }
                runBackgroundAction("Scheduling recording...", new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSONObject req = new JSONObject();
                            req.put("delayMinutes", delayMins);
                            req.put("payload", payload);
                            if (host.isOtgMode) {
                                DeckApiClient.postJson(host.baseUrl + "/api/otg/schedule", req, host.otgToken);
                            } else {
                                DeckApiClient.sendSoapAction(
                                    host.baseUrl,
                                    "ScheduleRecording",
                                    "<ScheduleJson>" + DeckApiClient.escapeXml(req.toString()) + "</ScheduleJson>"
                                );
                            }
                            showToast("Scheduled recording queued.");
                        } catch (Exception e) {
                            showToast("Schedule error: " + e.getMessage());
                        }
                    }
                });
            }
        });
    }

    private String getAuthToken() {
        return host.isOtgMode ? host.otgToken : null;
    }

    private String getPreviewMjpegUrl() {
        return host.isOtgMode
            ? host.baseUrl + "/api/otg/preview.mjpeg?fps=12"
            : host.baseUrl + "/api/remote/preview.mjpeg";
    }

    private String getPreviewPcmUrl() {
        return host.isOtgMode
            ? host.baseUrl + "/api/otg/preview.pcm"
            : host.baseUrl + "/api/remote/preview.pcm";
    }

    private void updateAudioButtonState() {
        btnToggleAudio.setText(audioPlaying ? "Audio: On" : "Audio: Muted");
        btnToggleAudio.setBackgroundColor(audioPlaying ? 0xFF047857 : 0xFF334155);
    }

    @Override
    protected void onResume() {
        super.onResume();
        pollActive = true;
        mainHandler.post(pollTask);
        if (previewPlaying) {
            mjpegView.startStream(getPreviewMjpegUrl(), getAuthToken());
        }
        updateAudioButtonState();
        if (audioPlaying) {
            audioPlayer.start(getPreviewPcmUrl(), getAuthToken());
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        pollActive = false;
        mainHandler.removeCallbacks(pollTask);
        mjpegView.stopStream();
        audioPlayer.stop();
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
                    final JSONObject info = host.isOtgMode
                        ? DeckApiClient.getJson(host.baseUrl + "/api/otg/overview", host.otgToken)
                        : DeckApiClient.getRemoteInfo(host.baseUrl);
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
                            String msg = e.getMessage() != null ? e.getMessage() : "Connection error";
                            if (host.isOtgMode && msg.contains("401")) {
                                pollActive = false;
                                mainHandler.removeCallbacks(pollTask);
                                mjpegView.stopStream();
                                audioPlayer.stop();
                                txtDeckStatus.setText("OTG session expired. Return and reconnect with your passcode.");
                                showToast("OTG session expired — please sign in again.");
                                return;
                            }
                            txtDeckStatus.setText("Connection warning: " + msg);
                        }
                    });
                }
            }
        }).start();
    }

    private String computeDeviceSignature(JSONObject caps, JSONObject bdev) {
        StringBuilder sb = new StringBuilder();
        if (caps != null) {
            sb.append(caps.optString("hostOs", "linux")).append('|');
            JSONArray vids = caps.optJSONArray("linuxVideoDevices");
            if (vids != null) {
                for (int i = 0; i < vids.length(); i++) {
                    sb.append("v:").append(vids.optJSONObject(i).optString("device")).append(';');
                }
            }
            JSONArray auds = caps.optJSONArray("linuxAudioDevices");
            if (auds != null) {
                for (int i = 0; i < auds.length(); i++) {
                    JSONObject a = auds.optJSONObject(i);
                    sb.append("a:").append(a.optString("backend")).append(':').append(a.optString("id")).append(';');
                }
            }
        }
        if (bdev != null) {
            sb.append("b:").append(bdev.optString("updatedAt", ""));
        }
        return sb.toString();
    }

    private void rebuildDeviceSpinners(boolean resetSelection) {
        String prevVideoId = null;
        if (!resetSelection) {
            int pv = spnVideoDevice.getSelectedItemPosition();
            if (pv >= 0 && pv < activeVideoChoices.size()) {
                prevVideoId = activeVideoChoices.get(pv).id;
            }
        }
        String prevAudioKey = null;
        if (!resetSelection) {
            int pa = spnAudioDevice.getSelectedItemPosition();
            if (pa >= 0 && pa < activeAudioChoices.size()) {
                DeviceChoice c = activeAudioChoices.get(pa);
                prevAudioKey = c.backend + "|" + c.id;
            }
        }

        activeVideoChoices.clear();
        activeAudioChoices.clear();

        boolean useBrowserEngine = (spnCaptureEngine.getSelectedItemPosition() == 1);
        if (useBrowserEngine) {
            JSONArray bv = cachedBrowserDevices != null ? cachedBrowserDevices.optJSONArray("videoDevices") : null;
            if (bv != null && bv.length() > 0) {
                for (int i = 0; i < bv.length(); i++) {
                    JSONObject v = bv.optJSONObject(i);
                    String id = v.optString("deviceId", "");
                    String lbl = v.optString("label", "Browser Camera " + (i + 1));
                    activeVideoChoices.add(new DeviceChoice(lbl, id, "browser"));
                }
            } else {
                activeVideoChoices.add(new DeviceChoice("Default Desktop Browser Video", "", "browser"));
            }

            activeAudioChoices.add(new DeviceChoice("Default Desktop Browser Audio", "", "browser"));
            JSONArray ba = cachedBrowserDevices != null ? cachedBrowserDevices.optJSONArray("audioDevices") : null;
            if (ba != null) {
                for (int i = 0; i < ba.length(); i++) {
                    JSONObject a = ba.optJSONObject(i);
                    String id = a.optString("deviceId", "");
                    String lbl = a.optString("label", "Browser Audio " + (i + 1));
                    activeAudioChoices.add(new DeviceChoice(lbl, id, "browser"));
                }
            }
        } else {
            JSONArray lv = cachedCaps != null ? cachedCaps.optJSONArray("linuxVideoDevices") : null;
            if (lv != null && lv.length() > 0) {
                for (int i = 0; i < lv.length(); i++) {
                    JSONObject v = lv.optJSONObject(i);
                    String dev = v.optString("device", "/dev/video0");
                    String name = v.optString("name", dev);
                    activeVideoChoices.add(new DeviceChoice(name + " (" + dev + ")", dev, "direct"));
                }
            } else {
                String fallbackDev = "darwin".equals(hostOs) ? "0" : "/dev/video0";
                activeVideoChoices.add(new DeviceChoice("Default (" + fallbackDev + ")", fallbackDev, "direct"));
            }

            activeAudioChoices.add(new DeviceChoice("No Audio / Silent", "", "pulse"));
            JSONArray la = cachedCaps != null ? cachedCaps.optJSONArray("linuxAudioDevices") : null;
            if (la != null) {
                for (int i = 0; i < la.length(); i++) {
                    JSONObject a = la.optJSONObject(i);
                    String id = a.optString("id", "");
                    String backend = a.optString("backend", "pulse");
                    String lbl = a.optString("label", id);
                    activeAudioChoices.add(new DeviceChoice(lbl, id, backend));
                }
            }
        }

        List<String> vLabels = new ArrayList<String>();
        int restoreV = 0;
        for (int i = 0; i < activeVideoChoices.size(); i++) {
            vLabels.add(activeVideoChoices.get(i).label);
            if (prevVideoId != null && prevVideoId.equals(activeVideoChoices.get(i).id)) {
                restoreV = i;
            }
        }
        ArrayAdapter<String> vAd = new ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, vLabels);
        vAd.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spnVideoDevice.setAdapter(vAd);
        spnVideoDevice.setSelection(restoreV);

        List<String> aLabels = new ArrayList<String>();
        int restoreA = (!useBrowserEngine && activeAudioChoices.size() > 1) ? 1 : 0;
        for (int i = 0; i < activeAudioChoices.size(); i++) {
            DeviceChoice c = activeAudioChoices.get(i);
            aLabels.add(c.label);
            if (prevAudioKey != null && prevAudioKey.equals(c.backend + "|" + c.id)) {
                restoreA = i;
            }
        }
        ArrayAdapter<String> aAd = new ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, aLabels);
        aAd.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spnAudioDevice.setAdapter(aAd);
        spnAudioDevice.setSelection(restoreA);
    }

    private void applyRemoteInfo(JSONObject info) {
        JSONObject job = info.optJSONObject("jobState");
        JSONObject caps = info.optJSONObject("capabilities");
        JSONObject bdev = info.optJSONObject("browserDevices");
        JSONArray schedules = info.optJSONArray("schedules");

        if (caps != null) {
            cachedCaps = caps;
            hostOs = caps.optString("hostOs", "linux");
        }
        if (bdev != null) {
            cachedBrowserDevices = bdev;
        }

        if (caps != null && !driveInitialized) {
            driveInitialized = true;
            JSONArray drives = caps.optJSONArray("opticalDrives");
            if (drives != null && drives.length() > 0) {
                edtDrive.setText(drives.optJSONObject(0).optString("device", "/dev/sr0"));
            } else {
                if ("win32".equals(hostOs)) edtDrive.setText("D:");
                else if ("darwin".equals(hostOs)) edtDrive.setText("drutil:1");
                else edtDrive.setText("/dev/sr0");
            }
        }

        if (caps != null && !engineInitialized) {
            engineInitialized = true;
            JSONArray lv = caps.optJSONArray("linuxVideoDevices");
            JSONArray bv = bdev != null ? bdev.optJSONArray("videoDevices") : null;
            boolean hasDirect = lv != null && lv.length() > 0;
            boolean hasBrowser = bv != null && bv.length() > 0;
            String curEng = job != null ? job.optString("captureEngine", "") : "";
            if (!hasDirect && (hasBrowser || "browser-stream".equals(curEng))) {
                spnCaptureEngine.setSelection(1);
            }
        }

        String sig = computeDeviceSignature(caps, bdev);
        if (!sig.equals(lastDeviceSignature)) {
            boolean first = lastDeviceSignature.isEmpty();
            lastDeviceSignature = sig;
            rebuildDeviceSpinners(first);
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
            String eng = payload != null ? payload.optString("captureEngine", "linux-v4l2") : "linux-v4l2";
            String vDesc = "browser-stream".equals(eng)
                ? (payload != null ? payload.optString("browserVideoDeviceId", "Default Browser Video") : "Default Browser Video")
                : (payload != null ? payload.optString("linuxVideoDevice", "/dev/video0") : "/dev/video0");
            if (vDesc.isEmpty()) vDesc = "Default Video";
            String aDesc = "browser-stream".equals(eng)
                ? (payload != null ? payload.optString("browserAudioDeviceId", "Default Browser Audio") : "Default Browser Audio")
                : (payload != null ? payload.optString("linuxAudioDevice", "Silent") : "Silent");
            if (aDesc.isEmpty()) aDesc = "Default Audio";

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
            txt.setText(lbl + " [" + status.toUpperCase(Locale.US) + "]\n" + when + " • " + mins + " min\nVid: " + vDesc + " • Aud: " + aDesc);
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
                                    String cancelPath = host.isOtgMode
                                        ? "/api/otg/schedule/" + Uri.encode(id) + "/cancel"
                                        : "/api/schedule/" + Uri.encode(id) + "/cancel";
                                    DeckApiClient.postJson(host.baseUrl + cancelPath, new JSONObject(), getAuthToken());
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
        boolean useBrowserEngine = (spnCaptureEngine.getSelectedItemPosition() == 1);
        int vPos = spnVideoDevice.getSelectedItemPosition();
        int aPos = spnAudioDevice.getSelectedItemPosition();
        DeviceChoice vChoice = (vPos >= 0 && vPos < activeVideoChoices.size())
            ? activeVideoChoices.get(vPos)
            : new DeviceChoice("Default", "darwin".equals(hostOs) ? "0" : "/dev/video0", "direct");
        DeviceChoice aChoice = (aPos >= 0 && aPos < activeAudioChoices.size())
            ? activeAudioChoices.get(aPos)
            : new DeviceChoice("No Audio", "", "pulse");

        JSONObject p = new JSONObject();
        p.put("captureEngine", useBrowserEngine ? "browser-stream" : "linux-v4l2");
        p.put("drive", edtDrive.getText().toString().trim());
        p.put("volumeLabel", edtLabel.getText().toString().trim());
        p.put("tvStandard", spnTvStandard.getSelectedItemPosition() == 1 ? "pal" : "ntsc");
        p.put("aspectRatio", "16:9");
        p.put("formatMode", "quick");
        int qIdx = spnQualityMode.getSelectedItemPosition();
        p.put("qualityMode", qIdx == 1 ? "lock-235" : (qIdx == 2 ? "fixed-2500" : "adaptive-235"));
        int mins = parsePositiveInt(edtDurationMins.getText().toString(), 120);
        p.put("durationSeconds", mins * 60);

        if (useBrowserEngine) {
            if (!vChoice.id.isEmpty()) p.put("browserVideoDeviceId", vChoice.id);
            if (!aChoice.id.isEmpty()) p.put("browserAudioDeviceId", aChoice.id);
        } else {
            p.put("linuxVideoDevice", vChoice.id);
            if (!aChoice.id.isEmpty()) {
                p.put("linuxAudioDevice", aChoice.id);
            }
            p.put("linuxAudioBackend", aChoice.backend);
        }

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
