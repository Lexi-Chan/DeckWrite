sub init()
    m.cardBg = m.top.findNode("cardBg")
    m.cardBorderTop = m.top.findNode("cardBorderTop")
    m.cardBorderBottom = m.top.findNode("cardBorderBottom")
    m.accentBar = m.top.findNode("accentBar")
    m.nameLabel = m.top.findNode("nameLabel")
    m.metaLabel = m.top.findNode("metaLabel")
    m.statusBg = m.top.findNode("statusBg")
    m.statusLabel = m.top.findNode("statusLabel")
    m.captureHintLabel = m.top.findNode("captureHintLabel")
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
        m.captureHintLabel.text = item.subInfo
    else
        m.captureHintLabel.text = "Press OK to Watch Live A/V"
    end if
end sub

sub onFocusChanged()
    focused = m.top.itemHasFocus
    fp = m.top.focusPercent
    if focused or fp > 0.5
        m.cardBg.color = "#1A2230"
        m.cardBorderTop.color = "#10B981"
        m.cardBorderBottom.color = "#10B981"
        m.captureHintLabel.color = "#FFFFFF"
    else
        m.cardBg.color = "#12151B"
        m.cardBorderTop.color = "#222834"
        m.cardBorderBottom.color = "#222834"
        m.captureHintLabel.color = "#94A3B8"
    end if
end sub
