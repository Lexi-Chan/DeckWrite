sub init()
    m.focusFrameBg = m.top.findNode("focusFrameBg")
    m.cardBg = m.top.findNode("cardBg")
    m.accentBar = m.top.findNode("accentBar")
    m.nameLabel = m.top.findNode("nameLabel")
    m.metaLabel = m.top.findNode("metaLabel")
    m.statusBg = m.top.findNode("statusBg")
    m.statusLabel = m.top.findNode("statusLabel")
    m.watchPillBg = m.top.findNode("watchPillBg")
    m.captureHintLabel = m.top.findNode("captureHintLabel")
    m.subInfoText = "Press OK to Watch Live A/V"
    onFocusChanged()
end sub

sub onContentChanged()
    item = m.top.itemContent
    if item = invalid then return

    m.nameLabel.text = item.title
    m.metaLabel.text = item.description

    phase = item.phase
    if phase = invalid then phase = "idle"
    phaseLower = LCase(phase)

    if phaseLower = "recording"
        m.accentBar.color = "#E11D48"
        m.statusBg.color = "#7F1D1D"
        m.statusLabel.color = "#FECACA"
        m.statusLabel.text = "LIVE RECORDING"
    else if phaseLower = "formatting" or phaseLower = "authoring" or phaseLower = "burning" or phaseLower = "cleaning"
        m.accentBar.color = "#D97706"
        m.statusBg.color = "#78350F"
        m.statusLabel.color = "#FDE68A"
        m.statusLabel.text = UCase(phaseLower)
    else if item.captureReady = true
        m.accentBar.color = "#10B981"
        m.statusBg.color = "#064E3B"
        m.statusLabel.color = "#6EE7B7"
        m.statusLabel.text = "CAPTURE READY"
    else
        m.accentBar.color = "#475569"
        m.statusBg.color = "#1E293B"
        m.statusLabel.color = "#CBD5E1"
        m.statusLabel.text = "STANDBY"
    end if

    if item.subInfo <> invalid and item.subInfo <> ""
        m.subInfoText = item.subInfo
    else
        m.subInfoText = "Press OK to Watch Live A/V"
    end if
    onFocusChanged()
end sub

sub onFocusChanged()
    focused = (m.top.itemHasFocus = true) or (m.top.focusPercent > 0.5)
    if focused
        m.focusFrameBg.visible = true
        m.focusFrameBg.color = "#FFFFFF"
        m.cardBg.color = "#16382E"
        m.nameLabel.color = "#FFFFFF"
        m.metaLabel.color = "#D1FAE5"
        m.watchPillBg.visible = true
        m.captureHintLabel.translation = [1460, 68]
        m.captureHintLabel.width = 230
        m.captureHintLabel.horizAlign = "center"
        m.captureHintLabel.text = ">  WATCH LIVE"
        m.captureHintLabel.color = "#06130E"
    else
        m.focusFrameBg.visible = false
        m.cardBg.color = "#11141A"
        m.nameLabel.color = "#CBD5E1"
        m.metaLabel.color = "#64748B"
        m.watchPillBg.visible = false
        m.captureHintLabel.translation = [1180, 66]
        m.captureHintLabel.width = 510
        m.captureHintLabel.horizAlign = "right"
        m.captureHintLabel.text = m.subInfoText
        m.captureHintLabel.color = "#94A3B8"
    end if
end sub
