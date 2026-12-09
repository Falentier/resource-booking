. (Join-Path $PSScriptRoot 'Booking-Processes.ps1')
$ErrorActionPreference = 'Stop'

$modelFiles = Join-Path $env:LOCALAPPDATA 'RoomBookingLLM'
$logs = $bookingProcessDirectory
$postgresDir = Join-Path $env:LOCALAPPDATA 'RoomBookingPostgres'
$postgresBin = 'C:\Program Files\PostgreSQL\19\bin'
$pgReady = Join-Path $postgresBin 'pg_isready.exe'
$pgCtl = Join-Path $postgresBin 'pg_ctl.exe'
$modelUrl = 'http://127.0.0.1:8081'
$apiUrl = 'http://127.0.0.1:8000'
$webUrl = 'http://127.0.0.1:5173'

function Test-Endpoint([string]$Url, [int]$ExpectedStatus = 200) {
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
        return [int]$response.StatusCode -eq $ExpectedStatus
    } catch {
        $response = $_.Exception.Response
        return ($null -ne $response) -and ([int]$response.StatusCode -eq $ExpectedStatus)
    }
}

function Start-ServiceProcess {
    param(
        [string]$Name, [string]$Executable, [string]$Arguments, [string]$Directory,
        [string]$HealthUrl, [int]$ExpectedStatus = 200, [int]$TimeoutSeconds = 45
    )
    $port = $bookingServicePorts[$Name]
    $existing = Get-BookingListener $port
    if ($existing) {
        Assert-BookingPort $Name
        if (!(Test-Endpoint $HealthUrl $ExpectedStatus)) {
            throw "$Name on port $port is not ready. Run .\runtime\Stop-Booking.ps1 from the repository root and retry."
        }
        Write-Host "$Name is already ready for this checkout."
        return
    }

    Write-Host "Starting $Name..."
    $stderr = Join-Path $logs "$Name.err"
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory $Directory `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "$Name.out") -RedirectStandardError $stderr
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    try {
        do {
            if ($process.HasExited) {
                throw "$Name exited with code $($process.ExitCode). See $stderr"
            }
            $listener = Get-BookingListener $port
            if ($listener -and (Test-BookingChildProcess $listener.Id $process.Id) -and (Test-Endpoint $HealthUrl $ExpectedStatus)) {
                Save-BookingProcess $Name $listener
                Write-Host "$Name is ready."
                return
            }
            Start-Sleep -Milliseconds 500
        } while ((Get-Date) -lt $deadline)
        throw "$Name did not become ready. See $stderr"
    } catch {
        $listener = Get-BookingListener $port
        if ($listener -and (Test-BookingChildProcess $listener.Id $process.Id)) {
            Stop-Process -InputObject $listener -ErrorAction SilentlyContinue
        }
        if (!$process.HasExited) { Stop-Process -InputObject $process -ErrorAction SilentlyContinue }
        throw
    }
}

foreach ($name in $bookingServicePorts.Keys) { Assert-BookingPort $name }

$backend = Join-Path $bookingCheckoutRoot 'backend'
$python = Join-Path $backend '.venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $python -PathType Leaf)) {
    throw 'Backend environment is missing. Follow README.md step 1 from the repository root.'
}
$frontend = Join-Path $bookingCheckoutRoot 'frontend'
$vite = Join-Path $frontend 'node_modules\vite\bin\vite.js'
if (!(Test-Path -LiteralPath $vite -PathType Leaf)) {
    throw 'Frontend dependencies are missing. Run npm.cmd ci --prefix .\frontend from the repository root.'
}
$node = (Get-Command node.exe).Source
if (!(Test-Path -LiteralPath $pgReady -PathType Leaf)) {
    throw "PostgreSQL tools are missing from $postgresBin. See README.md for local setup."
}
& $pgReady -q -h 127.0.0.1 -p 55432
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Starting PostgreSQL...'
    & $pgCtl start -D (Join-Path $postgresDir 'data') -l (Join-Path $postgresDir 'postgres.log') -w
    if ($LASTEXITCODE -ne 0) { throw "PostgreSQL did not start. See $postgresDir\postgres.log" }
}
Write-Host 'PostgreSQL is ready.'

New-Item -ItemType Directory -Path $logs -Force | Out-Null
$modelDirectory = Join-Path $modelFiles 'b12969-vulkan'
$modelServer = Join-Path $modelDirectory 'llama-server.exe'
$model = Join-Path $modelFiles 'typhoon2.5-qwen3-4b-q4_k_m.gguf'
$template = Join-Path $PSScriptRoot 'booking-tool-chat.jinja'
$adapter = Join-Path $bookingCheckoutRoot 'model-fine-tuning\device-variants\adapter-r8\adapter-f16.gguf'
$adapterHash = 'fb8e20cfd7d1a3c1c165e194c64c9c0cdda4e795e7e1b43646e16382275f58e6'
$adapterScale = 1.0
foreach ($file in @($modelServer, $model, $template, $adapter)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing Typhoon runtime file: $file" }
}
if ((Get-FileHash -LiteralPath $adapter -Algorithm SHA256).Hash -ne $adapterHash) {
    throw "Typhoon adapter SHA-256 mismatch: $adapter"
}

function Test-TyphoonAdapter {
    try {
        $loaded = @(Invoke-RestMethod "$modelUrl/lora-adapters" -TimeoutSec 3)
        return ($loaded.Count -eq 1) -and ($loaded[0].path -eq $adapter) -and ($loaded[0].scale -eq $adapterScale)
    } catch {
        return $false
    }
}

$baseArguments = '--model "{0}" --jinja --chat-template-file "{1}" --ctx-size 8192 --parallel 1 --gpu-layers 99 --host 127.0.0.1 --port 8081 --alias typhoon-ai/typhoon2.5-qwen3-4b' -f $model, $template
$modelArguments = '{0} --lora "{1}"' -f $baseArguments, $adapter
Start-ServiceProcess 'typhoon' $modelServer $modelArguments $modelDirectory "$modelUrl/health" -TimeoutSeconds 120
if (!(Test-TyphoonAdapter)) { throw 'Typhoon did not report the expected adapter at scale 1.0.' }
Write-Host "Typhoon adapter verified at scale $adapterScale (SHA-256 $adapterHash)."

$env:BOOKING_LLM_URL = "$modelUrl/v1/chat/completions"
$env:BOOKING_LLM_MODEL = 'typhoon-ai/typhoon2.5-qwen3-4b'
$env:BOOKING_API_URL = $apiUrl
$env:DATABASE_URL = 'host=127.0.0.1 port=55432 dbname=room_booking user=booking_app'
Remove-Item Env:PGPASSWORD, Env:PGPASSFILE -ErrorAction SilentlyContinue
Start-ServiceProcess 'fastapi' $python '-m app' $backend "$apiUrl/openapi.json"
$contract = Invoke-RestMethod "$apiUrl/openapi.json"
if (!$contract.paths.'/api/chat'.post) { throw "$apiUrl does not serve the booking chat API." }

Start-ServiceProcess 'vite' $node ('"{0}" --host 127.0.0.1 --port 5173 --strictPort' -f $vite) `
    $frontend "$webUrl/api/resources" -ExpectedStatus 401

Write-Host ""
Write-Host "Open $webUrl and choose Booking chat after signing in."
Write-Host "Logs: $logs"
