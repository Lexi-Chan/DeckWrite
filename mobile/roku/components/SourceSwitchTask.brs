sub init()
    m.top.functionName = "runAction"
end sub

sub runAction()
    baseUrl = m.top.baseUrl
    actionType = m.top.actionType
    payloadJson = m.top.payloadJson
    if baseUrl = invalid or baseUrl = ""
        m.top.actionResult = { ok: false, message: "No host selected.", reloadStream: false }
        return
    end if

    endpoint = ""
    reloadStream = false
    if actionType = "source"
        endpoint = "/api/remote/roku/source"
        reloadStream = true
    else if actionType = "eject"
        endpoint = "/api/disc/eject"
    else if actionType = "stop"
        endpoint = "/api/job/stop"
    else
        m.top.actionResult = { ok: false, message: "Unknown action.", reloadStream: false }
        return
    end if

    xfer = CreateObject("roUrlTransfer")
    if xfer = invalid
        m.top.actionResult = { ok: false, message: "Network transfer unavailable.", reloadStream: false }
        return
    end if
    port = CreateObject("roMessagePort")
    xfer.SetUrl(baseUrl + endpoint)
    xfer.AddHeader("Content-Type", "application/json")
    xfer.RetainBodyOnError(true)
    xfer.SetMessagePort(port)
    if not xfer.AsyncPostFromString(payloadJson)
        m.top.actionResult = { ok: false, message: "Failed to send command.", reloadStream: false }
        return
    end if

    msg = wait(6000, port)
    if type(msg) = "roUrlEvent"
        code = msg.GetResponseCode()
        body = msg.GetString()
        parsed = ParseJson(body)
        if code >= 200 and code < 300
            m.top.actionResult = { ok: true, message: "Updated capture stream.", reloadStream: reloadStream }
            return
        end if
        errMsg = "Request failed (" + StrI(code).Trim() + ")"
        if type(parsed) = "roAssociativeArray" and type(parsed.error) = "roString"
            errMsg = parsed.error
        end if
        m.top.actionResult = { ok: false, message: errMsg, reloadStream: false }
        return
    end if
    xfer.AsyncCancel()
    m.top.actionResult = { ok: false, message: "Request timed out.", reloadStream: false }
end sub
