package io.deckwrite.remote;

import java.io.Serializable;

public class DeckHost implements Serializable {
    public String baseUrl;
    public String friendlyName;
    public String hostOs;
    public String hostname;
    public String udn;
    public String discoverySource;
    public boolean isOtgMode;
    public String otgToken;

    public DeckHost(String baseUrl, String friendlyName, String hostOs, String hostname, String udn, String discoverySource) {
        this(baseUrl, friendlyName, hostOs, hostname, udn, discoverySource, false, null);
    }

    public DeckHost(
        String baseUrl,
        String friendlyName,
        String hostOs,
        String hostname,
        String udn,
        String discoverySource,
        boolean isOtgMode,
        String otgToken
    ) {
        this.baseUrl = baseUrl;
        this.friendlyName = friendlyName;
        this.hostOs = hostOs;
        this.hostname = hostname;
        this.udn = udn;
        this.discoverySource = discoverySource;
        this.isOtgMode = isOtgMode;
        this.otgToken = otgToken;
    }
}
