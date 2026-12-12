#!/bin/bash
set -euo pipefail

# Build a flashable DeckWrite OS .img for Raspberry Pi 1 - 5 with 7" Official DSI Touchscreen drivers
# Supports:
#   --model=pi1     -> Raspberry Pi 1 (A/B/A+/B+) & Pi Zero 1st gen (ARMv6 armel, Debian 12 Bookworm)
#   --model=pi2-3   -> Raspberry Pi 2 & Pi 3 32-bit (ARMv7 armhf, Debian 13 Trixie)
#   --model=pi3-4-5 -> Raspberry Pi 3 / 4 / 5 64-bit (ARMv8 arm64, Debian 13 Trixie, default)
#
# Usage: sudo ./build-rpi-img.sh [--model=pi1|pi2-3|pi3-4-5]

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo $0 [--model=pi1|pi2-3|pi3-4-5]"
  exit 1
fi

RPI_MODEL="pi3-4-5"
for arg in "$@"; do
  case "$arg" in
    --model=pi1)
      RPI_MODEL="pi1"
      ;;
    --model=pi2-3)
      RPI_MODEL="pi2-3"
      ;;
    --model=pi3-4-5)
      RPI_MODEL="pi3-4-5"
      ;;
    --help|-h)
      echo "Usage: sudo $0 [--model=pi1|pi2-3|pi3-4-5]"
      exit 0
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEB_FILE="$(ls "$SCRIPT_DIR"/deckwrite_*_all.deb 2>/dev/null | head -n 1 || true)"

if [ -z "$DEB_FILE" ] || [ ! -f "$DEB_FILE" ]; then
  echo "Error: deckwrite_*_all.deb not found next to build-rpi-img.sh"
  exit 1
fi

apt-get update
apt-get install -y debootstrap qemu-user-static parted dosfstools e2fsprogs

DW_VERSION="${DECKWRITE_VERSION:-$(cat "$SCRIPT_DIR/VERSION" 2>/dev/null || echo 1.1.0)}"

if [ "$RPI_MODEL" = "pi1" ]; then
  DEB_ARCH="armel"
  DISTRO="bookworm"
  KERNEL_PKG="linux-image-rpi"
  BROWSER_PKG="firefox-esr"
  QEMU_BIN="/usr/bin/qemu-arm-static"
  ARM_64BIT="0"
  IMG_PATH="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-rpi1-armel.img"
elif [ "$RPI_MODEL" = "pi2-3" ]; then
  DEB_ARCH="armhf"
  DISTRO="trixie"
  KERNEL_PKG="linux-image-armmp"
  BROWSER_PKG="chromium"
  QEMU_BIN="/usr/bin/qemu-arm-static"
  ARM_64BIT="0"
  IMG_PATH="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-rpi2-3-armhf.img"
else
  DEB_ARCH="arm64"
  DISTRO="trixie"
  KERNEL_PKG="linux-image-arm64"
  BROWSER_PKG="chromium"
  QEMU_BIN="/usr/bin/qemu-aarch64-static"
  ARM_64BIT="1"
  IMG_PATH="$SCRIPT_DIR/deckwrite-os-${DW_VERSION}-rpi3-4-5-arm64.img"
fi

WORK_DIR="$SCRIPT_DIR/work-rpi-$RPI_MODEL"
MNT_DIR="$WORK_DIR/mnt"
LOOP_DEV=""

cleanup() {
  set +e
  umount -lf "$MNT_DIR/dev/pts" 2>/dev/null || true
  umount -lf "$MNT_DIR/dev" 2>/dev/null || true
  umount -lf "$MNT_DIR/proc" 2>/dev/null || true
  umount -lf "$MNT_DIR/sys" 2>/dev/null || true
  umount -lf "$MNT_DIR/boot/firmware" 2>/dev/null || true
  umount -lf "$MNT_DIR" 2>/dev/null || true
  if [ -n "$LOOP_DEV" ]; then
    losetup -d "$LOOP_DEV" 2>/dev/null || true
  fi
}
trap cleanup EXIT

rm -rf "$WORK_DIR" "$IMG_PATH"
mkdir -p "$MNT_DIR"

echo "Creating 4 GiB sparse image for $RPI_MODEL ($DEB_ARCH / $DISTRO)..."
truncate -s 4G "$IMG_PATH"
parted -s "$IMG_PATH" mklabel msdos
parted -s "$IMG_PATH" mkpart primary fat32 1MiB 513MiB
parted -s "$IMG_PATH" set 1 boot on
parted -s "$IMG_PATH" mkpart primary ext4 513MiB 100%

LOOP_DEV="$(losetup --find --show --partscan "$IMG_PATH")"
BOOT_PART="${LOOP_DEV}p1"
ROOT_PART="${LOOP_DEV}p2"

mkfs.vfat -F 32 -n DECKBOOT "$BOOT_PART"
mkfs.ext4 -F -L DECKROOT "$ROOT_PART"

mount "$ROOT_PART" "$MNT_DIR"
mkdir -p "$MNT_DIR/boot/firmware"
mount "$BOOT_PART" "$MNT_DIR/boot/firmware"

echo "Running debootstrap --arch=$DEB_ARCH $DISTRO..."
debootstrap --arch="$DEB_ARCH" --foreign "$DISTRO" "$MNT_DIR" http://deb.debian.org/debian

QEMU_TARGET="$MNT_DIR$QEMU_BIN"
if [ -f "$QEMU_BIN" ]; then
  cp "$QEMU_BIN" "$QEMU_TARGET"
fi

chroot "$MNT_DIR" /debootstrap/debootstrap --second-stage

cat > "$MNT_DIR/etc/apt/sources.list" <<EOF
deb http://deb.debian.org/debian $DISTRO main contrib non-free-firmware
deb http://deb.debian.org/debian ${DISTRO}-updates main contrib non-free-firmware
deb http://deb.debian.org/debian-security ${DISTRO}-security main contrib non-free-firmware
EOF

echo "deckwrite-pi" > "$MNT_DIR/etc/hostname"

BOOT_UUID="$(blkid -s UUID -o value "$BOOT_PART")"
ROOT_UUID="$(blkid -s UUID -o value "$ROOT_PART")"

cat > "$MNT_DIR/etc/fstab" <<EOF
UUID=$ROOT_UUID  /               ext4  defaults,noatime  0  1
UUID=$BOOT_UUID  /boot/firmware  vfat  defaults          0  2
EOF

mount --bind /dev "$MNT_DIR/dev"
mount --bind /dev/pts "$MNT_DIR/dev/pts"
mount -t proc proc "$MNT_DIR/proc"
mount -t sysfs sysfs "$MNT_DIR/sys"

cp "$DEB_FILE" "$MNT_DIR/tmp/deckwrite.deb"
cp "$SCRIPT_DIR/common/deckwrite-appliance.service" "$MNT_DIR/etc/systemd/system/deckwrite.service"
cp "$SCRIPT_DIR/common/deckwrite-kiosk.sh" "$MNT_DIR/usr/local/bin/deckwrite-kiosk-session"
chmod 0755 "$MNT_DIR/usr/local/bin/deckwrite-kiosk-session"

mkdir -p "$MNT_DIR/etc/firefox-esr" "$MNT_DIR/etc/modules-load.d"
cp "$SCRIPT_DIR/common/firefox-deckwrite.js" "$MNT_DIR/etc/firefox-esr/deckwrite.js"

# Auto-load Official RPi 7" DSI Touchscreen + USB capture + optical DVD kernel modules
cat > "$MNT_DIR/etc/modules-load.d/deckwrite-rpi-touch.conf" <<'EOF'
rpi_ft5406
edt_ft5406
raspberrypi_ts
uvcvideo
snd_usb_audio
sr_mod
sg
EOF

chroot "$MNT_DIR" /bin/bash -e <<CHROOT_EOF
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  $KERNEL_PKG raspi-firmware firmware-brcm80211 systemd-sysv network-manager avahi-daemon \
  xorg xserver-xorg-input-libinput openbox lightdm $BROWSER_PKG matchbox-keyboard x11-xserver-utils curl \
  pipewire-audio wireplumber pulseaudio-utils alsa-utils v4l-utils \
  nodejs ffmpeg dvdauthor dvd+rw-tools genisoimage eject sudo

dpkg -i /tmp/deckwrite.deb || apt-get install -f -y
rm -f /tmp/deckwrite.deb

if ! id deckwrite >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G cdrom,video,audio,render,plugdev,input,sudo deckwrite
  echo "deckwrite:deckwrite" | chpasswd
fi

mkdir -p /usr/share/xsessions /etc/lightdm/lightdm.conf.d
cat > /usr/share/xsessions/deckwrite-kiosk.desktop <<'XEOF'
[Desktop Entry]
Name=DeckWrite Kiosk
Comment=DeckWrite Real-Time DVD Recorder Appliance
Exec=/usr/local/bin/deckwrite-kiosk-session
Type=Application
XEOF

cat > /etc/lightdm/lightdm.conf.d/50-deckwrite-autologin.conf <<'LEOF'
[Seat:*]
autologin-user=deckwrite
autologin-user-timeout=0
user-session=deckwrite-kiosk
LEOF

systemctl enable deckwrite.service
systemctl enable lightdm.service
systemctl enable NetworkManager.service
systemctl enable avahi-daemon.service
apt-get clean
CHROOT_EOF

# Configure Raspberry Pi firmware: 7" Official DSI Touchscreen + HDMI audio + USB capture power
cat > "$MNT_DIR/boot/firmware/config.txt" <<EOF
arm_64bit=$ARM_64BIT
display_auto_detect=1
ignore_lcd=0
dtoverlay=vc4-kms-v3d
dtoverlay=rpi-ft5406
dtoverlay=edt-ft5406
hdmi_drive=2
max_usb_current=1
# Uncomment below if Official 7" DSI screen is mounted upside-down in a stand:
# lcd_rotate=2
EOF

echo "console=serial0,115200 console=tty1 root=UUID=$ROOT_UUID rootfstype=ext4 fsck.repair=yes rootwait quiet" > "$MNT_DIR/boot/firmware/cmdline.txt"

rm -f "$QEMU_TARGET"

echo ""
echo "DeckWrite OS Raspberry Pi ($RPI_MODEL) image with 7-inch DSI touchscreen drivers ready:"
echo "  $IMG_PATH"
echo "Flash to microSD / USB SSD with Raspberry Pi Imager or:"
echo "  sudo dd if=$IMG_PATH of=/dev/sdX bs=4M status=progress oflag=sync"
