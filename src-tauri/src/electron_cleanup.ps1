$ErrorActionPreference = 'Stop'
if ($legacyLayout) {
    $root = Join-Path $env:APPDATA 'SG-Client-Native'
    $log = Join-Path $root 'electron-cleanup.log'
} else {
    $root = Join-Path $env:APPDATA 'CarlitosSG\SG-Client\config'
    $log = Join-Path $env:APPDATA 'CarlitosSG\SG-Client\data\logs\electron-cleanup.log'
}
$marker = Join-Path $root 'electron-cleanup-complete.json'
function Note($message) { Add-Content -LiteralPath $log -Value ("{0:o} {1}" -f (Get-Date), $message) -Encoding UTF8 }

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
# Archive rather than erase the old Electron data after verified uninstall.
# The native launcher still imports worlds and settings from this archive.
function Archive-LegacyData {
    if ($legacyLayout) { return }
    $source = Join-Path $env:APPDATA 'SG-Client'
    $recovery = Join-Path $root 'recovery'
    $destination = Join-Path $recovery 'previous-electron'
    if (!(Test-Path -LiteralPath $source -PathType Container) -or (Test-Path -LiteralPath $destination)) { return }
    if ((Test-Path -LiteralPath $reg) -or (Test-Path -LiteralPath $legacy)) { Note 'Electron data preserved: application still installed'; return }
    # A detached legacy Java process might still be using a world. Be conservative.
    if (Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('java.exe','javaw.exe','sg-client.exe') }) { Note 'Electron data preserved: game or launcher active'; return }
    Assert-PlainPath $source
    Assert-PlainPath $recovery
    Assert-PlainPath $destination
    $location = Join-Path $source 'location.json'
    if (Test-Path -LiteralPath $location) {
        Assert-PlainPath $location
        if ((Get-Item -LiteralPath $location).Length -gt 16384) { throw 'Legacy location invalid' }
        $dataPath = (Get-Content -LiteralPath $location -Raw | ConvertFrom-Json).dataDir
        if (!$dataPath -or ![IO.Path]::IsPathRooted($dataPath)) { throw 'Legacy location invalid' }
        $dataPath = [IO.Path]::GetFullPath($dataPath).TrimEnd('\')
        $oldPath = [IO.Path]::GetFullPath($source).TrimEnd('\')
        if ($dataPath.StartsWith($oldPath + '\',[StringComparison]::OrdinalIgnoreCase)) { Note 'Electron data preserved: custom location is inside the old folder'; return }
    }
    Assert-PlainTree $source
    if (!(Test-Path -LiteralPath $recovery)) { New-Item -ItemType Directory -Path $recovery | Out-Null }
    if (Test-Path -LiteralPath $destination) { return }
    Move-Item -LiteralPath $source -Destination $destination
    Note 'Previous Electron data archived without deletion'
}
# Wait for the exact native process; never invoke NSIS while it is running.
$mutex = New-Object System.Threading.Mutex($false, 'Local\SGClientLegacyCleanup')
$owned = $false
try {
    try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { return }
    Assert-PlainPath $root
    Assert-PlainPath $log
    Assert-PlainPath $marker
    Note 'Worker started; waiting for native launcher to close'
    $parentProcess = Get-Process -Id $nativePid -ErrorAction SilentlyContinue
    if ($parentProcess -and !$parentProcess.WaitForExit(86400000)) { Note 'Deferred: launcher still running'; return }
    # Give a normal update/relaunch time to start; defer rather than interrupt it.
    Start-Sleep -Seconds 3
    if (Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq 'sg-client.exe' }) { Note 'Deferred: launcher active'; return }
    $migration = Join-Path $root 'bridge-complete.json'
    Assert-PlainPath $migration
    $record = Get-Content -LiteralPath $migration -Raw | ConvertFrom-Json
    if ($record.version -notmatch '^2\.\d+\.\d+$' -or !$record.completedAt) { throw 'Migration confirmation missing' }
    if (Test-Path -LiteralPath $marker) {
        $completed = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
        if ($completed.completed -ne $true) { throw 'Cleanup confirmation invalid' }
        Archive-LegacyData
        return
    }
    Note 'Launcher closed; checking legacy installation'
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
        Note 'Starting legacy uninstaller'
        try {
            $p = Start-Process -FilePath $uninstaller -ArgumentList '/currentuser /S' -Wait -PassThru
            if ($p.ExitCode -ne 0) { throw 'Uninstaller failed' }
            if (Test-Path -LiteralPath $reg) { throw 'Electron registration remains' }
            if (Test-Path -LiteralPath (Join-Path $legacy 'SG-Client.exe')) { throw 'Electron executable remains' }
        } finally { Repair-Shortcuts }
    } elseif (Test-Path -LiteralPath $legacy) { throw 'Unregistered Electron directory; manual review required' }
    Repair-Shortcuts
    Note 'Shortcuts repaired'
    # Never remove Roaming, game, instances, session.dat, or Preview data.
    $cache = Join-Path $env:LOCALAPPDATA 'sg-client-updater'
    if (Test-Path -LiteralPath $cache) {
        Assert-PlainTree $cache
        Remove-Item -LiteralPath $cache -Recurse -Force
        Note 'Legacy updater cache removed'
    }
    $tmp = $marker + '.part'
    Assert-PlainPath $tmp
    @{version=$cleanupVersion;completed=$true} | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmp -Encoding Ascii
    Move-Item -LiteralPath $tmp -Destination $marker -Force
    Note 'Electron cleanup completed'
    Archive-LegacyData
} catch {
    # Error text is local only; no tokens or account data are inspected by this worker.
    Note 'Cleanup deferred: worker failed a validation or operation'
    exit 1
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
