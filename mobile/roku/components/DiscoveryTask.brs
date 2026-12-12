sub init()
    m.top.functionName = "executeDiscovery"
end sub

sub executeDiscovery()
    manualAddr = m.top.manualAddress
    if manualAddr <> invalid and manualAddr.Trim() <> ""
        handleManualProbe(manualAddr.Trim())
        return
    end if

    m.foundByUrl = {}
    m.orderedHosts = []

    ' 1. Probe previously connected / saved DeckWrite computers first
    m.top.statusText = "Checking saved DeckWrite computers..."
    savedUrls = loadSavedHosts()
    if savedUrls.Count() > 0
        probeUrlList(savedUrls, "Saved", 800)
    end if

    ' 2. Fast parallel /24 LAN subnet HTTP scan on port 3000 (most reliable across Wi-Fi / isolated subnets)
    prefixes = getLocalSubnetPrefixes()
    if prefixes.Count() = 0
        m.top.statusText = "No local Wi-Fi/Ethernet IPv4 subnet detected. Checking SSDP..."
    end if

    for each prefix in prefixes
        candidateUrls = []
        for octet = 1 to 254
            candidateUrls.Push("http://" + prefix + "." + Str(octet).Trim() + ":3000/upnp/device.xml")
        end for
        probeXmlUrlListBatchedWithStatus(candidateUrls, prefix, "LAN Scan", 44, 420)
    end for

    ' 3. Targeted UPnP SSDP multicast discovery (239.255.255.250:1900) as bonus check
    m.top.statusText = "Checking UPnP SSDP responses on local network..."
    ssdpXmlUrls = runSsdpSearch()
    if ssdpXmlUrls.Count() > 0
        probeXmlUrlList(ssdpXmlUrls, "UPnP SSDP", 900)
    end if

    if m.orderedHosts.Count() = 0
        m.top.statusText = "No DeckWrite computers found. Verify DeckWrite is running on port 3000 or press Add PC IP Manually."
    else
        m.top.statusText = "Found " + Str(m.orderedHosts.Count()).Trim() + " DeckWrite computer(s). Press OK to watch live with audio."
    end if
    m.top.scanDone = true
end sub

sub handleManualProbe(rawInput as string)
    normalized = rawInput
    if Left(LCase(normalized), 7) <> "http://" and Left(LCase(normalized), 8) <> "https://"
        normalized = "http://" + normalized
    end if
    while Right(normalized, 1) = "/"
        normalized = Left(normalized, Len(normalized) - 1)
    end while

    ' Append :3000 if no port specified after host
    afterProto = normalized
    protoIdx = Instr(1, normalized, "://")
    if protoIdx > 0 then afterProto = Mid(normalized, protoIdx + 3)
    if Instr(1, afterProto, ":") = 0
        normalized = normalized + ":3000"
    end if

    xmlUrl = normalized + "/upnp/device.xml"
    hostObj = fetchDeckWriteHost(xmlUrl, "Manual IP", 2500)
    if hostObj = invalid
        hostObj = fetchDeckWriteHostByInfo(normalized, "Manual IP", 2500)
    end if

    if hostObj <> invalid
        saveHostToRegistry(hostObj.baseUrl)
        m.top.manualResult = { ok: true, host: hostObj, error: "" }
    else
        m.top.manualResult = { ok: false, host: invalid, error: "Could not reach DeckWrite at " + normalized }
    end if
end sub

function loadSavedHosts() as object
    sec = CreateObject("roRegistrySection", "DeckCast")
    if sec = invalid then return []
    raw = sec.Read("saved_hosts")
    if raw = invalid or raw = "" then return []
    parsed = ParseJson(raw)
    if type(parsed) = "roArray" then return parsed
    return []
end function

sub saveHostToRegistry(baseUrl as string)
    if baseUrl = "" then return
    sec = CreateObject("roRegistrySection", "DeckCast")
    if sec = invalid then return
    existing = loadSavedHosts()
    nextList = [baseUrl]
    for each item in existing
        if type(item) = "roString" and item <> baseUrl and nextList.Count() < 12
            nextList.Push(item)
        end if
    end for
    sec.Write("saved_hosts", FormatJson(nextList))
    sec.Flush()
end sub

function getLocalSubnetPrefixes() as object
    prefixes = []
    seen = {}
    di = CreateObject("roDeviceInfo")
    if di = invalid then return prefixes
    addrs = di.GetIPAddrs()
    if type(addrs) <> "roAssociativeArray" then return prefixes

    for each iface in addrs
        ip = addrs[iface]
        if type(ip) = "roString"
            parts = ip.Split(".")
            if parts.Count() = 4 and Left(ip, 4) <> "127." and Left(ip, 8) <> "169.254."
                prefix = parts[0] + "." + parts[1] + "." + parts[2]
                if not seen.DoesExist(prefix)
                    seen[prefix] = true
                    prefixes.Push(prefix)
                end if
            end if
        end if
    end for
    return prefixes
end function

function runSsdpSearch() as object
    locations = []
    seen = {}
    sock = CreateObject("roDatagramSocket")
    if sock = invalid then return locations

    ssdpAddr = CreateObject("roSocketAddress")
    if ssdpAddr = invalid then return locations
    ssdpAddr.SetAddress("239.255.255.250:1900")
    if not ssdpAddr.IsAddressValid() then return locations

    port = CreateObject("roMessagePort")
    sock.setMessagePort(port)
    if not sock.SetSendToAddress(ssdpAddr)
        sock.Close()
        return locations
    end if
    sock.NotifyReadable(true)

    crlf = Chr(13) + Chr(10)
    pkt = "M-SEARCH * HTTP/1.1" + crlf + "HOST: 239.255.255.250:1900" + crlf + "MAN: " + Chr(34) + "ssdp:discover" + Chr(34) + crlf + "MX: 1" + crlf + "ST: urn:deckwrite-io:device:DvdRecorder:1" + crlf + crlf
    sock.SendStr(pkt)

    deadline = CreateObject("roTimespan")
    deadline.Mark()
    while deadline.TotalMilliseconds() < 850
        msg = wait(120, port)
        if type(msg) = "roSocketEvent"
            if sock.IsReadable() and sock.GetCountRcvBuf() > 0
                data = sock.ReceiveStr(4096)
                if data <> invalid and data <> ""
                    loc = parseHeaderValue(data, "LOCATION")
                    if loc <> "" and not seen.DoesExist(loc)
                        seen[loc] = true
                        locations.Push(loc)
                    end if
                end if
            end if
        end if
    end while

    sock.Close()
    return locations
end function

function parseHeaderValue(raw as string, headerName as string) as string
    lines = raw.Split(Chr(10))
    prefix = LCase(headerName) + ":"
    for each line in lines
        cleaned = line.Replace(Chr(13), "").Trim()
        if Left(LCase(cleaned), Len(prefix)) = prefix
            return Mid(cleaned, Len(prefix) + 1).Trim()
        end if
    end for
    return ""
end function

sub probeUrlList(baseUrls as object, sourceLabel as string, timeoutMs as integer)
    xmlUrls = []
    for each b in baseUrls
        if type(b) = "roString" and b <> ""
            xmlUrls.Push(b + "/upnp/device.xml")
        end if
    end for
    probeXmlUrlList(xmlUrls, sourceLabel, timeoutMs)
end sub

sub probeXmlUrlList(xmlUrls as object, sourceLabel as string, timeoutMs as integer)
    probeXmlUrlListBatchedWithStatus(xmlUrls, "", sourceLabel, 16, timeoutMs)
end sub

sub probeXmlUrlListBatchedWithStatus(xmlUrls as object, prefixLabel as string, sourceLabel as string, batchSize as integer, timeoutMs as integer)
    total = xmlUrls.Count()
    if total = 0 then return
    idx = 0
    while idx < total
        batchEnd = idx + batchSize - 1
        if batchEnd >= total then batchEnd = total - 1

        if prefixLabel <> ""
            pct = Int(((batchEnd + 1) * 100) / total)
            m.top.statusText = "Scanning " + prefixLabel + ".x for DeckWrite (" + Str(pct).Trim() + "%)..."
        end if

        port = CreateObject("roMessagePort")
        transfers = {}
        activeCount = 0

        for j = idx to batchEnd
            url = xmlUrls[j]
            xfer = CreateObject("roUrlTransfer")
            if xfer <> invalid
                xfer.SetUrl(url)
                xfer.SetMessagePort(port)
                xfer.RetainBodyOnError(false)
                if xfer.AsyncGetToString()
                    idStr = Str(xfer.GetIdentity()).Trim()
                    transfers[idStr] = { xfer: xfer, url: url }
                    activeCount = activeCount + 1
                end if
            end if
        end for

        timer = CreateObject("roTimespan")
        timer.Mark()
        while activeCount > 0 and timer.TotalMilliseconds() < timeoutMs
            msg = wait(50, port)
            if type(msg) = "roUrlEvent"
                idStr = Str(msg.GetSourceIdentity()).Trim()
                if transfers.DoesExist(idStr)
                    entry = transfers[idStr]
                    transfers.Delete(idStr)
                    activeCount = activeCount - 1
                    if msg.GetResponseCode() = 200
                        hostObj = parseDeckWriteXmlAndInfo(msg.GetString(), entry.url, sourceLabel)
                        if hostObj <> invalid
                            registerFoundHost(hostObj)
                        end if
                    end if
                end if
            end if
        end while

        ' Cancel any timed-out transfers cleanly
        for each k in transfers
            transfers[k].xfer.AsyncCancel()
        end for

        idx = batchEnd + 1
    end while
end sub

function fetchDeckWriteHost(xmlUrl as string, sourceLabel as string, timeoutMs as integer) as object
    xfer = CreateObject("roUrlTransfer")
    if xfer = invalid then return invalid
    port = CreateObject("roMessagePort")
    xfer.SetUrl(xmlUrl)
    xfer.SetMessagePort(port)
    if not xfer.AsyncGetToString() then return invalid

    msg = wait(timeoutMs, port)
    if type(msg) = "roUrlEvent" and msg.GetResponseCode() = 200
        return parseDeckWriteXmlAndInfo(msg.GetString(), xmlUrl, sourceLabel)
    end if
    xfer.AsyncCancel()
    return invalid
end function

function fetchDeckWriteHostByInfo(baseUrl as string, sourceLabel as string, timeoutMs as integer) as object
    xfer = CreateObject("roUrlTransfer")
    if xfer = invalid then return invalid
    port = CreateObject("roMessagePort")
    xfer.SetUrl(baseUrl + "/api/remote/info")
    xfer.SetMessagePort(port)
    if not xfer.AsyncGetToString() then return invalid

    msg = wait(timeoutMs, port)
    if type(msg) = "roUrlEvent" and msg.GetResponseCode() = 200
        parsed = ParseJson(msg.GetString())
        if type(parsed) = "roAssociativeArray" and type(parsed.capabilities) = "roAssociativeArray"
            friendlyName = "DeckWrite (" + extractHostPort(baseUrl) + ")"
            hostOs = "Computer"
            hostname = ""
            if type(parsed.upnp) = "roAssociativeArray" and type(parsed.upnp.friendlyName) = "roString"
                friendlyName = parsed.upnp.friendlyName
            end if
            if type(parsed.capabilities.hostOs) = "roString"
                hostOs = formatHostOs(parsed.capabilities.hostOs)
            end if
            if type(parsed.capabilities.hostname) = "roString"
                hostname = parsed.capabilities.hostname
            end if
            return buildHostObjectFromInfo(baseUrl, friendlyName, hostOs, hostname, "", "/api/remote/roku/stream.m3u8", sourceLabel, parsed)
        end if
    else
        xfer.AsyncCancel()
    end if
    return invalid
end function

function parseDeckWriteXmlAndInfo(xmlBody as string, xmlUrl as string, sourceLabel as string) as object
    if xmlBody = invalid or xmlBody = "" then return invalid
    xml = CreateObject("roXMLElement")
    if not xml.Parse(xmlBody) then return invalid

    meta = {
        friendlyName: "",
        manufacturer: "",
        udn: "",
        hostOs: "",
        hostname: "",
        apiBase: "",
        previewHlsPath: "/api/remote/roku/stream.m3u8"
    }
    collectXmlMeta(xml, meta)

    isDeckWrite = (LCase(meta.manufacturer) = "deckwrite") or (Instr(1, LCase(meta.friendlyName), "deckwrite") > 0)
    if not isDeckWrite then return invalid

    baseUrl = extractBaseUrl(xmlUrl)
    if baseUrl = "" then baseUrl = meta.apiBase
    while Right(baseUrl, 1) = "/"
        baseUrl = Left(baseUrl, Len(baseUrl) - 1)
    end while

    if meta.friendlyName = ""
        if meta.hostname <> ""
            meta.friendlyName = "DeckWrite (" + meta.hostname + ")"
        else
            meta.friendlyName = baseUrl
        end if
    end if

    osPretty = formatHostOs(meta.hostOs)
    parsedInfo = invalid

    infoXfer = CreateObject("roUrlTransfer")
    if infoXfer <> invalid
        infoPort = CreateObject("roMessagePort")
        infoXfer.SetUrl(baseUrl + "/api/remote/info")
        infoXfer.SetMessagePort(infoPort)
        if infoXfer.AsyncGetToString()
            imsg = wait(950, infoPort)
            if type(imsg) = "roUrlEvent" and imsg.GetResponseCode() = 200
                p = ParseJson(imsg.GetString())
                if type(p) = "roAssociativeArray" then parsedInfo = p
            else
                infoXfer.AsyncCancel()
            end if
        end if
    end if

    return buildHostObjectFromInfo(baseUrl, meta.friendlyName, osPretty, meta.hostname, meta.udn, meta.previewHlsPath, sourceLabel, parsedInfo)
end function

function buildHostObjectFromInfo(baseUrl as string, friendlyName as string, osPretty as string, hostname as string, udn as string, hlsPath as string, sourceLabel as string, parsed as object) as object
    phase = "idle"
    captureReady = false
    subInfo = "Press OK to Watch Live A/V"
    driveLabel = ""

    if type(parsed) = "roAssociativeArray"
        if type(parsed.jobState) = "roAssociativeArray" and type(parsed.jobState.phase) = "roString"
            phase = parsed.jobState.phase
        end if
        if type(parsed.capabilities) = "roAssociativeArray"
            vids = parsed.capabilities.linuxVideoDevices
            auds = parsed.capabilities.linuxAudioDevices
            hasHw = (type(vids) = "roArray" and vids.Count() > 0)
            hasAudio = (type(auds) = "roArray" and auds.Count() > 0)
            hasBrowser = false
            if type(parsed.browserDevices) = "roAssociativeArray" and type(parsed.browserDevices.videoDevices) = "roArray"
                hasBrowser = (parsed.browserDevices.videoDevices.Count() > 0)
            end if
            captureReady = hasHw or hasBrowser
            if hasHw and hasAudio
                subInfo = "HW Video + Audio Ready"
            else if hasHw
                subInfo = "HW Video Capture Ready"
            else if hasBrowser
                subInfo = "Browser Capture Ready"
            end if
            drives = parsed.capabilities.opticalDrives
            if type(drives) = "roArray" and drives.Count() > 0 and type(drives[0].device) = "roString"
                driveLabel = drives[0].device
            end if
        end if
    end if

    displayIp = extractHostPort(baseUrl)
    metaLine = displayIp + "  ·  " + osPretty + "  ·  " + sourceLabel
    if driveLabel <> "" then metaLine = metaLine + "  ·  " + driveLabel

    return {
        baseUrl: baseUrl,
        friendlyName: friendlyName,
        hostOs: osPretty,
        hostname: hostname,
        udn: udn,
        source: sourceLabel,
        phase: phase,
        captureReady: captureReady,
        subInfo: subInfo,
        metaLine: metaLine,
        hlsUrl: baseUrl + hlsPath
    }
end function

sub collectXmlMeta(node as object, meta as object)
    if node = invalid then return
    name = LCase(node.GetName())
    body = node.GetText()
    if body <> invalid then body = body.Trim() else body = ""

    if name = "friendlyname" and meta.friendlyName = ""
        meta.friendlyName = body
    else if name = "manufacturer" and meta.manufacturer = ""
        meta.manufacturer = body
    else if name = "udn" and meta.udn = ""
        meta.udn = body
    else if name = "hostos" or name = "deckwrite:hostos"
        meta.hostOs = body
    else if name = "hostname" or name = "deckwrite:hostname"
        meta.hostname = body
    else if name = "apibase" or name = "deckwrite:apibase"
        meta.apiBase = body
    else if name = "previewhlspath" or name = "deckwrite:previewhlspath"
        if body <> "" then meta.previewHlsPath = body
    end if

    children = node.GetChildElements()
    if type(children) = "roXMLList"
        for each ch in children
            collectXmlMeta(ch, meta)
        end for
    end if
end sub

function extractBaseUrl(fullUrl as string) as string
    idx = Instr(1, fullUrl, "://")
    if idx = 0 then return fullUrl
    slashIdx = Instr(idx + 3, fullUrl, "/")
    if slashIdx = 0 then return fullUrl
    return Left(fullUrl, slashIdx - 1)
end function

function extractHostPort(baseUrl as string) as string
    idx = Instr(1, baseUrl, "://")
    if idx > 0 then return Mid(baseUrl, idx + 3)
    return baseUrl
end function

function formatHostOs(raw as string) as string
    l = LCase(raw)
    if l = "win32" then return "Windows"
    if l = "darwin" then return "macOS"
    if l = "linux" then return "Linux"
    if l = "" then return "Computer"
    return raw
end function

sub registerFoundHost(hostObj as object)
    if m.foundByUrl.DoesExist(hostObj.baseUrl) then return
    m.foundByUrl[hostObj.baseUrl] = true
    m.orderedHosts.Push(hostObj)
    saveHostToRegistry(hostObj.baseUrl)

    out = []
    for each h in m.orderedHosts
        out.Push(h)
    end for
    m.top.hosts = out
end sub
