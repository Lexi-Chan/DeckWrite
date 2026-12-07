import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Monitor,
  Smartphone,
} from 'lucide-react';

type OsTarget =
  | 'pc-iso'
  | 'legacy-xp-i386'
  | 'legacy-win7-amd64'
  | 'rpi-1-3'
  | 'rpi-3-5'
  | 'convert';

interface KitInfo {
  available: boolean;
  filename: string;
  sizeBytes: number;
  sha256: string | null;
}

interface NetworkInfo {
  hostname: string;
  mdnsUrl: string;
  urls: string[];
}

export const DeckWriteOsView: React.FC = () => {
  const [target, setTarget] = useState<OsTarget>('legacy-xp-i386');
  const [kitInfo, setKitInfo] = useState<KitInfo | null>(null);
  const [netInfo, setNetInfo] = useState<NetworkInfo | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch('/api/os/kit/info').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/os/network').then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([kit, net]) => {
        if (!active) return;
        if (kit) setKitInfo(kit as KitInfo);
        if (net) setNetInfo(net as NetworkInfo);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const copyCommand = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  const kitFilename = kitInfo?.filename || 'deckwrite-os-kit-1.0.2.tar.gz';

  const commandBlocks: Record<
    OsTarget,
    { title: string; subtitle: string; steps: string; notes: string[] }
  > = {
    'legacy-xp-i386': {
      title: 'Legacy PC 32-bit x86 (Windows XP Era · Pentium 4 / Pentium M / Athlon XP / Atom)',
      subtitle:
        'Builds deckwrite-os-1.0.2-legacy-xp-i386.iso using Debian 12 Bookworm 686-pae kernel, legacy Xorg VESA/Intel/Radeon/Nouveau drivers, and Firefox ESR kiosk.',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `sudo ./build-legacy-pc-iso.sh --arch=i386`,
        `# Flash to USB drive or burn to bootable CD/DVD:`,
        `sudo dd if=deckwrite-os-1.0.2-legacy-xp-i386.iso of=/dev/sdX bs=4M status=progress oflag=sync`,
      ].join('\n'),
      notes: [
        'Uses Debian 12 Bookworm (final Debian release with native 32-bit 686-pae kernel) + Legacy BIOS MBR bootloader.',
        'Pre-configures Firefox ESR kiosk with automatic capture card permissions and autoplay enabled.',
        'Select "Legacy Fast CPU" under Timer & Disc Encoding for real-time 2500 kbps MPEG-2 recording on older Pentium/Atom chips.',
      ],
    },
    'legacy-win7-amd64': {
      title: 'Legacy PC 64-bit BIOS (Vista / Windows 7 Era · Core 2 Duo / Athlon 64 X2 / Core i3-i5)',
      subtitle:
        'Builds deckwrite-os-1.0.2-legacy-win7-amd64.iso with Legacy BIOS MBR GRUB, legacy GPU drivers (Intel/Radeon/Nouveau/VESA), and Chromium kiosk.',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `sudo ./build-legacy-pc-iso.sh --arch=amd64`,
        `# Flash to USB drive:`,
        `sudo dd if=deckwrite-os-1.0.2-legacy-win7-amd64.iso of=/dev/sdX bs=4M status=progress oflag=sync`,
      ].join('\n'),
      notes: [
        'Boots cleanly on older non-UEFI Legacy BIOS motherboards via grub-pc.',
        'Includes both Live mode and Debian text installer to install permanently onto old SATA/IDE drives.',
        'Pre-configures cdrom, video, audio, and plugdev permissions for internal SATA/IDE or USB DVD-RW writers.',
      ],
    },
    'pc-iso': {
      title: 'Modern PC Live & Installable ISO (amd64 BIOS + UEFI)',
      subtitle:
        'Builds deckwrite-os-1.0.2-amd64.iso using Debian 13 live-build. Boot from USB to run Live or install permanently.',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `sudo ./build-pc-iso.sh`,
        `# Flash to USB drive:`,
        `sudo dd if=deckwrite-os-1.0.2-amd64.iso of=/dev/sdX bs=4M status=progress oflag=sync`,
      ].join('\n'),
      notes: [
        'Boots directly into full-screen DeckWrite TV Kiosk (autologin user deckwrite, password deckwrite).',
        'Disables DPMS screen blanking so live FiOS/capture preview stays awake during 2-hour+ recordings.',
      ],
    },
    'rpi-1-3': {
      title: 'Old Raspberry Pi 1 / Zero / 2 / 3 (32-bit + Official 7" DSI Touchscreen Drivers)',
      subtitle:
        'Builds flashable 32-bit ARM images with rpi-ft5406 & edt-ft5406 capacitive DSI touch drivers, matchbox-keyboard, and libinput.',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `# For Raspberry Pi 1 (A/B/A+/B+) & Pi Zero 1st gen (ARMv6 armel):`,
        `sudo ./build-rpi-img.sh --model=pi1`,
        `# For Raspberry Pi 2 & Pi 3 32-bit (ARMv7 armhf, recommended for 1 GB RAM):`,
        `sudo ./build-rpi-img.sh --model=pi2-3`,
      ].join('\n'),
      notes: [
        'Includes Raspberry Pi Official 7" DSI Touchscreen drivers (display_auto_detect=1, vc4-kms-v3d, rpi-ft5406, edt-ft5406, xserver-xorg-input-libinput, matchbox-keyboard).',
        'Use an AC-powered USB hub or externally powered USB DVD-RW enclosure on older Pis so the optical burner never browns out.',
        'Select "Legacy Fast CPU" in DeckWrite when recording real-time 2500 kbps MPEG-2 on Pi 1–3.',
      ],
    },
    'rpi-3-5': {
      title: 'Raspberry Pi 3 / 4 / 5 64-bit (arm64 + Official 7" DSI Touchscreen Drivers)',
      subtitle:
        'Builds deckwrite-os-1.0.2-rpi3-4-5-arm64.img ready for Raspberry Pi Imager or dd onto microSD or USB SSD.',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `sudo ./build-rpi-img.sh --model=pi3-4-5`,
        `# Flash to microSD / USB SSD:`,
        `sudo dd if=deckwrite-os-1.0.2-rpi3-4-5-arm64.img of=/dev/sdX bs=4M status=progress oflag=sync`,
      ].join('\n'),
      notes: [
        'Includes Official 7" DSI Touchscreen drivers (rpi-ft5406, edt-ft5406, vc4-kms-v3d) + HDMI audio (hdmi_drive=2) + max_usb_current=1.',
        'Launches Chromium kiosk with --touch-events=enabled and --use-fake-ui-for-media-stream for instant capture card access.',
      ],
    },
    convert: {
      title: 'Convert Existing Debian 12/13 or Raspberry Pi OS Install',
      subtitle:
        'Already installed minimal Debian or Raspberry Pi OS? Convert it in place into a dedicated boot-to-recorder appliance (auto-enables 7" DSI Touchscreen on Pi).',
      steps: [
        `tar -xzf ${kitFilename}`,
        `cd deckwrite-os-kit-1.0.2`,
        `chmod +x *.sh common/*.sh`,
        `sudo ./convert-debian-to-deckwrite-os.sh`,
        `sudo reboot`,
      ].join('\n'),
      notes: [
        'Detects Raspberry Pi hardware automatically (or pass --rpi-touch) and writes 7" DSI Touchscreen overlays to config.txt.',
        'Installs the bundled deckwrite_1.0.2_all.deb alongside Xorg, Openbox, LightDM autologin, kiosk browser, and Avahi mDNS.',
        'Starts deckwrite.service automatically at boot on port 3000 with full LAN remote control.',
      ],
    },
  };

  const activeSpec = commandBlocks[target];

  return (
    <div className="space-y-6">
      {/* OS Builder Kit Download Banner */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 max-w-3xl">
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white">
              Universal DeckWrite OS Appliance Builder
            </h2>
            <p className="text-sm text-slate-300 mt-1">
              Turn legacy XP/Win7-era PCs (32-bit i386 or 64-bit BIOS), modern PCs, or Raspberry Pi 1–5 (with Official 7&quot; DSI Touchscreen drivers) into a standalone DVD recorder appliance.
            </p>
            {kitInfo?.available && (
              <p className="text-xs font-mono text-slate-400 mt-2 tabular-nums">
                {kitInfo.filename} · {(kitInfo.sizeBytes / 1024).toFixed(1)} KB · Includes deckwrite_1.0.2_all.deb, legacy/modern PC ISO builders, RPi 1–5 + 7&quot; touch builders, and converter
              </p>
            )}
          </div>

          {kitInfo?.available ? (
            <a
              href="/api/os/kit"
              download={kitInfo.filename}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              Download OS Builder Kit
            </a>
          ) : (
            <span className="text-xs font-mono text-amber-300">
              Run npm run build:deb to generate OS Builder Kit
            </span>
          )}
        </div>
      </section>

      {/* Target Architecture Selector & Build Instructions */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 bg-[#0b0d10] border border-white/10 rounded-lg p-1">
            <button
              type="button"
              onClick={() => setTarget('legacy-xp-i386')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'legacy-xp-i386'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              XP Era PC (32-bit i386)
            </button>
            <button
              type="button"
              onClick={() => setTarget('legacy-win7-amd64')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'legacy-win7-amd64'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Win7 Era PC (64-bit BIOS)
            </button>
            <button
              type="button"
              onClick={() => setTarget('pc-iso')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'pc-iso'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Modern PC (UEFI)
            </button>
            <button
              type="button"
              onClick={() => setTarget('rpi-1-3')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'rpi-1-3'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              RPi 1–3 + 7&quot; Touch
            </button>
            <button
              type="button"
              onClick={() => setTarget('rpi-3-5')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'rpi-3-5'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              RPi 3–5 + 7&quot; Touch
            </button>
            <button
              type="button"
              onClick={() => setTarget('convert')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                target === 'convert'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              Convert Existing
            </button>
          </div>

          <button
            type="button"
            onClick={() => copyCommand(target, activeSpec.steps)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {copiedId === target ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedId === target ? 'Copied Commands' : 'Copy Commands'}
          </button>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-white">{activeSpec.title}</h3>
          <p className="text-xs text-slate-400 mt-1">{activeSpec.subtitle}</p>
        </div>

        <pre className="bg-[#080a0d] border border-white/10 rounded-lg p-4 text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
          {activeSpec.steps}
        </pre>

        <ul className="space-y-1.5 text-xs text-slate-300 list-disc pl-5">
          {activeSpec.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </section>

      {/* Live LAN Appliance Access */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
        <div className="flex items-center gap-2 mb-2">
          <Globe className="w-4 h-4 text-slate-300" />
          <h3 className="text-sm font-semibold text-white">
            Appliance Remote Control Endpoints (This Host)
          </h3>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          When running DeckWrite OS hooked to your TV and FiOS box, you can also open these URLs from a phone or laptop on the same local network to schedule recordings or check disc burn progress.
        </p>

        <div className="flex flex-wrap gap-2">
          {netInfo ? (
            <>
              <div className="bg-[#0b0d10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-white">
                {netInfo.mdnsUrl}
              </div>
              {netInfo.urls.map((u) => (
                <div
                  key={u}
                  className="bg-[#0b0d10] border border-white/10 rounded-lg px-3 py-2 text-xs font-mono text-emerald-300"
                >
                  {u}
                </div>
              ))}
            </>
          ) : (
            <span className="text-xs font-mono text-slate-500">
              Detecting network interfaces...
            </span>
          )}
        </div>
      </section>
    </div>
  );
};
