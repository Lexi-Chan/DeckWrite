DeckWrite Remote for Android (Android 4.4 KitKat API 19 – Android 16 / SDK 35)
==============================================================================

Compatibility
-------------
- Minimum SDK: API 19 (Android 4.4 KitKat)
- Compile / Target SDK: API 35 (Android 15+, forward-compatible with latest Android)
- Pure Java 8 + standard Android SDK (no heavy runtime dependencies)
- UPnP SSDP Multicast UDP 1900 discovery + /24 subnet HTTP sweep fallback
- Live capture preview via multipart/x-mixed-replace JPEG stream (/api/remote/preview.mjpeg)
- Direct UPnP SOAP control (/upnp/control) + HTTP schedule queue (/api/schedule)

Build APK Locally
-----------------
Open the `mobile/android` folder in Android Studio, OR build from CLI with Android SDK & Gradle 8.9:
  gradle :app:assembleDebug
