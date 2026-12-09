# Read-only service ownership checks shared by the Windows launcher and stopper.
$bookingCheckoutRoot = Split-Path $PSScriptRoot -Parent
$bookingProcessDirectory = Join-Path $bookingCheckoutRoot '.booking-runtime'
$bookingServicePorts = [ordered]@{ typhoon = 8081; fastapi = 8000; vite = 5173 }

function Get-BookingListener([int]$Port) {
    $listenerIds = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
    if ($listenerIds.Count -gt 1) { throw "Multiple processes hold port $Port." }
    if ($listenerIds.Count -eq 1) { Get-Process -Id $listenerIds[0] -ErrorAction SilentlyContinue }
}

function Test-BookingChildProcess([int]$ListenerId, [int]$RootId) {
    while ($ListenerId -gt 0) {
        if ($ListenerId -eq $RootId) { return $true }
        $entry = Get-CimInstance Win32_Process -Filter "ProcessId=$ListenerId"
        if (!$entry -or $entry.ParentProcessId -eq $ListenerId) { return $false }
        $ListenerId = $entry.ParentProcessId
    }
    return $false
}

function Get-BookingOwnedProcess([string]$Name) {
    $statePath = Join-Path $bookingProcessDirectory "$Name.json"
    if (!(Test-Path -LiteralPath $statePath -PathType Leaf)) { return }
    $record = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($record.checkout -ne $bookingCheckoutRoot) { return }
    $process = Get-Process -Id $record.processId -ErrorAction SilentlyContinue
    if ($process -and ([string]$process.StartTime.ToUniversalTime().Ticks -eq $record.started)) { $process }
}

function Save-BookingProcess([string]$Name, [System.Diagnostics.Process]$Process) {
    @{
        checkout = $bookingCheckoutRoot
        processId = $Process.Id
        started = [string]$Process.StartTime.ToUniversalTime().Ticks
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $bookingProcessDirectory "$Name.json") -Encoding UTF8
}

function Assert-BookingPort([string]$Name) {
    $port = $bookingServicePorts[$Name]
    $listener = Get-BookingListener $port
    if (!$listener) { return }
    $ownedProcess = Get-BookingOwnedProcess $Name
    if (!$ownedProcess -or $ownedProcess.Id -ne $listener.Id) {
        throw "Port $port is held by PID $($listener.Id), which was not started by this checkout. See README.md under Stop or switch checkouts."
    }
}
