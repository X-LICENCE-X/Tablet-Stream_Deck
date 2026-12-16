# Makes Tablet Deck start (hidden) every time you log in to Windows, then starts it now.
# Undo:  powershell -ExecutionPolicy Bypass -File setup-autostart.ps1 -Remove
param([switch]$Remove)

$root = $PSScriptRoot
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Tablet Deck.lnk'

if ($Remove) {
    Remove-Item $lnk -ErrorAction SilentlyContinue
    Write-Host "Removed auto-start ($lnk). Run stop.bat to stop the server that's running now."
    return
}

$pyw = (Get-Command pyw.exe -ErrorAction SilentlyContinue).Source
if (-not $pyw) { $pyw = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pyw.exe' }
if (-not (Test-Path $pyw)) { throw 'Python is not installed (pyw.exe not found).' }

$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = $pyw
$s.Arguments = '"' + (Join-Path $root 'start-hidden.pyw') + '"'
$s.WorkingDirectory = $root
$s.Description = 'Tablet Deck server (Android stream deck)'
$s.Save()
Write-Host "Auto-start shortcut: $lnk"

# Start it now, exactly as Windows will at login.
$running = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($running) {
    Write-Host 'Tablet Deck is already running.'
} else {
    Start-Process $lnk
    $ok = $false
    for ($i = 0; $i -lt 20 -and -not $ok; $i++) {
        Start-Sleep -Milliseconds 500
        $ok = [bool](Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue)
    }
    if ($ok) { Write-Host 'Tablet Deck started in the background.' }
    else { Write-Host "Tablet Deck didn't start - see $root\deck.log" }
}
