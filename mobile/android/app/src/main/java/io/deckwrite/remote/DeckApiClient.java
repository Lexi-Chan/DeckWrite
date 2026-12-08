package io.deckwrite.remote;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class DeckApiClient {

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
            conn.setReadTimeout(25000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            conn.setRequestProperty("SOAPAction", "\"urn:deckwrite-io:service:RecorderControl:1#" + action + "\"");

            byte[] outBytes = envelope.getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(outBytes);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            BufferedReader br = new BufferedReader(new InputStreamReader(
                code >= 400 ? conn.getErrorStream() : conn.getInputStream(),
                StandardCharsets.UTF_8
            ));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            if (code >= 400) {
                throw new Exception("UPnP action failed (" + code + "): " + sb.toString());
            }
            return sb.toString();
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
            BufferedReader br = new BufferedReader(new InputStreamReader(
                code >= 400 ? conn.getErrorStream() : conn.getInputStream(),
                StandardCharsets.UTF_8
            ));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            String body = sb.toString();
            JSONObject obj = new JSONObject(body);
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
            conn.setReadTimeout(20000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

            byte[] out = (payload != null ? payload.toString() : "{}").getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(out);
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            BufferedReader br = new BufferedReader(new InputStreamReader(
                code >= 400 ? conn.getErrorStream() : conn.getInputStream(),
                StandardCharsets.UTF_8
            ));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
            JSONObject obj = new JSONObject(sb.toString());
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
