package io.deckwrite.remote;

import android.net.Uri;
import android.os.Build;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

public class DeckApiClient {

    private static final Pattern SOAP_ERR_DESC = Pattern.compile("<(?:[a-zA-Z0-9_-]+:)?errorDescription[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?errorDescription>", Pattern.CASE_INSENSITIVE);
    private static volatile SSLSocketFactory tls12SocketFactory = null;

    private static SSLSocketFactory getTls12SocketFactory() {
        if (tls12SocketFactory == null) {
            synchronized (DeckApiClient.class) {
                if (tls12SocketFactory == null) {
                    try {
                        SSLContext sc = SSLContext.getInstance("TLSv1.2");
                        sc.init(null, null, null);
                        tls12SocketFactory = new Tls12SocketFactory(sc.getSocketFactory());
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
        return tls12SocketFactory;
    }

    public static HttpURLConnection openConnection(
        String targetUrl,
        String bearerToken,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws IOException {
        URL url = new URL(targetUrl);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        if (conn instanceof HttpsURLConnection && Build.VERSION.SDK_INT < 22) {
            SSLSocketFactory factory = getTls12SocketFactory();
            if (factory != null) {
                ((HttpsURLConnection) conn).setSSLSocketFactory(factory);
            }
        }
        conn.setConnectTimeout(connectTimeoutMs);
        conn.setReadTimeout(readTimeoutMs);
        conn.setUseCaches(false);
        if (bearerToken != null && !bearerToken.trim().isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + bearerToken.trim());
        }
        return conn;
    }

    private static String readBody(HttpURLConnection conn, int code) {
        try {
            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (stream == null && code >= 400) {
                stream = conn.getInputStream();
            }
            if (stream == null) return "";
            BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            return sb.toString();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String extractSoapError(String xml, int code) {
        if (xml != null && !xml.isEmpty()) {
            Matcher m = SOAP_ERR_DESC.matcher(xml);
            if (m.find()) {
                return m.group(1)
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&quot;", "\"")
                    .replace("&apos;", "'")
                    .replace("&amp;", "&")
                    .trim();
            }
            return xml;
        }
        return "HTTP " + code;
    }

    public static JSONObject getRemoteInfo(String baseUrl) throws Exception {
        return getJson(baseUrl + "/api/remote/info");
    }

    public static String sendSoapAction(String baseUrl, String action, String innerXml) throws Exception {
        String envelope =
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
            "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\">" +
            "<s:Body>" +
            "<u:" + action + " xmlns:u=\"urn:deckwrite-io:service:RecorderControl:1\">" +
            innerXml +
            "</u:" + action + ">" +
            "</s:Body>" +
            "</s:Envelope>";

        HttpURLConnection conn = null;
        try {
            conn = openConnection(baseUrl + "/upnp/control", null, 4000, 90000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            conn.setRequestProperty("SOAPAction", "\"urn:deckwrite-io:service:RecorderControl:1#" + action + "\"");

            byte[] outBytes = envelope.getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(outBytes);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            String body = readBody(conn, code);
            if (code >= 400) {
                throw new Exception(extractSoapError(body, code));
            }
            return body;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static JSONObject getJson(String targetUrl) throws Exception {
        return getJson(targetUrl, null);
    }

    public static JSONObject getJson(String targetUrl, String bearerToken) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = openConnection(targetUrl, bearerToken, 6000, 10000);
            int code = conn.getResponseCode();
            String body = readBody(conn, code);
            String trimmed = body.trim();
            JSONObject obj = trimmed.startsWith("{") ? new JSONObject(trimmed) : new JSONObject();
            if (code >= 400) {
                String msg = obj.optString("error", trimmed.isEmpty() ? "HTTP " + code : "HTTP " + code);
                if (code == 401 && !msg.contains("401")) {
                    msg = "HTTP 401: " + msg;
                }
                throw new Exception(msg);
            }
            return obj;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static JSONObject postJson(String targetUrl, JSONObject payload) throws Exception {
        return postJson(targetUrl, payload, null);
    }

    public static JSONObject postJson(String targetUrl, JSONObject payload, String bearerToken) throws Exception {
        HttpURLConnection conn = null;
        try {
            conn = openConnection(targetUrl, bearerToken, 6000, 35000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

            byte[] out = (payload != null ? payload.toString() : "{}").getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(out);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            String body = readBody(conn, code);
            String trimmed = body.trim();
            JSONObject obj = trimmed.startsWith("{") ? new JSONObject(trimmed) : new JSONObject();
            if (code >= 400) {
                String msg = obj.optString("error", trimmed.isEmpty() ? "HTTP " + code : "HTTP " + code);
                if (code == 401 && !msg.contains("401")) {
                    msg = "HTTP 401: " + msg;
                }
                throw new Exception(msg);
            }
            return obj;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static String extractPairCode(String rawInput) {
        if (rawInput == null) return null;
        String trimmed = rawInput.trim();
        int qIdx = trimmed.indexOf('?');
        if (qIdx >= 0) {
            try {
                Uri parsed = Uri.parse(trimmed.startsWith("http") ? trimmed : "https://" + trimmed);
                String pair = parsed.getQueryParameter("pair");
                if (pair != null && !pair.trim().isEmpty()) {
                    return pair.trim();
                }
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    public static String normalizeOtgBaseUrl(String rawInput) throws Exception {
        String s = rawInput == null ? "" : rawInput.trim();
        if (s.isEmpty()) {
            throw new Exception("Enter your DeckWrite OTG URL or pasted Pairing Link.");
        }
        int hash = s.indexOf('#');
        if (hash >= 0) s = s.substring(0, hash);
        int query = s.indexOf('?');
        if (query >= 0) s = s.substring(0, query);
        if (!s.startsWith("http://") && !s.startsWith("https://")) {
            if (s.startsWith("192.168.") || s.startsWith("10.") || s.startsWith("127.") || s.startsWith("localhost")) {
                s = "http://" + s;
            } else {
                s = "https://" + s;
            }
        }
        if (s.endsWith("/otg/")) {
            s = s.substring(0, s.length() - 5);
        } else if (s.endsWith("/otg")) {
            s = s.substring(0, s.length() - 4);
        }
        while (s.endsWith("/")) {
            s = s.substring(0, s.length() - 1);
        }
        return s;
    }

    public static DeckHost connectOtg(String rawUrlInput, String passcode) throws Exception {
        String pairCode = extractPairCode(rawUrlInput);
        String baseUrl = normalizeOtgBaseUrl(rawUrlInput);
        String token = "";

        if (pairCode != null && !pairCode.isEmpty()) {
            JSONObject pairReq = new JSONObject();
            pairReq.put("code", pairCode);
            JSONObject pairResp = postJson(baseUrl + "/api/otg/pair", pairReq, null);
            token = pairResp.optString("token", "");
        } else {
            JSONObject status = getJson(baseUrl + "/api/otg/status", null);
            String authMode = status.optString("authMode", "claimed");
            String trimmedPass = passcode == null ? "" : passcode.trim();
            if (trimmedPass.length() < 6) {
                throw new Exception("Enter your OTG passcode (6+ characters) or paste a Phone QR link.");
            }
            String authEndpoint = "unclaimed".equals(authMode) ? "/api/otg/claim" : "/api/otg/login";
            JSONObject authReq = new JSONObject();
            authReq.put("passcode", trimmedPass);
            JSONObject authResp = postJson(baseUrl + authEndpoint, authReq, null);
            token = authResp.optString("token", "");
        }

        if (token == null || token.isEmpty()) {
            throw new Exception("Server did not return an OTG session token.");
        }

        JSONObject overview = getJson(baseUrl + "/api/otg/overview", token);
        JSONObject caps = overview.optJSONObject("capabilities");
        JSONObject otg = overview.optJSONObject("otg");
        String hostname = caps != null ? caps.optString("hostname", "") : "";
        if (hostname.isEmpty() && otg != null) {
            hostname = otg.optString("hostname", "DeckWrite");
        }
        if (hostname.isEmpty()) {
            hostname = "DeckWrite";
        }
        String hostOs = caps != null ? caps.optString("hostOs", "linux") : (otg != null ? otg.optString("hostOs", "linux") : "linux");

        return new DeckHost(
            baseUrl,
            hostname + " (OTG)",
            hostOs,
            hostname,
            "otg:" + baseUrl,
            "OTG Anywhere",
            true,
            token
        );
    }

    public static String escapeXml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }

    private static class Tls12SocketFactory extends SSLSocketFactory {
        private static final String[] TLS_V12_ONLY = { "TLSv1.2" };
        private final SSLSocketFactory delegate;

        Tls12SocketFactory(SSLSocketFactory base) {
            this.delegate = base;
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return delegate.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return delegate.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
            return enableTls12(delegate.createSocket(s, host, port, autoClose));
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            return enableTls12(delegate.createSocket(host, port));
        }

        @Override
        public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            return enableTls12(delegate.createSocket(host, port, localHost, localPort));
        }

        @Override
        public Socket createSocket(InetAddress host, int port) throws IOException {
            return enableTls12(delegate.createSocket(host, port));
        }

        @Override
        public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            return enableTls12(delegate.createSocket(address, port, localAddress, localPort));
        }

        private Socket enableTls12(Socket socket) {
            if (socket instanceof SSLSocket) {
                try {
                    ((SSLSocket) socket).setEnabledProtocols(TLS_V12_ONLY);
                } catch (Throwable ignored) {
                }
            }
            return socket;
        }
    }
}
