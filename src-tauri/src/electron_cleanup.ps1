$ErrorActionPreference = 'Stop'
$legacy = Join-Path $env:LOCALAPPDATA 'Programs\sg-client'
$native = Join-Path $env:LOCALAPPDATA 'SG-Client Native\sg-client.exe'
$uninstaller = Join-Path $legacy 'Uninstall SG-Client.exe'
$reg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\737350b6-a099-5eb2-b461-2c340e129327'
function Assert-PlainPath($p) {
    $cur = $p
    while ($cur) {
        if (Test-Path -LiteralPath $cur) {
            if ((Get-Item -LiteralPath $cur -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point refused' }
        }
        $parent = Split-Path -Path $cur -Parent
        if (!$parent -or $parent -eq $cur) { break }
        $cur = $parent
    }
}
function Assert-PlainTree($p) {
    Assert-PlainPath $p
    foreach ($entry in Get-ChildItem -LiteralPath $p -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point refused' }
        if ($entry.PSIsContainer) { Assert-PlainTree $entry.FullName }
    }
}
function Repair-Shortcuts {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($dir in @([Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs'))) {
        if (!$dir -or !(Test-Path -LiteralPath $dir)) { throw 'Shortcut directory unavailable' }
        $p = Join-Path $dir 'SG-Client.lnk'
        Assert-PlainPath $p
        $link = $shell.CreateShortcut($p)
        if ((Test-Path -LiteralPath $p) -and $link.TargetPath -and $link.TargetPath -ne $native -and !$link.TargetPath.StartsWith($legacy + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected shortcut target' }
        $link.TargetPath = $native
        $link.Arguments = ''
        $link.WorkingDirectory = Split-Path $native
        $link.IconLocation = "$native,0"
        $link.Save()
    }
}
Assert-PlainPath $native
if (!(Test-Path -LiteralPath $native -PathType Leaf)) { throw 'Native missing' }
Assert-PlainPath $legacy
if (Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($legacy + '\', [StringComparison]::OrdinalIgnoreCase) }) { throw 'Electron still running' }
# Only the exact per-user Electron product is eligible. No generic registry command execution.
if (Test-Path -LiteralPath $reg) {
    $entry = Get-ItemProperty -LiteralPath $reg
    if ($entry.DisplayName -ne 'SG-Client' -or $entry.DisplayVersion -notmatch '^1\.\d+\.\d+$' -or $entry.QuietUninstallString -ne ('"' + $uninstaller + '" /currentuser /S')) { throw 'Unexpected Electron registration' }
    Assert-PlainPath $uninstaller
    if (!(Test-Path -LiteralPath $uninstaller -PathType Leaf)) { throw 'Uninstaller missing' }
    Assert-PlainTree $legacy
    try {
        $p = Start-Process -FilePath $uninstaller -ArgumentList '/currentuser /S' -Wait -PassThru
        if ($p.ExitCode -ne 0) { throw 'Uninstaller failed' }
        if (Test-Path -LiteralPath $reg) { throw 'Electron registration remains' }
        if (Test-Path -LiteralPath (Join-Path $legacy 'SG-Client.exe')) { throw 'Electron executable remains' }
    } finally { Repair-Shortcuts }
} elseif (Test-Path -LiteralPath $legacy) { throw 'Unregistered Electron directory; manual review required' }
Repair-Shortcuts
# Never remove Roaming, game, instances, session.dat, or Preview data.
$cache = Join-Path $env:LOCALAPPDATA 'sg-client-updater'
if (Test-Path -LiteralPath $cache) {
    Assert-PlainTree $cache
    Remove-Item -LiteralPath $cache -Recurse -Force
}
Write-Output 'Electron cleanup completed'
