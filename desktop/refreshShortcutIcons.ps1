# Windows 7 keeps the old executable's icon cached when an upgrade preserves
# the .lnk. Reference the packaged artwork directly, keeping the link in place.
param(
    [Parameter(Mandatory = $true)][string]$ExecutablePath,
    [string]$DesktopLink,
    [string]$MenuLink,
    [switch]$CurrentUser
)

$ErrorActionPreference = 'Stop'
$exe = [IO.Path]::GetFullPath($ExecutablePath)
$icon = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'assets\labshield-icon.ico'
if (-not [IO.File]::Exists($exe) -or -not [IO.File]::Exists($icon)) { return }

$links = @($DesktopLink, $MenuLink)
if ($CurrentUser) {
    $name = [IO.Path]::GetFileNameWithoutExtension($exe) + '.lnk'
    if (-not $DesktopLink) { $links += Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) $name }
    if (-not $MenuLink) { $links += Join-Path ([Environment]::GetFolderPath('Programs')) $name }
    $pinned = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
    if ([IO.Directory]::Exists($pinned)) {
        $links += [IO.Directory]::GetFiles($pinned, 'LabShield*.lnk')
    }
}

$shell = $null
$changed = @()
foreach ($file in $links) {
    if (-not [IO.File]::Exists($file) -or [IO.Path]::GetExtension($file) -ne '.lnk') { continue }
    try {
        if (-not $shell) { $shell = New-Object -ComObject WScript.Shell }
        $link = $shell.CreateShortcut($file)
        if ($link.TargetPath -ne $exe) { continue }
        $oldIcon = ($link.IconLocation -replace ',\s*0$', '').Trim('"')
        # Preserve user-selected artwork and leave already repaired links alone.
        if ($oldIcon -and $oldIcon -ne $exe) { continue }
        $link.IconLocation = "$icon,0"
        $link.Save()
        $changed += $file
    } catch { [Console]::Error.WriteLine($_.Exception.Message) }
}

if ($changed.Count) {
    # Notify Explorer of just the updated items. No cache deletion or shell restart.
    if (-not ('LabShieldShortcutNotify' -as [type])) {
        Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class LabShieldShortcutNotify {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    public static extern void SHChangeNotify(int action, uint flags, string path, System.IntPtr unused);
}
'@
    }
    foreach ($file in $changed) {
        [LabShieldShortcutNotify]::SHChangeNotify(0x2000, 0x0005, $file, [IntPtr]::Zero)
    }
}
