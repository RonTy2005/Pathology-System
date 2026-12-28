param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Install", "Uninstall", "Stop", "Start")]
    [string]$Mode,

    [Parameter(Mandatory = $false)]
    [string]$ExecutablePath = "",

    [Parameter(Mandatory = $false)]
    [string]$DataDir = ""
)

$ErrorActionPreference = "Continue"
$taskName = "LabShieldServerService"
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $programData = if ($env:ProgramData) { $env:ProgramData } else { "C:\ProgramData" }
    $DataDir = Join-Path $programData "LabShield Server"
}
$launcherPath = Join-Path $DataDir "run-headless-server.cmd"

function Stop-HeadlessServerProcesses {
    try {
        schtasks.exe /End /TN $taskName 2>$null | Out-Null
    } catch {}
    try {
        $procs = Get-WmiObject Win32_Process -Filter "Name = 'LabShield Server.exe'" -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            if ($p.CommandLine -and $p.CommandLine -like "*headless-server.js*") {
                Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

if ($Mode -eq "Stop") {
    Stop-HeadlessServerProcesses
    exit 0
}

if ($Mode -eq "Start") {
    schtasks.exe /Run /TN $taskName 2>$null | Out-Null
    exit 0
}

if ($Mode -eq "Uninstall") {
    Stop-HeadlessServerProcesses
    schtasks.exe /Delete /TN $taskName /F 2>$null | Out-Null
    if (Test-Path -LiteralPath $launcherPath) {
        Remove-Item -LiteralPath $launcherPath -Force -ErrorAction SilentlyContinue
    }
    exit 0
}

# Install mode: create shared ProgramData folder, launcher script, and SYSTEM boot task
if ([string]::IsNullOrWhiteSpace($ExecutablePath) -or -not (Test-Path -LiteralPath $ExecutablePath)) {
    Write-Error "ExecutablePath is required and must exist for Install mode."
    exit 1
}

$installDir = Split-Path -Parent $ExecutablePath
$headlessScript = Join-Path $installDir "resources\app\desktop\headless-server.js"
if (-not (Test-Path -LiteralPath $headlessScript)) {
    Write-Error "Headless server script not found: $headlessScript"
    exit 1
}

Stop-HeadlessServerProcesses

New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
# Ensure SYSTEM and local administrators have full control and normal users can read logs/data
& "$env:WINDIR\System32\icacls.exe" "$DataDir" /grant "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "Users:(OI)(CI)M" /T /Q 2>$null | Out-Null

# Small launcher script executed in Session 0 under NT AUTHORITY\SYSTEM.
# ELECTRON_RUN_AS_NODE=1 uses the bundled Electron binary with its compiled sqlite3 module.
$cmdLines = @(
    "@echo off",
    "setlocal",
    "set ""ELECTRON_RUN_AS_NODE=1""",
    "set ""LAB_LMS_DATA_DIR=$DataDir""",
    "set ""PORT=3000""",
    "set ""HOST=0.0.0.0""",
    """$ExecutablePath"" ""$headlessScript"""
)
Set-Content -LiteralPath $launcherPath -Value ($cmdLines -join "`r`n") -Encoding ASCII

# Register a boot-startup task running as SYSTEM (works before any Windows login).
schtasks.exe /Create /TN $taskName /TR "`"$launcherPath`"" /SC ONSTART /RU SYSTEM /RL HIGHEST /F | Out-Null

# On Windows 8/10/11, configure automatic restart on failure and remove execution time limit.
try {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $settings = $task.Settings
    $settings.ExecutionTimeLimit = "PT0S"
    $settings.DisallowStartIfOnBatteries = $false
    $settings.StopIfGoingOnBatteries = $false
    $settings.RestartCount = 999
    $settings.RestartInterval = "PT1M"
    $settings.StartWhenAvailable = $true
    Set-ScheduledTask -TaskName $taskName -Settings $settings -ErrorAction SilentlyContinue | Out-Null
} catch {
    # Older Windows versions (e.g. Windows 7) do not have the ScheduledTasks module.
}

# Start the background service immediately after installation.
schtasks.exe /Run /TN $taskName 2>$null | Out-Null
exit 0
