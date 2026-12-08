package io.deckwrite.remote;

import java.io.Serializable;

public class DeckHost implements Serializable {
    public String baseUrl;
    public String friendlyName;
    public String hostOs;
    public String hostname;
    public String udn;
    public String discoverySource;

    public DeckHost(String baseUrl, String friendlyName, String hostOs, String hostname, String udn, String discoverySource) {
        this.baseUrl = baseUrl;
        this.friendlyName = friendlyName;
        this.hostOs = hostOs;
        this.hostname = hostname;
        this.udn = udn;
        this.discoverySource = discoverySource;
    }
}
