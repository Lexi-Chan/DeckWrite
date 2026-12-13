export const REMOTE_LEGACY_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>DeckWrite Remote</title>
<style>
  body {
    margin: 0;
    padding: 0;
    background: #0b0d10;
    color: #e6e9ef;
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Roboto, Arial, sans-serif;
    font-size: 14px;
  }
  .topbar {
    background: #12151b;
    border-bottom: 1px solid #262b36;
    padding: 12px 14px;
  }
  .title { font-size: 17px; font-weight: bold; color: #ffffff; }
  .subtitle { font-size: 12px; color: #94a3b8; margin-top: 2px; }
  .wrap { padding: 12px; max-width: 680px; margin: 0 auto; }
  .card {
    background: #12151b;
    border: 1px solid #262b36;
    border-radius: 8px;
    padding: 12px;
    margin-bottom: 12px;
  }
  .card-title { font-size: 14px; font-weight: bold; color: #ffffff; margin: 0 0 8px 0; }
  .preview-box {
    background: #000000;
    border: 1px solid #262b36;
    border-radius: 6px;
    overflow: hidden;
    text-align: center;
  }
  .preview-img {
    width: 100%;
    height: auto;
    display: block;
    min-height: 180px;
    background: #080a0d;
  }
  .status-line {
    font-family: monospace;
    font-size: 13px;
    margin: 6px 0;
    color: #cbd5e1;
  }
  .phase-badge {
    display: inline-block;
    padding: 3px 8px;
    border-radius: 4px;
    background: #1f2430;
    color: #ffffff;
    font-weight: bold;
    font-size: 12px;
    text-transform: uppercase;
  }
  .phase-recording { background: #991b1b; color: #fecaca; }
  .phase-burning { background: #92400e; color: #fde68a; }
  .phase-completed { background: #065f46; color: #a7f3d0; }
  .label { display: block; font-size: 12px; color: #94a3b8; margin: 8px 0 4px 0; }
  select, input[type="text"], input[type="number"] {
    width: 100%;
    box-sizing: border-box;
    background: #080a0d;
    color: #ffffff;
    border: 1px solid #334155;
    border-radius: 6px;
    padding: 9px 10px;
    font-size: 14px;
  }
  .row { width: 100%; margin-top: 8px; }
  .btn {
    display: inline-block;
    border: 1px solid #334155;
    background: #1b2029;
    color: #ffffff;
    border-radius: 6px;
    padding: 10px 12px;
    font-size: 13px;
    font-weight: bold;
    text-align: center;
    cursor: pointer;
    margin: 4px 4px 4px 0;
  }
  .btn-primary { background: #dc2626; border-color: #ef4444; color: #ffffff; width: 100%; padding: 12px; font-size: 15px; }
  .btn-amber { background: #d97706; border-color: #f59e0b; color: #ffffff; }
  .btn-green { background: #047857; border-color: #10b981; color: #ffffff; }
  .err { color: #fca5a5; font-family: monospace; font-size: 12px; margin-top: 6px; }
  .ok { color: #6ee7b7; font-family: monospace; font-size: 12px; margin-top: 6px; }
  .sched-item {
    background: #080a0d;
    border: 1px solid #262b36;
    border-radius: 6px;
    padding: 8px;
    margin-top: 6px;
    font-size: 12px;
    font-family: monospace;
  }
</style>
</head>
<body>
  <div class="topbar">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
      <div>
        <div class="title">DeckWrite Remote</div>
        <div class="subtitle" id="hostLabel">Connecting via UPnP / LAN HTTP...</div>
      </div>
      <a class="btn btn-green" href="/otg" style="text-decoration:none;margin:0;padding:8px 12px;font-size:12px;">Switch to OTG Mode (/otg)</a>
    </div>
  </div>

  <div class="wrap">
    <div class="card">
      <div class="card-title">Live Capture Preview (Video + Audio)</div>
      <div class="preview-box">
        <img id="previewImg" class="preview-img" src="/api/remote/preview.mjpeg" alt="Live Capture Preview">
      </div>
      <div class="row">
        <button class="btn" type="button" onclick="togglePreviewMode()">Switch MJPEG / Snapshot</button>
        <button class="btn" type="button" onclick="refreshPreviewNow()">Refresh Preview</button>
        <button class="btn btn-amber" id="audToggleBtn" type="button" onclick="toggleAudioPreview()">Enable Audio Preview</button>
      </div>
      <audio id="audPreview" controls preload="none" style="width:100%;margin-top:8px;display:none;"></audio>
      <div class="status-line" id="previewHint">Streaming MJPEG video · tap Enable Audio Preview for live sound (Android 4.4+ / iOS 8+).</div>
    </div>

    <div class="card">
      <div class="card-title">Disc &amp; Recorder Status</div>
      <div>
        <span class="phase-badge" id="phaseBadge">IDLE</span>
        <span class="status-line" id="clockText" style="margin-left:8px;">00:00:00 / 02:00:00</span>
      </div>
      <div class="status-line" id="detailText">Checking drive &amp; bitrate...</div>
      <div id="msgBox"></div>
      <div class="row" id="activeActions" style="display:none;">
        <button class="btn btn-amber" type="button" onclick="stopEarly()">Stop &amp; Author Now</button>
        <button class="btn" type="button" onclick="abortJob()">Abort Job</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">Schedule or Start Recording</div>
      <label class="label" for="driveSelect">Optical Drive</label>
      <select id="driveSelect" onchange="updateActionLabels()"></select>

      <label class="label" for="engineSelect">Capture Engine</label>
      <select id="engineSelect" onchange="onEngineChanged()">
        <option value="linux-v4l2">Direct Hardware Capture (V4L2 / AVFoundation / DirectShow)</option>
        <option value="browser-stream">Desktop Browser Capture Card</option>
      </select>

      <label class="label" id="videoLabel" for="videoSelect">Video Capture Device</label>
      <select id="videoSelect"></select>

      <label class="label" id="audioLabel" for="audioSelect">Audio Capture Device</label>
      <select id="audioSelect"></select>

      <label class="label" for="labelInput">DVD Volume Label</label>
      <input type="text" id="labelInput" value="DECKWRITE_DVD" maxlength="32">

      <label class="label" for="standardSelect">TV Standard</label>
      <select id="standardSelect">
        <option value="ntsc">NTSC (720x480)</option>
        <option value="pal">PAL (720x576)</option>
      </select>

      <label class="label" for="qualitySelect">Quality &amp; 2.35 GB Target</label>
      <select id="qualitySelect">
        <option value="adaptive-235">Adapt &lt;2.35G (min 0500k / 64k)</option>
        <option value="lock-235">Exact 2.35G</option>
        <option value="fixed-2500">Fixed 2500k / 96k</option>
      </select>

      <label class="label" for="durationSelect">Recording Duration</label>
      <select id="durationSelect">
        <option value="1800">30 Minutes</option>
        <option value="3600">1 Hour</option>
        <option value="5400">1 Hour 30 Minutes</option>
        <option value="7200" selected>2 Hours</option>
        <option value="10800">3 Hours</option>
      </select>

      <label class="label" for="delaySelect">When to Start</label>
      <select id="delaySelect">
        <option value="0">Start Immediately</option>
        <option value="5">In 5 Minutes</option>
        <option value="15">In 15 Minutes</option>
        <option value="30">In 30 Minutes</option>
        <option value="60">In 1 Hour</option>
        <option value="120">In 2 Hours</option>
      </select>

      <div class="row">
        <button class="btn" id="formatBtn" type="button" onclick="formatNow()">Format Now</button>
        <button class="btn" type="button" onclick="ejectNow()">Eject</button>
      </div>
      <div class="row">
        <button class="btn btn-primary" id="startBtn" type="button" onclick="submitJob()">Format DVD-RW, Record &amp; Burn</button>
      </div>
      <div id="actionMsgBox"></div>
    </div>

    <div class="card">
      <div class="card-title">Scheduled Recordings Queue</div>
      <div id="scheduleList" class="status-line">No scheduled recordings queued.</div>
    </div>
  </div>

<script>
(function () {
  var preFormattedDrives = [];
  var useSnapshotMode = false;
  var audioPlaying = false;
  var snapshotTimer = null;
  var lastCapsKey = '';
  var engineAutoPicked = false;
  var cachedCaps = null;
  var cachedBrowserDevices = null;
  var pcmAbortCtrl = null;
  var pcmCtx = null;
  var pcmNextTime = 0;

  function byId(id) { return document.getElementById(id); }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function xhrJson(method, url, body, cb) {
    var req = new XMLHttpRequest();
    req.open(method, url, true);
    if (body !== null) {
      req.setRequestHeader('Content-Type', 'application/json');
    }
    req.onreadystatechange = function () {
      if (req.readyState !== 4) return;
      var parsed = null;
      try {
        parsed = req.responseText ? JSON.parse(req.responseText) : null;
      } catch (e) {}
      cb(req.status, parsed);
    };
    req.send(body !== null ? JSON.stringify(body) : null);
  }

  function setMessage(text, isErr) {
    var html = text ? '<div class="' + (isErr ? 'err' : 'ok') + '">' + escapeHtml(text) + '</div>' : '';
    byId('msgBox').innerHTML = html;
    var actBox = byId('actionMsgBox');
    if (actBox) {
      actBox.innerHTML = html;
    }
  }

  function populateSelect(el, items, fallbackLabel, fallbackVal) {
    var prev = el.value;
    el.innerHTML = '';
    if (!items || items.length === 0) {
      var o = document.createElement('option');
      o.value = fallbackVal;
      o.text = fallbackLabel;
      el.appendChild(o);
      return;
    }
    for (var i = 0; i < items.length; i++) {
      var opt = document.createElement('option');
      opt.value = items[i].value;
      opt.text = items[i].label;
      el.appendChild(opt);
    }
    if (prev) {
      for (var j = 0; j < el.options.length; j++) {
        if (el.options[j].value === prev) {
          el.value = prev;
          break;
        }
      }
    }
  }

  function rebuildDeviceSelects(forceReset) {
    var caps = cachedCaps;
    var bdev = cachedBrowserDevices;
    var eng = byId('engineSelect').value;

    if (forceReset) {
      byId('videoSelect').value = '';
      byId('audioSelect').value = '';
    }

    if (eng === 'browser-stream') {
      byId('videoLabel').innerHTML = 'Browser Video Capture Device';
      byId('audioLabel').innerHTML = 'Browser Audio Capture Device';
      var bVids = [];
      var bv = (bdev && bdev.videoDevices) ? bdev.videoDevices : [];
      for (var i = 0; i < bv.length; i++) {
        bVids.push({ value: bv[i].deviceId, label: bv[i].label || ('Camera ' + (i + 1)) });
      }
      populateSelect(byId('videoSelect'), bVids, 'Default Browser Video Device', '');

      var bAuds = [{ value: '', label: 'Default / Silent Browser Audio' }];
      var ba = (bdev && bdev.audioDevices) ? bdev.audioDevices : [];
      for (var j = 0; j < ba.length; j++) {
        bAuds.push({ value: ba[j].deviceId, label: ba[j].label || ('Audio Input ' + (j + 1)) });
      }
      populateSelect(byId('audioSelect'), bAuds, 'Default / Silent Browser Audio', '');
      return;
    }

    byId('videoLabel').innerHTML = 'Direct Video Capture Device';
    byId('audioLabel').innerHTML = 'Direct Audio Capture Device';

    var vids = [];
    var lv = (caps && caps.linuxVideoDevices) ? caps.linuxVideoDevices : [];
    for (var v = 0; v < lv.length; v++) {
      vids.push({ value: lv[v].device, label: lv[v].name + ' (' + lv[v].device + ')' });
    }
    var fallbackVid = (caps && caps.hostOs === 'darwin') ? '0' : '/dev/video0';
    var fallbackVidLbl = (caps && caps.hostOs === 'darwin') ? '0 (Default Camera)' : '/dev/video0';
    populateSelect(byId('videoSelect'), vids, fallbackVidLbl, fallbackVid);

    var auds = [{ value: '', label: 'No Audio / Silent' }];
    var la = (caps && caps.linuxAudioDevices) ? caps.linuxAudioDevices : [];
    for (var a = 0; a < la.length; a++) {
      var au = la[a];
      auds.push({ value: au.backend + '|' + au.id, label: au.label });
    }
    populateSelect(byId('audioSelect'), auds, 'No Audio / Silent', '');
    if (!forceReset && !byId('audioSelect').value && la.length > 0) {
      byId('audioSelect').value = la[0].backend + '|' + la[0].id;
    }
  }

  window.onEngineChanged = function () {
    rebuildDeviceSelects(true);
  };

  window.updateActionLabels = function () {
    var drive = byId('driveSelect').value;
    var isPre = false;
    for (var i = 0; i < preFormattedDrives.length; i++) {
      if (preFormattedDrives[i] === drive) { isPre = true; break; }
    }
    var delay = parseInt(byId('delaySelect').value, 10) || 0;
    var fBtn = byId('formatBtn');
    var sBtn = byId('startBtn');
    fBtn.innerHTML = isPre ? 'Formatted (Re-format)' : 'Format Now';
    fBtn.className = isPre ? 'btn btn-green' : 'btn';
    if (delay > 0) {
      sBtn.innerHTML = 'Schedule Recording (+' + delay + ' min)';
    } else {
      sBtn.innerHTML = isPre ? 'Record & Burn' : 'Format DVD-RW, Record & Burn';
    }
  };

  byId('delaySelect').onchange = window.updateActionLabels;

  function makeCapsKey(caps, bdev) {
    var parts = [];
    if (caps) {
      parts.push(caps.hostOs || '');
      var dr = caps.opticalDrives || [];
      for (var i = 0; i < dr.length; i++) parts.push('d:' + dr[i].device);
      var lv = caps.linuxVideoDevices || [];
      for (var v = 0; v < lv.length; v++) parts.push('v:' + lv[v].device);
      var la = caps.linuxAudioDevices || [];
      for (var a = 0; a < la.length; a++) parts.push('a:' + la[a].backend + ':' + la[a].id);
    }
    if (bdev) {
      parts.push('b:' + (bdev.updatedAt || ''));
    }
    return parts.join(';');
  }

  function renderSchedules(list) {
    var el = byId('scheduleList');
    if (!list || list.length === 0) {
      el.innerHTML = 'No scheduled recordings queued.';
      return;
    }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var when = new Date(item.scheduledAt).toLocaleTimeString();
      var p = item.payload || {};
      var vidDesc = p.captureEngine === 'browser-stream'
        ? (p.browserVideoDeviceId || 'Default Browser Video')
        : (p.linuxVideoDevice || 'Default Video');
      var audDesc = p.captureEngine === 'browser-stream'
        ? (p.browserAudioDeviceId || 'Default Browser Audio')
        : (p.linuxAudioDevice ? ((p.linuxAudioBackend || 'pulse') + ':' + p.linuxAudioDevice) : 'Silent');
      html += '<div class="sched-item">' +
        '<div><strong>' + escapeHtml(p.volumeLabel || 'DVD') + '</strong> (' + escapeHtml((item.status || '').toUpperCase()) + ') at ' + escapeHtml(when) + '</div>' +
        '<div>Drive: ' + escapeHtml(p.drive || '') + ' · ' + Math.round((p.durationSeconds || 7200) / 60) + 'm · ' + (p.videoBitrateKbps || 2500) + 'k</div>' +
        '<div>Video: ' + escapeHtml(vidDesc) + ' · Audio: ' + escapeHtml(audDesc) + '</div>';
      if (item.status === 'pending') {
        html += '<div style="margin-top:4px;"><button class="btn" type="button" onclick="cancelSchedule(\\'' + escapeHtml(item.id) + '\\')">Cancel</button></div>';
      }
      html += '</div>';
    }
    el.innerHTML = html;
  }

  function applyState(st, caps, schedules, bdev) {
    cachedCaps = caps || cachedCaps;
    cachedBrowserDevices = bdev || cachedBrowserDevices;

    if (caps) {
      byId('hostLabel').innerHTML = escapeHtml(caps.hostname || 'DeckWrite') + ' (' + escapeHtml(caps.hostOs || 'linux') + ') · UPnP Remote';
      if (!engineAutoPicked) {
        engineAutoPicked = true;
        var hasDirect = (caps.linuxVideoDevices && caps.linuxVideoDevices.length > 0);
        var hasBrowser = (cachedBrowserDevices && cachedBrowserDevices.videoDevices && cachedBrowserDevices.videoDevices.length > 0);
        if (!hasDirect && hasBrowser) {
          byId('engineSelect').value = 'browser-stream';
        } else if (!hasDirect && st && st.captureEngine === 'browser-stream') {
          byId('engineSelect').value = 'browser-stream';
        }
      }
      var nextKey = makeCapsKey(caps, cachedBrowserDevices);
      if (nextKey !== lastCapsKey) {
        lastCapsKey = nextKey;
        var drives = [];
        for (var i = 0; i < (caps.opticalDrives || []).length; i++) {
          var d = caps.opticalDrives[i];
          drives.push({ value: d.device, label: d.device + ' - ' + d.model });
        }
        populateSelect(
          byId('driveSelect'),
          drives,
          caps.hostOs === 'win32' ? 'D: (Default)' : (caps.hostOs === 'darwin' ? 'drutil:1' : '/dev/sr0'),
          caps.hostOs === 'win32' ? 'D:' : (caps.hostOs === 'darwin' ? 'drutil:1' : '/dev/sr0')
        );
        rebuildDeviceSelects(false);
      }
    }

    if (st) {
      preFormattedDrives = st.preFormattedDrives || [];
      var badge = byId('phaseBadge');
      badge.innerHTML = escapeHtml((st.phase || 'idle').toUpperCase());
      badge.className = 'phase-badge' +
        (st.phase === 'recording' ? ' phase-recording' :
         st.phase === 'burning' ? ' phase-burning' :
         st.phase === 'completed' ? ' phase-completed' : '');

      byId('clockText').innerHTML = fmtClock(st.elapsedSeconds) + ' / ' + fmtClock(st.durationSeconds);

      var info = 'MPEG-2 ' + (st.videoBitrateKbps || 2500) + 'k · AC-3 ' + (st.audioBitrateKbps || 96) + 'k';
      if (st.phase === 'burning' && st.burnProgressPct !== null) {
        info += ' · Burn ' + st.burnProgressPct.toFixed(1) + '%';
      } else if (st.phase === 'authoring' && st.authorProgressPct !== null) {
        info += ' · Author ' + st.authorProgressPct + '%';
      } else if (st.phase === 'recording') {
        info += ' · MPG ' + ((st.tempMpgBytes || 0) / (1024 * 1024)).toFixed(1) + ' MB';
      }
      if (st.errorMessage) {
        setMessage(st.errorMessage, true);
      }
      byId('detailText').innerHTML = info;

      var busy = (st.phase === 'formatting' || st.phase === 'recording' || st.phase === 'authoring' || st.phase === 'burning' || st.phase === 'cleaning');
      byId('activeActions').style.display = busy ? 'block' : 'none';
    }

    if (schedules) {
      renderSchedules(schedules);
    }

    window.updateActionLabels();
  }

  function poll() {
    xhrJson('GET', '/api/remote/info', null, function (code, data) {
      if (code === 200 && data) {
        applyState(data.jobState, data.capabilities, data.schedules, data.browserDevices);
      }
    });
  }

  function stopWebAudioPcm() {
    if (pcmAbortCtrl) {
      try { pcmAbortCtrl.abort(); } catch (e) {}
      pcmAbortCtrl = null;
    }
    if (pcmCtx) {
      try { pcmCtx.close(); } catch (e2) {}
      pcmCtx = null;
    }
    pcmNextTime = 0;
  }

  function startWebAudioPcm() {
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    pcmCtx = new AudioCtx();
    if (pcmCtx.state === 'suspended') {
      try { pcmCtx.resume(); } catch (e) {}
    }
    pcmNextTime = 0;
    pcmAbortCtrl = typeof window.AbortController === 'function' ? new window.AbortController() : null;
    var fetchOpts = pcmAbortCtrl ? { signal: pcmAbortCtrl.signal, cache: 'no-store' } : { cache: 'no-store' };
    var carry = -1;

    window.fetch('/api/remote/preview.pcm?t=' + (new Date().getTime()), fetchOpts).then(function (resp) {
      if (!resp.ok || !resp.body || !resp.body.getReader) {
        throw new Error('HTTP ' + resp.status);
      }
      var reader = resp.body.getReader();
      function pump() {
        if (!audioPlaying || !pcmCtx) return;
        reader.read().then(function (res) {
          if (res.done || !audioPlaying || !pcmCtx) return;
          var chunk = res.value;
          if (chunk && chunk.length > 0) {
            var bytes = chunk;
            if (carry >= 0) {
              var merged = new Uint8Array(chunk.length + 1);
              merged[0] = carry;
              merged.set(chunk, 1);
              bytes = merged;
              carry = -1;
            }
            var usable = bytes.length & ~1;
            if (bytes.length > usable) {
              carry = bytes[usable];
            }
            var samples = usable >> 1;
            if (samples > 0) {
              var buf = pcmCtx.createBuffer(1, samples, 22050);
              var ch = buf.getChannelData(0);
              for (var i = 0; i < samples; i++) {
                var lo = bytes[i * 2];
                var hi = bytes[i * 2 + 1];
                var val = (hi << 8) | lo;
                if (val >= 0x8000) val -= 0x10000;
                ch[i] = val / 32768.0;
              }
              var now = pcmCtx.currentTime;
              if (pcmNextTime < now || pcmNextTime > now + 0.8) {
                pcmNextTime = now + 0.06;
              }
              var src = pcmCtx.createBufferSource();
              src.buffer = buf;
              src.connect(pcmCtx.destination);
              src.start(pcmNextTime);
              pcmNextTime += buf.duration;
            }
          }
          pump();
        }).catch(function () {});
      }
      pump();
    }).catch(function (err) {
      if (audioPlaying) {
        byId('previewHint').innerHTML = 'PCM audio fallback to MP3 stream (' + escapeHtml(err && err.message ? err.message : 'stream') + ').';
        stopWebAudioPcm();
        startLegacyMp3Fallback();
      }
    });
  }

  function startLegacyMp3Fallback() {
    var audEl = byId('audPreview');
    audEl.style.display = 'block';
    audEl.onerror = function () {
      if (audioPlaying) {
        byId('previewHint').innerHTML = 'Audio stream error — tap Stop &amp; Enable Audio Preview to retry.';
      }
    };
    audEl.src = '/api/remote/preview.mp3?t=' + (new Date().getTime());
    try {
      var p = audEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch(function (e) {
          byId('previewHint').innerHTML = 'Tap Play on the audio bar above (' + escapeHtml(e && e.message ? e.message : 'autoplay blocked') + ').';
        });
      }
    } catch (e) {}
  }

  window.toggleAudioPreview = function () {
    var audEl = byId('audPreview');
    var btn = byId('audToggleBtn');
    audioPlaying = !audioPlaying;
    if (audioPlaying) {
      btn.innerHTML = 'Stop Audio Preview';
      btn.className = 'btn btn-green';
      var supportsWebAudioPcm = Boolean(
        window.fetch &&
        window.ReadableStream &&
        (window.AudioContext || window.webkitAudioContext)
      );
      if (supportsWebAudioPcm) {
        audEl.style.display = 'none';
        byId('previewHint').innerHTML = 'Low-latency PCM audio active (/api/remote/preview.pcm). Tap Stop Audio Preview to mute.';
        startWebAudioPcm();
      } else {
        byId('previewHint').innerHTML = 'Audio preview active (/api/remote/preview.mp3). Tap Stop Audio Preview to mute.';
        startLegacyMp3Fallback();
      }
    } else {
      stopWebAudioPcm();
      try { audEl.pause(); } catch (e2) {}
      audEl.onerror = null;
      audEl.removeAttribute('src');
      try { audEl.load(); } catch (e3) {}
      audEl.style.display = 'none';
      btn.innerHTML = 'Enable Audio Preview';
      btn.className = 'btn btn-amber';
      byId('previewHint').innerHTML = 'Audio muted · MJPEG video active.';
    }
  };

  window.togglePreviewMode = function () {
    useSnapshotMode = !useSnapshotMode;
    if (snapshotTimer) { clearInterval(snapshotTimer); snapshotTimer = null; }
    if (useSnapshotMode) {
      byId('previewHint').innerHTML = 'Polling JPEG snapshots every 500ms (fallback for strict older WebViews).';
      snapshotTimer = setInterval(window.refreshPreviewNow, 500);
      window.refreshPreviewNow();
    } else {
      byId('previewHint').innerHTML = 'Streaming MJPEG video (compatible with Android 4.4+ and iOS 8+).';
      byId('previewImg').src = '/api/remote/preview.mjpeg?t=' + (new Date().getTime());
    }
  };

  window.refreshPreviewNow = function () {
    byId('previewImg').src = '/api/remote/preview.jpg?t=' + (new Date().getTime());
  };

  window.formatNow = function () {
    setMessage('Formatting disc in ' + byId('driveSelect').value + '...', false);
    xhrJson('POST', '/api/disc/format', {
      drive: byId('driveSelect').value,
      formatMode: 'quick'
    }, function (code, data) {
      if (code >= 200 && code < 300) {
        setMessage('Format complete! Next start runs Record & Burn directly.', false);
        poll();
      } else {
        setMessage((data && data.error) || ('Format failed (HTTP ' + code + ')'), true);
      }
    });
  };

  window.ejectNow = function () {
    setMessage('Sending eject request for ' + byId('driveSelect').value + '...', false);
    xhrJson('POST', '/api/disc/eject', { drive: byId('driveSelect').value }, function (code, data) {
      if (code >= 200 && code < 300) {
        setMessage('Disc ejected.', false);
        poll();
      } else {
        setMessage((data && data.error) || ('Eject failed (HTTP ' + code + ')'), true);
      }
    });
  };

  window.stopEarly = function () {
    setMessage('Stopping recording & authoring DVD...', false);
    xhrJson('POST', '/api/job/stop', {}, function (code, data) {
      if (code >= 200 && code < 300) {
        setMessage('Stopping recording & authoring DVD-Video.', false);
        poll();
      } else {
        setMessage((data && data.error) || ('Stop failed (HTTP ' + code + ')'), true);
      }
    });
  };

  window.abortJob = function () {
    setMessage('Aborting active job...', false);
    xhrJson('POST', '/api/job/abort', {}, function (code, data) {
      if (code >= 200 && code < 300) {
        setMessage('Abort signal sent.', false);
        poll();
      } else {
        setMessage((data && data.error) || ('Abort failed (HTTP ' + code + ')'), true);
      }
    });
  };

  window.cancelSchedule = function (id) {
    xhrJson('POST', '/api/schedule/' + encodeURIComponent(id) + '/cancel', {}, function (code, data) {
      if (code >= 200 && code < 300) {
        setMessage('Scheduled recording cancelled.', false);
        poll();
      } else {
        setMessage((data && data.error) || 'Failed to cancel schedule.', true);
      }
    });
  };

  window.submitJob = function () {
    var eng = byId('engineSelect').value;
    var vidVal = byId('videoSelect').value || '';
    var audVal = byId('audioSelect').value || '';
    var delayMins = parseInt(byId('delaySelect').value, 10) || 0;

    var payload = {
      captureEngine: eng,
      drive: byId('driveSelect').value,
      volumeLabel: byId('labelInput').value || 'DECKWRITE_DVD',
      tvStandard: byId('standardSelect').value,
      aspectRatio: '16:9',
      formatMode: 'quick',
      qualityMode: byId('qualitySelect').value,
      durationSeconds: parseInt(byId('durationSelect').value, 10) || 7200
    };

    if (eng === 'browser-stream') {
      if (vidVal) payload.browserVideoDeviceId = vidVal;
      if (audVal) payload.browserAudioDeviceId = audVal;
    } else {
      var audParts = audVal.split('|');
      payload.linuxVideoDevice = vidVal;
      payload.linuxAudioDevice = audParts[1] || undefined;
      payload.linuxAudioBackend = audParts[0] || 'pulse';
    }

    if (delayMins > 0) {
      setMessage('Queueing scheduled recording...', false);
      xhrJson('POST', '/api/schedule', { delayMinutes: delayMins, payload: payload }, function (code, data) {
        if (code >= 200 && code < 300) {
          setMessage('Recording scheduled in +' + delayMins + ' min.', false);
          poll();
        } else {
          setMessage((data && data.error) || ('Failed to schedule recording (HTTP ' + code + ').'), true);
        }
      });
    } else {
      setMessage('Starting recording job...', false);
      xhrJson('POST', '/api/job/start', payload, function (code, data) {
        if (code >= 200 && code < 300) {
          setMessage('Job started!', false);
          poll();
        } else {
          setMessage((data && data.error) || ('Failed to start job (HTTP ' + code + ').'), true);
        }
      });
    }
  };

  poll();
  setInterval(poll, 2000);
})();
</script>
</body>
</html>
`;
