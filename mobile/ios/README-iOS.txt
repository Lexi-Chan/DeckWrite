DeckWrite Remote for iOS (iOS 8.0 minimum – iOS 27 maximum)
==========================================================

Architecture & Compatibility
----------------------------
- Language: Pure Objective-C (ARC) + UIKit + Foundation (zero Swift runtime ABI issues)
- Deployment Target: IPHONEOS_DEPLOYMENT_TARGET = 8.0
- Forward-compatible up to iOS 27 with @available runtime checks and NSLocalNetworkUsageDescription
- Discovery: BSD UDP multicast UPnP SSDP (239.255.255.250:1900) + /24 LAN HTTP probe
- Live Preview: Direct NSURLSessionDataDelegate JPEG/MJPEG frame parser (/api/remote/preview.mjpeg)
- Remote Control: UPnP SOAP (/upnp/control) + HTTP Schedule API (/api/schedule)

Build & Install via Xcode
-------------------------
1. Open `DeckWriteRemote.xcodeproj` in Xcode on macOS.
2. Select your Apple Developer Team in Signing & Capabilities.
3. Choose your connected iPhone/iPad (iOS 8.0 through iOS 27) and click Run.

Instant No-Install Option (iOS 8 Safari)
----------------------------------------
On any iPhone/iPad running iOS 8+, open Safari directly to:
  http://<computer-ip>:3000/remote
