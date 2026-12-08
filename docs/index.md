---
layout: default
title: DeckWrite APT & Cydia / Zebra / Sileo Repo
---

<div class="dw-warning">
  <strong>Disclosure:</strong> DeckWrite is vibecoded software. Always test optical burning with rewritable <code>DVD-RW</code> / <code>DVD+RW</code> media first and report bugs on GitHub Issues.
</div>

<section class="dw-card">
  <h2>iOS Jailbreak Repository (Cydia / Zebra / Sileo)</h2>
  <p>Supports both <strong>rootful</strong> (<code>iphoneos-arm</code>, iOS 8–16) and <strong>rootless</strong> Dopamine/palera1n (<code>iphoneos-arm64</code>, iOS 15–27) setups. Add this site's root URL as your APT source:</p>

  <pre class="dw-code" id="iosRepoUrl">Loading repository URL...</pre>

  <div class="dw-btn-row">
    <a id="btnCydia" class="dw-btn dw-btn-cydia" href="#">Add to Cydia</a>
    <a id="btnZebra" class="dw-btn dw-btn-zebra" href="#">Add to Zebra</a>
    <a id="btnSileo" class="dw-btn dw-btn-sileo" href="#">Add to Sileo</a>
    <button type="button" class="dw-btn dw-btn-copy" onclick="copyText('iosRepoUrl', this)">Copy Repo URL</button>
  </div>

  <table class="dw-table">
    <thead>
      <tr>
        <th>Package</th>
        <th>Arch</th>
        <th>Compatibility</th>
        <th>Direct .deb</th>
      </tr>
    </thead>
    <tbody>
      {% for pkg in site.data.repo.iosPackages %}
      <tr>
        <td><code>{{ pkg.package }}</code> ({{ pkg.version }})</td>
        <td><span class="dw-tag">{{ pkg.architecture }}</span></td>
        <td>{{ pkg.flavor }}</td>
        <td><a href="{{ pkg.urlPath | relative_url }}">{{ pkg.filename }}</a></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
</section>

<section class="dw-card">
  <h2>Debian / Ubuntu / Raspberry Pi OS APT Repository</h2>
  <p>Run this command on Debian, Ubuntu, or Raspberry Pi OS to add the APT repository and install <code>deckwrite</code>:</p>

  {% if site.data.repo.gpgSigned %}
  <pre class="dw-code" id="debCmd">curl -fsSL https://example.github.io/deckwrite/debian/deckwrite-archive-keyring.gpg | sudo tee /usr/share/keyrings/deckwrite-archive-keyring.gpg &gt;/dev/null &amp;&amp; echo "deb [signed-by=/usr/share/keyrings/deckwrite-archive-keyring.gpg] https://example.github.io/deckwrite/debian stable main" | sudo tee /etc/apt/sources.list.d/deckwrite.list &amp;&amp; sudo apt update &amp;&amp; sudo apt install -y deckwrite</pre>
  {% else %}
  <pre class="dw-code" id="debCmd">echo "deb [trusted=yes] https://example.github.io/deckwrite/debian stable main" | sudo tee /etc/apt/sources.list.d/deckwrite.list &amp;&amp; sudo apt update &amp;&amp; sudo apt install -y deckwrite</pre>
  {% endif %}

  <div class="dw-btn-row">
    <button type="button" class="dw-btn dw-btn-copy" onclick="copyText('debCmd', this)">Copy APT Command</button>
    <a class="dw-btn" href="{{ '/debian/dists/stable/Release' | relative_url }}">View APT Release</a>
  </div>

  <p>DEB822 format (<code>/etc/apt/sources.list.d/deckwrite.sources</code> for Debian 12/13):</p>
  <pre class="dw-code" id="deb822">Types: deb
URIs: https://example.github.io/deckwrite/debian
Suites: stable
Components: main
{% if site.data.repo.gpgSigned %}Signed-By: /usr/share/keyrings/deckwrite-archive-keyring.gpg{% else %}Trusted: yes{% endif %}</pre>

  <table class="dw-table">
    <thead>
      <tr>
        <th>Package</th>
        <th>Arch</th>
        <th>Version</th>
        <th>Direct .deb</th>
      </tr>
    </thead>
    <tbody>
      {% for pkg in site.data.repo.debianPackages %}
      <tr>
        <td><code>{{ pkg.package }}</code></td>
        <td><span class="dw-tag">{{ pkg.architecture }}</span></td>
        <td>{{ pkg.version }}</td>
        <td><a href="{{ pkg.urlPath | relative_url }}">{{ pkg.filename }}</a></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
</section>

{% if site.data.repo.extraDownloads and site.data.repo.extraDownloads.size > 0 %}
<section class="dw-card">
  <h2>Mobile Sideload Builds (.ipa / .apk)</h2>
  <table class="dw-table">
    <thead>
      <tr>
        <th>Artifact</th>
        <th>Size</th>
        <th>Download</th>
      </tr>
    </thead>
    <tbody>
      {% for dl in site.data.repo.extraDownloads %}
      <tr>
        <td><code>{{ dl.filename }}</code></td>
        <td>{{ dl.size }} bytes</td>
        <td><a href="{{ dl.urlPath | relative_url }}">Download</a></td>
      </tr>
      {% endfor %}
    </tbody>
  </table>
</section>
{% endif %}

<script>
(function () {
  var base = window.location.href.split('#')[0].split('?')[0];
  base = base.replace(/\/index\.html?$/i, '/');
  if (base.charAt(base.length - 1) !== '/') {
    base = base + '/';
  }
  var baseNoSlash = base.slice(0, -1);

  var iosUrlEl = document.getElementById('iosRepoUrl');
  if (iosUrlEl) iosUrlEl.textContent = base;

  var cydia = document.getElementById('btnCydia');
  var zebra = document.getElementById('btnZebra');
  var sileo = document.getElementById('btnSileo');
  if (cydia) cydia.href = 'cydia://url/https://cydia.saurik.com/api/share#?source=' + encodeURIComponent(base);
  if (zebra) zebra.href = 'zbra://sources/add/' + base;
  if (sileo) sileo.href = 'sileo://source/' + base;

  var debBase = baseNoSlash + '/debian';
  var debCmd = document.getElementById('debCmd');
  if (debCmd) {
    debCmd.textContent = debCmd.textContent.replace(/https:\/\/example\.github\.io\/deckwrite\/debian/g, debBase);
  }
  var deb822 = document.getElementById('deb822');
  if (deb822) {
    deb822.textContent = deb822.textContent.replace(/https:\/\/example\.github\.io\/deckwrite\/debian/g, debBase);
  }
})();

function copyText(id, btn) {
  var el = document.getElementById(id);
  if (!el) return;
  var text = el.textContent || '';
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      if (btn) {
        var old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(function () { btn.textContent = old; }, 1500);
      }
    });
  } else {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }
}
</script>
