sub init()
    m.pickerGroup = m.top.findNode("pickerGroup")
    m.playerGroup = m.top.findNode("playerGroup")
    m.playerFocusTarget = m.top.findNode("playerFocusTarget")

    m.scanStatusLabel = m.top.findNode("scanStatusLabel")
    m.hostList = m.top.findNode("hostList")
    m.emptyGroup = m.top.findNode("emptyGroup")

    m.rescanBtn = m.top.findNode("rescanBtn")
    m.rescanRing = m.top.findNode("rescanRing")
    m.rescanBg = m.top.findNode("rescanBg")
    m.rescanLabel = m.top.findNode("rescanLabel")
    m.manualBtn = m.top.findNode("manualBtn")
    m.manualRing = m.top.findNode("manualRing")
    m.manualBg = m.top.findNode("manualBg")
    m.manualLabel = m.top.findNode("manualLabel")

    m.liveVideo = m.top.findNode("liveVideo")
    m.bufferingOverlay = m.top.findNode("bufferingOverlay")
    m.bufferingTitle = m.top.findNode("bufferingTitle")
    m.bufferingSubtitle = m.top.findNode("bufferingSubtitle")

    m.hudGroup = m.top.findNode("hudGroup")
    m.hudHostLabel = m.top.findNode("hudHostLabel")
    m.hudSourceLabel = m.top.findNode("hudSourceLabel")
    m.hudPhaseBg = m.top.findNode("hudPhaseBg")
    m.hudPhaseLabel = m.top.findNode("hudPhaseLabel")

    m.hudResyncBtn = m.top.findNode("hudResyncBtn")
    m.hudResyncRing = m.top.findNode("hudResyncRing")
    m.hudResyncBg = m.top.findNode("hudResyncBg")
    m.hudResyncLabel = m.top.findNode("hudResyncLabel")
    m.hudAudioBtn = m.top.findNode("hudAudioBtn")
    m.hudAudioRing = m.top.findNode("hudAudioRing")
    m.hudAudioBg = m.top.findNode("hudAudioBg")
    m.hudAudioLabel = m.top.findNode("hudAudioLabel")
    m.hudSwitchBtn = m.top.findNode("hudSwitchBtn")
    m.hudSwitchRing = m.top.findNode("hudSwitchRing")
    m.hudSwitchBg = m.top.findNode("hudSwitchBg")
    m.hudSwitchLabel = m.top.findNode("hudSwitchLabel")

    m.sourcePickerGroup = m.top.findNode("sourcePickerGroup")
    m.sourceSubtitleLabel = m.top.findNode("sourceSubtitleLabel")
    m.sourceList = m.top.findNode("sourceList")

    m.toastGroup = m.top.findNode("toastGroup")
    m.toastLabel = m.top.findNode("toastLabel")

    m.focusInitTimer = m.top.findNode("focusInitTimer")
    m.hudTimer = m.top.findNode("hudTimer")
    m.reconnectTimer = m.top.findNode("reconnectTimer")
    m.toastTimer = m.top.findNode("toastTimer")

    m.hosts = []
    m.selectedHost = invalid
    m.latestHostInfo = invalid
    m.sourceChoices = []

    ' Focus state tracking: start on Rescan button until hosts populate
    m.pickerFocusZone = "rescan" ' "list" | "rescan" | "manual"
    m.hudVisible = true
    m.hudBtnIndex = 0 ' 0 = Resync, 1 = Audio/Input, 2 = Switch PC

    m.hostList.observeField("itemSelected", "onHostSelected")
    m.liveVideo.observeField("state", "onVideoStateChanged")
    m.focusInitTimer.observeField("fire", "onFocusInitTimer")
    m.hudTimer.observeField("fire", "onHudTimerFire")
    m.reconnectTimer.observeField("fire", "onReconnectTimerFire")
    m.toastTimer.observeField("fire", "onToastTimerFire")
    m.sourceList.observeField("itemSelected", "onSourceItemSelected")

    m.discoveryTask = invalid
    m.manualTask = invalid
    m.pollTask = invalid
    m.switchTask = invalid
    m.manualDialog = invalid

    updatePickerButtonVisuals()
    updateHudButtonVisuals()
    m.focusInitTimer.control = "start"
    startDiscoveryScan()
end sub

sub onAppShown()
    if m.top.appShown = true
        applyPickerFocus()
    end if
end sub

sub onFocusInitTimer()
    if m.pickerGroup.visible and m.manualDialog = invalid
        applyPickerFocus()
    end if
end sub

' =========================================================
' DISCOVERY & PICKER VIEW
' =========================================================

sub applyPickerFocus()
    if m.manualDialog <> invalid then return
    if not m.pickerGroup.visible then return

    if m.pickerFocusZone = "list" and m.hosts.Count() > 0
        m.hostList.SetFocus(true)
    else if m.pickerFocusZone = "manual"
        m.manualBtn.SetFocus(true)
    else
        m.pickerFocusZone = "rescan"
        m.rescanBtn.SetFocus(true)
    end if
    updatePickerButtonVisuals()
end sub

sub startDiscoveryScan()
    if m.discoveryTask <> invalid
        m.discoveryTask.control = "stop"
        m.discoveryTask = invalid
    end if

    m.scanStatusLabel.text = "Scanning network (SSDP + LAN) for DeckWrite computers..."
    m.emptyGroup.visible = false

    task = CreateObject("roSGNode", "DiscoveryTask")
    task.observeField("hosts", "onHostsUpdated")
    task.observeField("statusText", "onScanStatusText")
    task.observeField("scanDone", "onScanDone")
    m.discoveryTask = task
    task.control = "run"
end sub

sub onScanStatusText()
    if m.discoveryTask <> invalid
        m.scanStatusLabel.text = m.discoveryTask.statusText
    end if
end sub

sub onScanDone()
    if m.hosts.Count() = 0
        m.emptyGroup.visible = true
        if m.pickerGroup.visible
            if m.pickerFocusZone = "list" then m.pickerFocusZone = "rescan"
            applyPickerFocus()
        end if
    else
        m.emptyGroup.visible = false
    end if
end sub

sub onHostsUpdated()
    if m.discoveryTask = invalid then return
    hosts = m.discoveryTask.hosts
    if type(hosts) <> "roArray" then return

    hadHosts = (m.hosts.Count() > 0)
    m.hosts = hosts
    m.hostList.content = buildHostListContent(hosts)

    if hosts.Count() > 0
        m.emptyGroup.visible = false
        if not hadHosts and m.pickerGroup.visible and m.manualDialog = invalid and m.pickerFocusZone = "rescan"
            m.pickerFocusZone = "list"
            applyPickerFocus()
        end if
    end if
end sub

function buildHostListContent(hosts as object) as object
    root = CreateObject("roSGNode", "ContentNode")
    for each h in hosts
        node = CreateObject("roSGNode", "ContentNode")
        node.title = h.friendlyName
        node.description = h.metaLine
        node.addFields({
            phase: h.phase,
            captureReady: h.captureReady,
            subInfo: h.subInfo,
            baseUrl: h.baseUrl,
            hlsUrl: h.hlsUrl
        })
        root.appendChild(node)
    end for
    return root
end function

sub onHostSelected()
    idx = m.hostList.itemSelected
    if idx >= 0 and idx < m.hosts.Count()
        openPlayerForHost(m.hosts[idx])
    end if
end sub

sub openManualIpDialog()
    dlg = CreateObject("roSGNode", "KeyboardDialog")
    dlg.title = "Add DeckWrite Computer"
    dlg.message = "Enter PC IP address or IP:port (example: 192.168.1.42:3000)"
    dlg.text = ""
    dlg.buttons = ["Connect", "Cancel"]
    dlg.observeField("buttonSelected", "onManualDialogButton")
    dlg.observeField("wasClosed", "onManualDialogClosed")
    m.manualDialog = dlg
    m.top.dialog = dlg
end sub

sub onManualDialogButton()
    if m.manualDialog = invalid then return
    btnIdx = m.manualDialog.buttonSelected
    entered = m.manualDialog.text
    dlg = m.manualDialog
    m.manualDialog = invalid
    dlg.close = true
    m.top.dialog = invalid
    applyPickerFocus()

    if btnIdx = 0 and entered <> invalid and entered.Trim() <> ""
        m.scanStatusLabel.text = "Connecting to " + entered.Trim() + "..."
        task = CreateObject("roSGNode", "DiscoveryTask")
        task.manualAddress = entered.Trim()
        task.observeField("manualResult", "onManualProbeResult")
        m.manualTask = task
        task.control = "run"
    end if
end sub

sub onManualDialogClosed()
    if m.manualDialog <> invalid
        m.manualDialog = invalid
    end if
    if m.top.dialog <> invalid
        m.top.dialog = invalid
    end if
    applyPickerFocus()
end sub

sub onManualProbeResult()
    if m.manualTask = invalid then return
    res = m.manualTask.manualResult
    if type(res) <> "roAssociativeArray" then return

    if res.ok = true and type(res.host) = "roAssociativeArray"
        hostObj = res.host
        m.scanStatusLabel.text = "Connected to " + hostObj.friendlyName
        exists = false
        for each h in m.hosts
            if h.baseUrl = hostObj.baseUrl then exists = true
        end for
        if not exists
            m.hosts.Push(hostObj)
            m.hostList.content = buildHostListContent(m.hosts)
            m.emptyGroup.visible = false
        end if
        openPlayerForHost(hostObj)
    else
        errMsg = "Could not connect to DeckWrite computer."
        if type(res.error) = "roString" and res.error <> "" then errMsg = res.error
        m.scanStatusLabel.text = errMsg
        applyPickerFocus()
    end if
end sub

sub updatePickerButtonVisuals()
    if m.pickerFocusZone = "rescan"
        m.rescanRing.visible = true
        m.rescanBg.color = "#10B981"
        m.rescanLabel.color = "#06130E"
        m.rescanLabel.text = ">  Rescan Network"
    else
        m.rescanRing.visible = false
        m.rescanBg.color = "#141923"
        m.rescanLabel.color = "#CBD5E1"
        m.rescanLabel.text = "Rescan Network"
    end if

    if m.pickerFocusZone = "manual"
        m.manualRing.visible = true
        m.manualBg.color = "#10B981"
        m.manualLabel.color = "#06130E"
        m.manualLabel.text = ">  Add PC IP Manually"
    else
        m.manualRing.visible = false
        m.manualBg.color = "#141923"
        m.manualLabel.color = "#CBD5E1"
        m.manualLabel.text = "Add PC IP Manually"
    end if
end sub

' =========================================================
' PLAYER & LIVE VIDEO + MANDATORY AUDIO STREAMING
' =========================================================

sub openPlayerForHost(hostObj as object)
    if m.discoveryTask <> invalid
        m.discoveryTask.control = "stop"
        m.discoveryTask = invalid
    end if

    m.selectedHost = hostObj
    m.latestHostInfo = invalid
    m.pickerGroup.visible = false
    m.playerGroup.visible = true
    m.sourcePickerGroup.visible = false

    m.hudHostLabel.text = hostObj.friendlyName + "  (" + hostObj.baseUrl + ")"
    m.hudSourceLabel.text = "Initializing synchronized H.264 video + 48kHz stereo AAC audio..."
    m.hudPhaseBg.color = "#064E3B"
    m.hudPhaseLabel.color = "#6EE7B7"
    m.hudPhaseLabel.text = "LIVE MONITOR · AUDIO ON"

    showHud(true)
    startHostPollTask(hostObj.baseUrl)
    startVideoPlayback()
end sub

sub closePlayerToPicker()
    m.reconnectTimer.control = "stop"
    m.hudTimer.control = "stop"
    m.liveVideo.control = "stop"
    m.liveVideo.content = invalid

    if m.pollTask <> invalid
        m.pollTask.active = false
        m.pollTask.control = "stop"
        m.pollTask = invalid
    end if

    m.sourcePickerGroup.visible = false
    m.bufferingOverlay.visible = false
    m.playerGroup.visible = false
    m.pickerGroup.visible = true
    m.selectedHost = invalid

    if m.hosts.Count() > 0
        m.pickerFocusZone = "list"
    else
        m.pickerFocusZone = "rescan"
    end if
    applyPickerFocus()
end sub

sub startHostPollTask(baseUrl as string)
    if m.pollTask <> invalid
        m.pollTask.active = false
        m.pollTask.control = "stop"
        m.pollTask = invalid
    end if
    task = CreateObject("roSGNode", "HostPollTask")
    task.baseUrl = baseUrl
    task.active = true
    task.observeField("hostInfo", "onHostInfoUpdated")
    m.pollTask = task
    task.control = "run"
end sub

sub startVideoPlayback()
    if m.selectedHost = invalid then return
    m.reconnectTimer.control = "stop"

    m.bufferingTitle.text = "Connecting Live Capture Feed + Audio..."
    m.bufferingSubtitle.text = "Waiting for " + m.selectedHost.friendlyName + " H.264 + 48kHz AAC stream..."
    m.bufferingOverlay.visible = true

    content = CreateObject("roSGNode", "ContentNode")
    ts = CreateObject("roTimespan")
    cacheBust = Str(ts.TotalMilliseconds()).Trim()
    content.url = m.selectedHost.hlsUrl + "?t=" + cacheBust
    content.streamFormat = "hls"
    content.live = true
    content.title = m.selectedHost.friendlyName

    ' Ensure audio output is strictly unmuted for real-time FiOS / TV watching
    m.liveVideo.mute = false
    m.liveVideo.enableUI = false
    m.liveVideo.content = content
    m.liveVideo.control = "play"
end sub

sub onVideoStateChanged()
    st = m.liveVideo.state
    if st = "playing"
        m.liveVideo.mute = false
        m.bufferingOverlay.visible = false
        m.reconnectTimer.control = "stop"
    else if st = "buffering"
        m.bufferingOverlay.visible = true
    else if st = "error" or st = "finished"
        errDetail = ""
        if m.liveVideo.errorMsg <> invalid and m.liveVideo.errorMsg <> ""
            errDetail = " (" + m.liveVideo.errorMsg + ")"
        end if
        m.bufferingTitle.text = "Reconnecting Live Capture Feed + Audio..."
        m.bufferingSubtitle.text = "Syncing stream from " + m.selectedHost.friendlyName + errDetail
        m.bufferingOverlay.visible = true
        m.reconnectTimer.control = "stop"
        m.reconnectTimer.control = "start"
    end if
end sub

sub onReconnectTimerFire()
    if m.playerGroup.visible and m.selectedHost <> invalid
        startVideoPlayback()
    end if
end sub

sub onHostInfoUpdated()
    if m.pollTask = invalid then return
    info = m.pollTask.hostInfo
    if type(info) <> "roAssociativeArray" then return
    m.latestHostInfo = info

    phase = "idle"
    volumeLabel = "DECKWRITE"
    elapsedSec = 0
    durationSec = 0
    driveStr = ""

    if type(info.jobState) = "roAssociativeArray"
        js = info.jobState
        if type(js.phase) = "roString" then phase = js.phase
        if type(js.volumeLabel) = "roString" then volumeLabel = js.volumeLabel
        if js.elapsedSeconds <> invalid then elapsedSec = Int(js.elapsedSeconds)
        if js.durationSeconds <> invalid then durationSec = Int(js.durationSeconds)
        if type(js.drive) = "roString" then driveStr = js.drive
    end if

    phaseLower = LCase(phase)
    if phaseLower = "recording"
        m.hudPhaseBg.color = "#991B1B"
        m.hudPhaseLabel.color = "#FECACA"
        m.hudPhaseLabel.text = "REC  " + formatClock(elapsedSec) + " / " + formatClock(durationSec)
    else if phaseLower = "formatting" or phaseLower = "authoring" or phaseLower = "burning" or phaseLower = "cleaning"
        m.hudPhaseBg.color = "#78350F"
        m.hudPhaseLabel.color = "#FDE68A"
        m.hudPhaseLabel.text = UCase(phaseLower) + " · " + volumeLabel
    else
        m.hudPhaseBg.color = "#064E3B"
        m.hudPhaseLabel.color = "#6EE7B7"
        m.hudPhaseLabel.text = "LIVE MONITOR · AUDIO ON"
    end if

    audioDesc = "48kHz Stereo AAC"
    videoDesc = "Capture Card"
    if type(info.previewState) = "roAssociativeArray"
        ps = info.previewState
        if ps.browserStreamRecent = true
            videoDesc = "Browser Capture"
        else if type(ps.videoDevice) = "roString" and ps.videoDevice <> ""
            videoDesc = ps.videoDevice
        end if
        if type(ps.audioDevice) = "roString" and ps.audioDevice <> ""
            audioDesc = ps.audioDevice + " (48kHz AAC)"
        end if
    end if

    srcText = "Video: " + videoDesc + "  ·  Audio: " + audioDesc
    if driveStr <> "" then srcText = srcText + "  ·  Drive: " + driveStr
    m.hudSourceLabel.text = srcText
end sub

function formatClock(totalSec as integer) as string
    if totalSec < 0 then totalSec = 0
    hrs = Int(totalSec / 3600)
    mins = Int((totalSec mod 3600) / 60)
    secs = totalSec mod 60
    return pad2(hrs) + ":" + pad2(mins) + ":" + pad2(secs)
end function

function pad2(n as integer) as string
    s = Str(n).Trim()
    if Len(s) < 2 then return "0" + s
    return s
end function

' =========================================================
' HUD OVERLAY & AUDIO / CAPTURE INPUT SWITCHER
' =========================================================

sub showHud(autoHide as boolean)
    m.hudVisible = true
    m.hudGroup.visible = true
    m.hudTimer.control = "stop"
    if autoHide
        m.hudTimer.control = "start"
    end if
    updateHudButtonVisuals()
    if m.playerGroup.visible and not m.sourcePickerGroup.visible
        if m.hudBtnIndex = 0
            m.hudResyncBtn.SetFocus(true)
        else if m.hudBtnIndex = 1
            m.hudAudioBtn.SetFocus(true)
        else
            m.hudSwitchBtn.SetFocus(true)
        end if
    end if
end sub

sub hideHud()
    m.hudVisible = false
    m.hudGroup.visible = false
    m.hudTimer.control = "stop"
    if m.playerGroup.visible and not m.sourcePickerGroup.visible
        m.playerFocusTarget.SetFocus(true)
    end if
end sub

sub onHudTimerFire()
    if m.playerGroup.visible and not m.sourcePickerGroup.visible
        hideHud()
    end if
end sub

sub updateHudButtonVisuals()
    buttons = [
        { ring: m.hudResyncRing, bg: m.hudResyncBg, lbl: m.hudResyncLabel, text: "Resync Live A/V" },
        { ring: m.hudAudioRing,  bg: m.hudAudioBg,  lbl: m.hudAudioLabel,  text: "Audio / Capture Input" },
        { ring: m.hudSwitchRing, bg: m.hudSwitchBg, lbl: m.hudSwitchLabel, text: "Switch Computer" }
    ]
    for i = 0 to buttons.Count() - 1
        if i = m.hudBtnIndex
            buttons[i].ring.visible = true
            buttons[i].bg.color = "#10B981"
            buttons[i].lbl.color = "#06130E"
            buttons[i].lbl.text = ">  " + buttons[i].text
        else
            buttons[i].ring.visible = false
            buttons[i].bg.color = "#141923"
            buttons[i].lbl.color = "#CBD5E1"
            buttons[i].lbl.text = buttons[i].text
        end if
    end for
end sub

sub openSourceSwitcher()
    m.hudTimer.control = "stop"
    m.sourceChoices = []
    listRoot = CreateObject("roSGNode", "ContentNode")

    videos = []
    audios = []
    browserRecent = false
    if type(m.latestHostInfo) = "roAssociativeArray"
        if type(m.latestHostInfo.capabilities) = "roAssociativeArray"
            if type(m.latestHostInfo.capabilities.linuxVideoDevices) = "roArray"
                videos = m.latestHostInfo.capabilities.linuxVideoDevices
            end if
            if type(m.latestHostInfo.capabilities.linuxAudioDevices) = "roArray"
                audios = m.latestHostInfo.capabilities.linuxAudioDevices
            end if
        end if
        if type(m.latestHostInfo.previewState) = "roAssociativeArray"
            browserRecent = (m.latestHostInfo.previewState.browserStreamRecent = true)
        end if
    end if

    if videos.Count() > 0
        defaultVid = videos[0].device
        for each v in videos
            for each a in audios
                item = CreateObject("roSGNode", "ContentNode")
                item.title = a.label + "  [" + v.name + "]"
                listRoot.appendChild(item)
                m.sourceChoices.Push({
                    kind: "switch",
                    videoDevice: v.device,
                    audioDevice: a.id,
                    audioBackend: a.backend,
                    label: a.label
                })
            end for
            itemSilent = CreateObject("roSGNode", "ContentNode")
            itemSilent.title = "Video Only (No Hardware Audio)  [" + v.name + "]"
            listRoot.appendChild(itemSilent)
            m.sourceChoices.Push({
                kind: "switch",
                videoDevice: defaultVid,
                audioDevice: "",
                audioBackend: "pulse",
                label: "Silent"
            })
        end for
        m.sourceSubtitleLabel.text = "Select the FiOS / capture card audio device to stream live:"
    else
        itemInfo = CreateObject("roSGNode", "ContentNode")
        if browserRecent
            itemInfo.title = "Browser Capture Active on PC - Resync Stream"
        else
            itemInfo.title = "No Direct Hardware Capture Card Detected on PC - Resync Stream"
        end if
        listRoot.appendChild(itemInfo)
        m.sourceChoices.Push({ kind: "resync" })
        m.sourceSubtitleLabel.text = "Direct capture devices appear here when plugged into the PC."
    end if

    m.sourceList.content = listRoot
    m.sourcePickerGroup.visible = true
    m.sourceList.SetFocus(true)
end sub

sub closeSourceSwitcher()
    m.sourcePickerGroup.visible = false
    showHud(true)
end sub

sub onSourceItemSelected()
    idx = m.sourceList.itemSelected
    if idx < 0 or idx >= m.sourceChoices.Count() then return
    choice = m.sourceChoices[idx]
    closeSourceSwitcher()

    if choice.kind = "resync"
        startVideoPlayback()
        showToast("Resynced Live A/V Stream")
        return
    end if

    if m.selectedHost = invalid then return
    payload = {
        videoDevice: choice.videoDevice,
        audioDevice: choice.audioDevice,
        audioBackend: choice.audioBackend
    }

    showToast("Switching audio to " + choice.label + "...")
    task = CreateObject("roSGNode", "SourceSwitchTask")
    task.baseUrl = m.selectedHost.baseUrl
    task.actionType = "source"
    task.payloadJson = FormatJson(payload)
    task.observeField("actionResult", "onSourceSwitchResult")
    m.switchTask = task
    task.control = "run"
end sub

sub onSourceSwitchResult()
    if m.switchTask = invalid then return
    res = m.switchTask.actionResult
    if type(res) <> "roAssociativeArray" then return
    if res.ok = true
        showToast("Audio / Capture Input Updated")
        if res.reloadStream = true
            startVideoPlayback()
        end if
    else
        errMsg = "Unable to switch input"
        if type(res.message) = "roString" and res.message <> "" then errMsg = res.message
        showToast(errMsg)
    end if
end sub

sub showToast(msg as string)
    m.toastLabel.text = msg
    m.toastGroup.visible = true
    m.toastTimer.control = "stop"
    m.toastTimer.control = "start"
end sub

sub onToastTimerFire()
    m.toastGroup.visible = false
end sub

' =========================================================
' REMOTE CONTROL KEY HANDLING
' =========================================================

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return false

    ' ---- PICKER SCREEN KEYBOARD / D-PAD ----
    if m.pickerGroup.visible
        if key = "options"
            startDiscoveryScan()
            return true
        end if

        if m.pickerFocusZone = "list"
            if key = "down"
                if m.hosts.Count() = 0 or m.hostList.itemFocused < 0 or m.hostList.itemFocused >= m.hosts.Count() - 1
                    m.pickerFocusZone = "rescan"
                    applyPickerFocus()
                    return true
                end if
            else if key = "right" or key = "left"
                m.pickerFocusZone = "rescan"
                applyPickerFocus()
                return true
            end if
        else if m.pickerFocusZone = "rescan"
            if key = "right"
                m.pickerFocusZone = "manual"
                applyPickerFocus()
                return true
            else if key = "left"
                m.pickerFocusZone = "manual"
                applyPickerFocus()
                return true
            else if key = "up" and m.hosts.Count() > 0
                m.pickerFocusZone = "list"
                applyPickerFocus()
                return true
            else if key = "OK"
                startDiscoveryScan()
                return true
            end if
        else if m.pickerFocusZone = "manual"
            if key = "left" or key = "right"
                m.pickerFocusZone = "rescan"
                applyPickerFocus()
                return true
            else if key = "up" and m.hosts.Count() > 0
                m.pickerFocusZone = "list"
                applyPickerFocus()
                return true
            else if key = "OK"
                openManualIpDialog()
                return true
            end if
        end if
        return false
    end if

    ' ---- SOURCE SWITCHER MODAL ----
    if m.sourcePickerGroup.visible
        if key = "back" or key = "options"
            closeSourceSwitcher()
            return true
        end if
        return false
    end if

    ' ---- LIVE VIDEO + AUDIO PLAYER ----
    if m.playerGroup.visible
        if key = "back"
            closePlayerToPicker()
            return true
        end if

        if key = "options"
            openSourceSwitcher()
            return true
        end if

        if key = "play" or key = "replay"
            showToast("Jumping to Live A/V Edge...")
            startVideoPlayback()
            return true
        end if

        if not m.hudVisible
            if key = "OK" or key = "up" or key = "down" or key = "left" or key = "right"
                showHud(true)
                return true
            end if
        else
            if key = "left"
                m.hudBtnIndex = m.hudBtnIndex - 1
                if m.hudBtnIndex < 0 then m.hudBtnIndex = 2
                showHud(true)
                return true
            else if key = "right"
                m.hudBtnIndex = (m.hudBtnIndex + 1) mod 3
                showHud(true)
                return true
            else if key = "up" or key = "down"
                hideHud()
                return true
            else if key = "OK"
                if m.hudBtnIndex = 0
                    showToast("Resyncing Live A/V...")
                    startVideoPlayback()
                    showHud(true)
                else if m.hudBtnIndex = 1
                    openSourceSwitcher()
                else if m.hudBtnIndex = 2
                    closePlayerToPicker()
                end if
                return true
            end if
        end if
    end if

    return false
end function
