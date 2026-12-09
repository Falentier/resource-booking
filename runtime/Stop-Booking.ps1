$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Booking-Processes.ps1')

foreach ($name in @('vite', 'fastapi', 'typhoon')) {
    $process = Get-BookingOwnedProcess $name
    if ($process) {
        Stop-Process -InputObject $process -ErrorAction Stop
        Wait-Process -InputObject $process -Timeout 15 -ErrorAction Stop
        Write-Host "Stopped $name from this checkout."
    } else {
        Write-Host "No running $name process recorded for this checkout."
    }
    $statePath = Join-Path $bookingProcessDirectory "$name.json"
    if (Test-Path -LiteralPath $statePath -PathType Leaf) {
        Remove-Item -LiteralPath $statePath
    }
}
