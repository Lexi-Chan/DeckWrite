sub init()
    m.top.functionName = "pollLoop"
end sub

sub pollLoop()
    while m.top.active = true
        baseUrl = m.top.baseUrl
        if baseUrl <> invalid and baseUrl <> ""
            pingData = httpGetJson(baseUrl + "/api/remote/roku/ping", 1500)
            if pingData <> invalid
                m.top.pingResult = pingData
            end if

            infoData = httpGetJson(baseUrl + "/api/remote/info", 1800)
            if infoData <> invalid
                m.top.hostInfo = infoData
            end if
        end if
        Sleep(2200)
    end while
end sub

function httpGetJson(url as string, timeoutMs as integer) as object
    xfer = CreateObject("roUrlTransfer")
    if xfer = invalid then return invalid
    port = CreateObject("roMessagePort")
    xfer.SetUrl(url)
    xfer.SetMessagePort(port)
    if not xfer.AsyncGetToString() then return invalid

    msg = wait(timeoutMs, port)
    if type(msg) = "roUrlEvent" and msg.GetResponseCode() = 200
        parsed = ParseJson(msg.GetString())
        if type(parsed) = "roAssociativeArray" then return parsed
    else
        xfer.AsyncCancel()
    end if
    return invalid
end function
