import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpnpStatus } from '../src/types/recorder';

const SSDP_MULTICAST_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const DEVICE_TYPE = 'urn:deckwrite-io:device:DvdRecorder:1';
const SERVICE_TYPE = 'urn:deckwrite-io:service:RecorderControl:1';
const SERVICE_ID = 'urn:deckwrite-io:serviceId:RecorderControl';

function escapeXml(val: string): string {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function ipToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p) & 0xff);
  if (parts.length !== 4) return 0;
  return (
    ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
  );
}

export function listLanIpv4Addresses(): Array<{
  address: string;
  netmask: string;
}> {
  const all: Array<{ address: string; netmask: string }> = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        all.push({
          address: info.address,
          netmask: info.netmask || '255.255.255.0',
        });
      }
    }
  }
  const nonLinkLocal = all.filter((n) => !n.address.startsWith('169.254.'));
  const pool = nonLinkLocal.length > 0 ? nonLinkLocal : all;
  const isRfc1918 = (ip: string) =>
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  return pool.sort((a, b) => Number(isRfc1918(b.address)) - Number(isRfc1918(a.address)));
}

export function pickInterfaceIpForPeer(peerIp?: string): string {
  const nics = listLanIpv4Addresses();
  if (nics.length === 0) return '127.0.0.1';
  if (peerIp) {
    const peerInt = ipToInt(peerIp);
    for (const nic of nics) {
      const nicInt = ipToInt(nic.address);
      const maskInt = ipToInt(nic.netmask);
      if ((peerInt & maskInt) === (nicInt & maskInt)) {
        return nic.address;
      }
    }
  }
  return nics[0].address;
}

export class UpnpService {
  private socket: dgram.Socket | null = null;
  private notifyTimer: NodeJS.Timeout | null = null;
  private enabled = true;
  private listening = false;
  private udn: string;
  private friendlyName: string;
  private httpPort: number;
  private mSearchCount = 0;
  private notifyCount = 0;
  private lastError: string | null = null;
  private getActiveViewerCount: () => number;

  constructor(
    httpPort: number,
    getActiveViewerCount: () => number = () => 0
  ) {
    this.httpPort = httpPort;
    this.getActiveViewerCount = getActiveViewerCount;
    this.udn = this.loadOrCreateUdn();
    this.friendlyName = `DeckWrite (${os.hostname()})`;
  }

  private loadOrCreateUdn(): string {
    try {
      const dir = path.join(os.homedir(), '.deckwrite');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'upnp-udn.txt');
      if (fs.existsSync(file)) {
        const existing = fs.readFileSync(file, 'utf8').trim();
        if (/^uuid:[a-f0-9-]{16,64}$/i.test(existing)) {
          return existing;
        }
      }
      const created = `uuid:${randomUUID()}`;
      fs.writeFileSync(file, created, 'utf8');
      return created;
    } catch {
      return `uuid:${randomUUID()}`;
    }
  }

  public start(): void {
    if (!this.enabled || this.socket) return;
    this.lastError = null;

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', (err) => {
        this.listening = false;
        this.lastError = `SSDP UDP error (HTTP remote still active): ${err.message}`;
        try {
          sock.close();
        } catch {
          // ignore
        }
        if (this.socket === sock) {
          this.socket = null;
        }
      });

      sock.on('message', (msg, rinfo) => {
        this.handleUdpPacket(msg.toString('utf8'), rinfo);
      });

      sock.bind(SSDP_PORT, () => {
        try {
          sock.setBroadcast(true);
          sock.setMulticastTTL(4);
          sock.addMembership(SSDP_MULTICAST_ADDR);
          this.listening = true;
          this.lastError = null;
          this.sendAliveNotifications();
          this.notifyTimer = setInterval(() => {
            this.sendAliveNotifications();
          }, 45_000);
        } catch (err) {
          this.listening = false;
          this.lastError =
            err instanceof Error
              ? `SSDP multicast setup error (manual IP still works): ${err.message}`
              : 'SSDP multicast setup failed.';
        }
      });
    } catch (err) {
      this.listening = false;
      this.socket = null;
      this.lastError =
        err instanceof Error
          ? `Unable to start SSDP responder: ${err.message}`
          : 'Unable to start SSDP responder.';
    }
  }

  public stop(): void {
    if (this.notifyTimer) {
      clearInterval(this.notifyTimer);
      this.notifyTimer = null;
    }
    if (this.socket) {
      try {
        this.sendByeByeNotifications();
      } catch {
        // ignore
      }
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.listening = false;
  }

  public setConfig(opts: { enabled?: boolean; friendlyName?: string }): UpnpStatus {
    if (typeof opts.friendlyName === 'string' && opts.friendlyName.trim()) {
      this.friendlyName = opts.friendlyName.trim().slice(0, 64);
    }
    if (typeof opts.enabled === 'boolean') {
      this.enabled = opts.enabled;
      if (this.enabled) {
        this.start();
      } else {
        this.stop();
      }
    }
    return this.getStatus();
  }

  public getStatus(): UpnpStatus {
    const primaryIp = pickInterfaceIpForPeer();
    const nics = listLanIpv4Addresses();
    const lanUrls = nics.map((n) => `http://${n.address}:${this.httpPort}`);
    return {
      enabled: this.enabled,
      listening: this.listening,
      udn: this.udn,
      friendlyName: this.friendlyName,
      httpPort: this.httpPort,
      ssdpAddress: SSDP_MULTICAST_ADDR,
      ssdpPort: SSDP_PORT,
      deviceXmlUrl: `http://${primaryIp}:${this.httpPort}/upnp/device.xml`,
      remoteWebUrl: `http://${primaryIp}:${this.httpPort}/remote`,
      previewMjpegUrl: `http://${primaryIp}:${this.httpPort}/api/remote/preview.mjpeg`,
      previewAudioUrl: `http://${primaryIp}:${this.httpPort}/api/remote/preview.mp3`,
      lanUrls,
      mSearchCount: this.mSearchCount,
      notifyCount: this.notifyCount,
      lastError: this.lastError,
      activeRemoteViewers: this.getActiveViewerCount(),
    };
  }

  private getAdvertisingTargets(): Array<{ nt: string; usn: string }> {
    return [
      { nt: 'upnp:rootdevice', usn: `${this.udn}::upnp:rootdevice` },
      { nt: this.udn, usn: this.udn },
      { nt: DEVICE_TYPE, usn: `${this.udn}::${DEVICE_TYPE}` },
      { nt: SERVICE_TYPE, usn: `${this.udn}::${SERVICE_TYPE}` },
    ];
  }

  private sendAliveNotifications(): void {
    if (!this.socket || !this.listening) return;
    const ip = pickInterfaceIpForPeer();
    const location = `http://${ip}:${this.httpPort}/upnp/device.xml`;
    for (const target of this.getAdvertisingTargets()) {
      const packet = [
        'NOTIFY * HTTP/1.1',
        `HOST: ${SSDP_MULTICAST_ADDR}:${SSDP_PORT}`,
        'CACHE-CONTROL: max-age=180',
        `LOCATION: ${location}`,
        `NT: ${target.nt}`,
        'NTS: ssdp:alive',
        `SERVER: ${os.platform()}/1.0 UPnP/1.1 DeckWrite/1.1.0`,
        `USN: ${target.usn}`,
        '',
        '',
      ].join('\r\n');
      try {
        this.socket.send(
          Buffer.from(packet, 'utf8'),
          SSDP_PORT,
          SSDP_MULTICAST_ADDR
        );
        this.notifyCount++;
      } catch {
        // ignore transient send errors
      }
    }
  }

  private sendByeByeNotifications(): void {
    if (!this.socket) return;
    for (const target of this.getAdvertisingTargets()) {
      const packet = [
        'NOTIFY * HTTP/1.1',
        `HOST: ${SSDP_MULTICAST_ADDR}:${SSDP_PORT}`,
        `NT: ${target.nt}`,
        'NTS: ssdp:byebye',
        `USN: ${target.usn}`,
        '',
        '',
      ].join('\r\n');
      try {
        this.socket.send(
          Buffer.from(packet, 'utf8'),
          SSDP_PORT,
          SSDP_MULTICAST_ADDR
        );
      } catch {
        // ignore
      }
    }
  }

  private handleUdpPacket(raw: string, rinfo: dgram.RemoteInfo): void {
    if (!raw.startsWith('M-SEARCH')) return;
    const stMatch = raw.match(/^ST:\s*(.+)$/im);
    const st = stMatch ? stMatch[1].trim() : 'ssdp:all';

    const matchesAll = st.toLowerCase() === 'ssdp:all';
    const matchingTargets = matchesAll
      ? this.getAdvertisingTargets()
      : this.getAdvertisingTargets().filter(
          (t) =>
            t.nt.toLowerCase() === st.toLowerCase() ||
            (st === 'urn:schemas-upnp-org:device:MediaServer:1' &&
              t.nt === DEVICE_TYPE)
        );

    if (matchingTargets.length === 0) return;
    this.mSearchCount++;

    const localIp = pickInterfaceIpForPeer(rinfo.address);
    const location = `http://${localIp}:${this.httpPort}/upnp/device.xml`;
    const dateStr = new Date().toUTCString();

    for (const target of matchingTargets) {
      const resp = [
        'HTTP/1.1 200 OK',
        'CACHE-CONTROL: max-age=180',
        `DATE: ${dateStr}`,
        'EXT:',
        `LOCATION: ${location}`,
        `SERVER: ${os.platform()}/1.0 UPnP/1.1 DeckWrite/1.1.0`,
        `ST: ${matchesAll ? target.nt : st}`,
        `USN: ${target.usn}`,
        `X-DECKWRITE-HOST: ${os.hostname()}`,
        `X-DECKWRITE-OS: ${os.platform()}`,
        `X-DECKWRITE-PORT: ${this.httpPort}`,
        '',
        '',
      ].join('\r\n');

      try {
        this.socket?.send(
          Buffer.from(resp, 'utf8'),
          rinfo.port,
          rinfo.address
        );
      } catch {
        // ignore
      }
    }
  }

  public renderDeviceDescriptionXml(hostHeader?: string): string {
    const fallbackIp = pickInterfaceIpForPeer();
    const baseHost =
      hostHeader && /^[a-zA-Z0-9.:[\]-]+$/.test(hostHeader)
        ? hostHeader
        : `${fallbackIp}:${this.httpPort}`;
    const baseUrl = `http://${baseHost}`;

    return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0" xmlns:deckwrite="urn:deckwrite-io:ns-1-0">
  <specVersion>
    <major>1</major>
    <minor>0</minor>
  </specVersion>
  <URLBase>${escapeXml(baseUrl)}</URLBase>
  <device>
    <deviceType>${DEVICE_TYPE}</deviceType>
    <friendlyName>${escapeXml(this.friendlyName)}</friendlyName>
    <manufacturer>DeckWrite</manufacturer>
    <manufacturerURL>${escapeXml(baseUrl)}</manufacturerURL>
    <modelDescription>Cross-Platform Real-Time DVD-Video Recorder</modelDescription>
    <modelName>DeckWrite Recorder</modelName>
    <modelNumber>1.1.0</modelNumber>
    <serialNumber>${escapeXml(this.udn)}</serialNumber>
    <UDN>${escapeXml(this.udn)}</UDN>
    <presentationURL>${escapeXml(`${baseUrl}/remote`)}</presentationURL>
    <deckwrite:hostOs>${escapeXml(os.platform())}</deckwrite:hostOs>
    <deckwrite:hostname>${escapeXml(os.hostname())}</deckwrite:hostname>
    <deckwrite:apiBase>${escapeXml(baseUrl)}</deckwrite:apiBase>
    <deckwrite:remoteWebUrl>${escapeXml(`${baseUrl}/remote`)}</deckwrite:remoteWebUrl>
    <deckwrite:previewMjpegPath>/api/remote/preview.mjpeg</deckwrite:previewMjpegPath>
    <deckwrite:previewJpegPath>/api/remote/preview.jpg</deckwrite:previewJpegPath>
    <deckwrite:previewAudioPath>/api/remote/preview.mp3</deckwrite:previewAudioPath>
    <deckwrite:previewPcmPath>/api/remote/preview.pcm</deckwrite:previewPcmPath>
    <deckwrite:previewHlsPath>/api/remote/roku/stream.m3u8</deckwrite:previewHlsPath>
    <serviceList>
      <service>
        <serviceType>${SERVICE_TYPE}</serviceType>
        <serviceId>${SERVICE_ID}</serviceId>
        <SCPDURL>/upnp/scpd.xml</SCPDURL>
        <controlURL>/upnp/control</controlURL>
        <eventSubURL>/upnp/events</eventSubURL>
      </service>
    </serviceList>
  </device>
</root>
`;
  }

  public renderScpdXml(): string {
    const actionXml = (
      name: string,
      args: Array<{ name: string; dir: 'in' | 'out'; varName: string }>
    ) => `    <action>
      <name>${name}</name>
      <argumentList>
${args
  .map(
    (a) => `        <argument>
          <name>${a.name}</name>
          <direction>${a.dir}</direction>
          <relatedStateVariable>${a.varName}</relatedStateVariable>
        </argument>`
  )
  .join('\n')}
      </argumentList>
    </action>`;

    return `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion>
    <major>1</major>
    <minor>0</minor>
  </specVersion>
  <actionList>
${actionXml('GetStatus', [{ name: 'StatusJson', dir: 'out', varName: 'A_ARG_TYPE_Json' }])}
${actionXml('GetCapabilities', [{ name: 'CapabilitiesJson', dir: 'out', varName: 'A_ARG_TYPE_Json' }])}
${actionXml('StartRecording', [
  { name: 'PayloadJson', dir: 'in', varName: 'A_ARG_TYPE_Json' },
  { name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' },
])}
${actionXml('ScheduleRecording', [
  { name: 'ScheduleJson', dir: 'in', varName: 'A_ARG_TYPE_Json' },
  { name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' },
])}
${actionXml('StopRecording', [{ name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' }])}
${actionXml('AbortRecording', [{ name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' }])}
${actionXml('FormatDisc', [
  { name: 'Drive', dir: 'in', varName: 'A_ARG_TYPE_String' },
  { name: 'FormatMode', dir: 'in', varName: 'A_ARG_TYPE_String' },
  { name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' },
])}
${actionXml('EjectDisc', [
  { name: 'Drive', dir: 'in', varName: 'A_ARG_TYPE_String' },
  { name: 'ResultJson', dir: 'out', varName: 'A_ARG_TYPE_Json' },
])}
  </actionList>
  <serviceStateTable>
    <stateVariable sendEvents="no">
      <name>A_ARG_TYPE_Json</name>
      <dataType>string</dataType>
    </stateVariable>
    <stateVariable sendEvents="no">
      <name>A_ARG_TYPE_String</name>
      <dataType>string</dataType>
    </stateVariable>
  </serviceStateTable>
</scpd>
`;
  }
}

export function extractSoapTag(xml: string, tagName: string): string | null {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${escaped}[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${escaped}>`, 'i');
  const m = xml.match(re);
  if (!m) return null;
  return m[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

export function buildSoapResponse(
  actionName: string,
  outputs: Record<string, string>
): string {
  const fields = Object.entries(outputs)
    .map(([k, v]) => `      <${k}>${escapeXml(v)}</${k}>`)
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${actionName}Response xmlns:u="${SERVICE_TYPE}">
${fields}
    </u:${actionName}Response>
  </s:Body>
</s:Envelope>
`;
}

export function buildSoapFault(message: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <s:Fault>
      <faultcode>s:Client</faultcode>
      <faultstring>UPnPError</faultstring>
      <detail>
        <UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
          <errorCode>501</errorCode>
          <errorDescription>${escapeXml(message)}</errorDescription>
        </UPnPError>
      </detail>
    </s:Fault>
  </s:Body>
</s:Envelope>
`;
}
