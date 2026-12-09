$ErrorActionPreference = 'Stop'

$logs = Join-Path $env:LOCALAPPDATA 'RoomBookingLLM'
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
    if (Test-Endpoint $HealthUrl $ExpectedStatus) {
        Write-Host "$Name is already ready."
        return
    }
    if (!(Test-Path -LiteralPath $Executable -PathType Leaf)) {
        throw "Missing executable for ${Name}: $Executable"
    }

    Write-Host "Starting $Name..."
    $stderr = Join-Path $logs "$Name.err"
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -WorkingDirectory $Directory `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "$Name.out") -RedirectStandardError $stderr
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        if ($process.HasExited) {
            throw "$Name exited with code $($process.ExitCode). See $stderr"
        }
        if (Test-Endpoint $HealthUrl $ExpectedStatus) {
            Write-Host "$Name is ready."
            return
        }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "$Name did not become ready. See $stderr"
}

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
$modelDirectory = Join-Path $logs 'b12969-vulkan'
$modelServer = Join-Path $modelDirectory 'llama-server.exe'
$model = Join-Path $logs 'typhoon2.5-qwen3-4b-q4_k_m.gguf'
$template = Join-Path $logs 'booking-tool-chat.jinja'
$adapter = Join-Path $PSScriptRoot 'model-fine-tuning\thai-lexicon\adapter-r8\adapter-f16.gguf'
$adapterHash = '3a9cb54906be10d94a00e6650b89cf9991d20c2726bf9e1f4bffbaafb678e2ba'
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
$listeners = @(Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
    $listenerIds = @($listeners.OwningProcess | Sort-Object -Unique)
    if ($listenerIds.Count -ne 1) { throw 'Several processes are listening on port 8081.' }
    $modelProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($listenerIds[0])"
    if ($modelProcess.ExecutablePath -ne $modelServer -or
        !$modelProcess.CommandLine.Contains("--model `"$model`"") -or
        !$modelProcess.CommandLine.Contains("--chat-template-file `"$template`"")) {
        throw 'Port 8081 is held by a process that does not match the project Typhoon model and template.'
    }
    if (!(Test-Endpoint "$modelUrl/health") -or !(Test-TyphoonAdapter)) {
        Write-Host 'Restarting the project Typhoon server with the verified adapter.'
        Stop-Process -Id $modelProcess.ProcessId -ErrorAction Stop
        Wait-Process -Id $modelProcess.ProcessId -Timeout 15 -ErrorAction SilentlyContinue
    }
}
Start-ServiceProcess 'typhoon' $modelServer $modelArguments $modelDirectory "$modelUrl/health" -TimeoutSeconds 120
if (!(Test-TyphoonAdapter)) { throw 'Typhoon did not report the expected adapter at scale 1.0.' }
Write-Host "Typhoon adapter verified at scale $adapterScale (SHA-256 $adapterHash)."

$env:BOOKING_LLM_URL = "$modelUrl/v1/chat/completions"
$env:BOOKING_LLM_MODEL = 'typhoon-ai/typhoon2.5-qwen3-4b'
$env:BOOKING_API_URL = $apiUrl
$backend = Join-Path $PSScriptRoot 'backend'
$python = Join-Path $backend '.venv\Scripts\python.exe'
Start-ServiceProcess 'fastapi' $python '-m app' $backend "$apiUrl/openapi.json"
$contract = Invoke-RestMethod "$apiUrl/openapi.json"
if (!$contract.paths.'/api/chat'.post) { throw "$apiUrl does not serve the booking chat API." }

$frontend = Join-Path $PSScriptRoot 'frontend'
$vite = Join-Path $frontend 'node_modules\vite\bin\vite.js'
if (!(Test-Path -LiteralPath $vite -PathType Leaf)) {
    throw "Frontend dependencies are missing. Run npm.cmd ci in $frontend first."
}
$node = (Get-Command node.exe).Source
Start-ServiceProcess 'vite' $node 'node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort' `
    $frontend "$webUrl/api/resources" -ExpectedStatus 401

Write-Host ""
Write-Host "Open $webUrl and choose Booking chat after signing in."
Write-Host "Logs: $logs"
