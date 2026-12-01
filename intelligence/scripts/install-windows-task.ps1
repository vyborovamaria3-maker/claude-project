[CmdletBinding()]
param(
    [switch]$Uninstall,
    [string]$TaskName = "POTAPoff Intelligence Supervisor"
)

$ErrorActionPreference = "Stop"

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Scheduled task removed (if it existed): $TaskName"
    exit 0
}

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw "Node.js 22+ was not found on PATH."
}
$nodeVersion = (& $nodeCommand.Source --version 2>$null)
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.') {
    throw "Unable to determine the Node.js version."
}
if ([int]$Matches[1] -lt 22) {
    throw "Node.js 22 or newer is required."
}

$intelligenceRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$supervisorPath = Join-Path $intelligenceRoot "scripts\supervise.mjs"
if (-not (Test-Path -LiteralPath $supervisorPath -PathType Leaf)) {
    throw "Intelligence supervisor entrypoint was not found."
}

$requiredVariables = @(
    "INTELLIGENCE_DATABASE_URL",
    "X_SOURCE_DATABASE_URL",
    "TG_SOURCE_DATABASE_URL",
    "SOLANA_TRADE_DB_PATH",
    "ALCHEMY_SOLANA_RPC_URL",
    "INTELLIGENCE_ETL_ENABLED",
    "INTELLIGENCE_SUPERVISOR_ENABLED",
    "INTELLIGENCE_PRODUCERS_ENABLED",
    "INTELLIGENCE_X_MINT_VERIFIER_ENABLED",
    "INTELLIGENCE_TG_TOKEN_RESOLVER_ENABLED",
    "X_INTELLIGENCE_OUTBOX_ENABLED",
    "X_INTELLIGENCE_TOKEN_LINKS_ENABLED",
    "X_INTELLIGENCE_MINT_VERIFY_ENABLED",
    "TG_INTELLIGENCE_OUTBOX_ENABLED",
    "TG_INTELLIGENCE_TOKEN_LINKS_ENABLED"
)

$missing = @()
foreach ($name in $requiredVariables) {
    $userValue = [Environment]::GetEnvironmentVariable($name, "User")
    $machineValue = [Environment]::GetEnvironmentVariable($name, "Machine")
    if ([string]::IsNullOrWhiteSpace($userValue) -and [string]::IsNullOrWhiteSpace($machineValue)) {
        $missing += $name
    }
}
if ($missing.Count -gt 0) {
    throw ("Persist the required User/Machine environment variables before installing the task: " + ($missing -join ", "))
}

$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $nodeCommand.Source -Argument ('"' + $supervisorPath + '" --sources x,tg,blockchain') -WorkingDirectory $intelligenceRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description "Opt-in local X/TG/Blockchain Intelligence outbox delivery and bounded mint verification." -Force | Out-Null

Write-Output "Scheduled task registered for the current user. It starts at the next logon."
Write-Output "No database migration, provider request, or production deployment was performed by this installer."
