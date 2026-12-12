package io.deckwrite.remote;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.util.Xml;

import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class UpnpDiscoveryClient {

    public interface Callback {
        void onHostFound(DeckHost host);
        void onScanFinished(List<DeckHost> allHosts, String note);
    }

    private static final String SSDP_ADDR = "239.255.255.250";
    private static final int SSDP_PORT = 1900;

    public static void scanNetwork(final Context context, final Callback callback) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                final Map<String, DeckHost> discovered = Collections.synchronizedMap(new LinkedHashMap<String, DeckHost>());
                WifiManager.MulticastLock multicastLock = null;

                try {
                    WifiManager wifi = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (wifi != null) {
                        multicastLock = wifi.createMulticastLock("deckwrite_upnp_scan");
                        multicastLock.setReferenceCounted(true);
                        multicastLock.acquire();
                    }
                } catch (Throwable ignored) {
                }

                // 1. UPnP SSDP Multicast M-SEARCH scan
                try {
                    DatagramSocket socket = new DatagramSocket();
                    socket.setSoTimeout(700);
                    InetAddress group = InetAddress.getByName(SSDP_ADDR);

                    String[] searchTargets = new String[] {
                        "urn:deckwrite-io:device:DvdRecorder:1",
                        "ssdp:all"
                    };
                    for (String st : searchTargets) {
                        String query =
                            "M-SEARCH * HTTP/1.1\r\n" +
                            "HOST: 239.255.255.250:1900\r\n" +
                            "MAN: \"ssdp:discover\"\r\n" +
                            "MX: 2\r\n" +
                            "ST: " + st + "\r\n\r\n";
                        byte[] bytes = query.getBytes(StandardCharsets.UTF_8);
                        DatagramPacket packet = new DatagramPacket(bytes, bytes.length, group, SSDP_PORT);
                        socket.send(packet);
                    }

                    long endAt = System.currentTimeMillis() + 2600L;
                    byte[] rxBuf = new byte[4096];
                    Pattern locPattern = Pattern.compile("(?im)^LOCATION:\\s*(http://[^\\r\\n]+)");

                    while (System.currentTimeMillis() < endAt) {
                        try {
                            DatagramPacket rx = new DatagramPacket(rxBuf, rxBuf.length);
                            socket.receive(rx);
                            String text = new String(rx.getData(), 0, rx.getLength(), StandardCharsets.UTF_8);
                            if (text.contains("DeckWrite") || text.contains("deckwrite") || text.contains("/upnp/device.xml")) {
                                Matcher m = locPattern.matcher(text);
                                if (m.find()) {
                                    String locationUrl = m.group(1).trim();
                                    DeckHost host = fetchDeviceXml(locationUrl, "UPnP SSDP");
                                    if (host != null && !discovered.containsKey(host.baseUrl)) {
                                        discovered.put(host.baseUrl, host);
                                        callback.onHostFound(host);
                                    }
                                }
                            }
                        } catch (java.net.SocketTimeoutException timeout) {
                            // keep waiting until endAt
                        }
                    }
                    socket.close();
                } catch (Throwable ignored) {
                } finally {
                    if (multicastLock != null && multicastLock.isHeld()) {
                        try {
                            multicastLock.release();
                        } catch (Throwable ignored) {
                        }
                    }
                }

                // 2. Fallback /24 subnet HTTP sweep on port 3000 (guarantees discovery even if AP blocks UDP multicast)
                List<String> prefixes = getLocalSubnetPrefixes();
                if (!prefixes.isEmpty()) {
                    ExecutorService pool = Executors.newFixedThreadPool(24);
                    for (final String prefix : prefixes) {
                        for (int i = 1; i <= 254; i++) {
                            final String candidateUrl = "http://" + prefix + "." + i + ":3000";
                            pool.submit(new Runnable() {
                                @Override
                                public void run() {
                                    if (discovered.containsKey(candidateUrl)) return;
                                    DeckHost host = probeDirectHost(candidateUrl, "LAN Scan");
                                    if (host != null && !discovered.containsKey(host.baseUrl)) {
                                        discovered.put(host.baseUrl, host);
                                        callback.onHostFound(host);
                                    }
                                }
                            });
                        }
                    }
                    pool.shutdown();
                    try {
                        pool.awaitTermination(5, TimeUnit.SECONDS);
                    } catch (InterruptedException ignored) {
                    }
                    pool.shutdownNow();
                }

                List<DeckHost> result = new ArrayList<DeckHost>(discovered.values());
                String note = result.isEmpty()
                    ? "No DeckWrite hosts auto-detected. Verify phone and PC are on the same Wi-Fi/LAN or enter IP manually."
                    : "Scan complete: found " + result.size() + " DeckWrite server(s).";
                callback.onScanFinished(result, note);
            }
        }).start();
    }

    public static DeckHost probeManualHost(String rawInput) {
        String clean = rawInput == null ? "" : rawInput.trim();
        if (clean.isEmpty()) return null;
        boolean hadScheme = clean.startsWith("http://") || clean.startsWith("https://");
        if (!hadScheme) {
            clean = "http://" + clean;
        }
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        int schemeSep = clean.indexOf("://");
        String authority = schemeSep >= 0 ? clean.substring(schemeSep + 3) : clean;
        if (!hadScheme && authority.indexOf(':') < 0) {
            clean = clean + ":3000";
        }
        DeckHost host = fetchDeviceXml(clean + "/upnp/device.xml", "Manual / UPnP");
        if (host != null) return host;
        return probeDirectHost(clean, "Manual IP");
    }

    public static DeckHost fetchDeviceXml(String xmlUrl, String sourceLabel) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(xmlUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(700);
            conn.setReadTimeout(1200);
            if (conn.getResponseCode() != 200) return null;

            String friendlyName = null;
            String hostOs = "";
            String hostname = "";
            String udn = "";
            String manufacturer = "";

            InputStream in = conn.getInputStream();
            XmlPullParser parser = Xml.newPullParser();
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
            parser.setInput(in, "UTF-8");

            String currentTag = null;
            int event = parser.getEventType();
            while (event != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG) {
                    currentTag = parser.getName();
                } else if (event == XmlPullParser.TEXT && currentTag != null) {
                    String txt = parser.getText();
                    if ("friendlyName".equals(currentTag) && friendlyName == null) {
                        friendlyName = txt;
                    } else if ("manufacturer".equals(currentTag)) {
                        manufacturer = txt;
                    } else if ("UDN".equals(currentTag) && udn.isEmpty()) {
                        udn = txt;
                    } else if ("deckwrite:hostOs".equals(currentTag) || "hostOs".equals(currentTag)) {
                        hostOs = txt;
                    } else if ("deckwrite:hostname".equals(currentTag) || "hostname".equals(currentTag)) {
                        hostname = txt;
                    }
                } else if (event == XmlPullParser.END_TAG) {
                    currentTag = null;
                }
                event = parser.next();
            }

            if (!"DeckWrite".equalsIgnoreCase(manufacturer) && (friendlyName == null || !friendlyName.contains("DeckWrite"))) {
                return null;
            }
            String portPart = url.getPort() > 0 ? (":" + url.getPort()) : "";
            String baseUrl = url.getProtocol() + "://" + url.getHost() + portPart;
            return new DeckHost(
                baseUrl,
                friendlyName != null ? friendlyName : "DeckWrite (" + url.getHost() + ")",
                hostOs,
                hostname,
                udn,
                sourceLabel
            );
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static DeckHost probeDirectHost(String baseUrl, String sourceLabel) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(baseUrl + "/api/remote/info");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(450);
            conn.setReadTimeout(750);
            if (conn.getResponseCode() != 200) return null;

            BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
            JSONObject root = new JSONObject(sb.toString());
            JSONObject upnp = root.optJSONObject("upnp");
            JSONObject caps = root.optJSONObject("capabilities");
            String name = upnp != null ? upnp.optString("friendlyName", "DeckWrite") : "DeckWrite";
            String hostOs = caps != null ? caps.optString("hostOs", "") : "";
            String hostname = caps != null ? caps.optString("hostname", "") : "";
            String udn = upnp != null ? upnp.optString("udn", "") : "";
            return new DeckHost(baseUrl, name, hostOs, hostname, udn, sourceLabel);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static List<String> getLocalSubnetPrefixes() {
        List<String> prefixes = new ArrayList<String>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface nif = ifaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    InetAddress addr = ia.getAddress();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String ip = addr.getHostAddress();
                        if (ip != null) {
                            int lastDot = ip.lastIndexOf('.');
                            if (lastDot > 0) {
                                String prefix = ip.substring(0, lastDot);
                                if (!prefixes.contains(prefix)) {
                                    prefixes.add(prefix);
                                }
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return prefixes;
    }
}
