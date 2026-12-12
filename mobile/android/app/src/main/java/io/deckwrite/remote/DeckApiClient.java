package io.deckwrite.remote;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class DeckApiClient {

    private static final Pattern SOAP_ERR_DESC = Pattern.compile("<(?:[a-zA-Z0-9_-]+:)?errorDescription[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?errorDescription>", Pattern.CASE_INSENSITIVE);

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
            URL url = new URL(baseUrl + "/upnp/control");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(90000);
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
        HttpURLConnection conn = null;
        try {
            URL url = new URL(targetUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(6000);
            int code = conn.getResponseCode();
            String body = readBody(conn, code);
            JSONObject obj = body.trim().startsWith("{") ? new JSONObject(body) : new JSONObject();
            if (code >= 400) {
                throw new Exception(obj.optString("error", "HTTP " + code));
            }
            return obj;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static JSONObject postJson(String targetUrl, JSONObject payload) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(targetUrl);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(30000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

            byte[] out = (payload != null ? payload.toString() : "{}").getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(out);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            String body = readBody(conn, code);
            JSONObject obj = body.trim().startsWith("{") ? new JSONObject(body) : new JSONObject();
            if (code >= 400) {
                throw new Exception(obj.optString("error", "HTTP " + code));
            }
            return obj;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static String escapeXml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }
}
