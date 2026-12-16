# Sets up Tablet Deck on this PC:
#   - "Tablet Deck" shortcuts in the Start menu and on the desktop (they open the settings app)
#   - starts Tablet Deck with Windows (skip with -NoAutostart)
#   - opens the settings app
# Run it by double-clicking install.bat.  Remove everything with:  install.bat -Uninstall
param([switch]$NoAutostart, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Tablet Deck.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Tablet Deck.lnk'

if ($Uninstall) {
    Remove-Item $startMenu, $desktop -ErrorAction SilentlyContinue
    & (Join-Path $root 'setup-autostart.ps1') -Remove
    & cmd /c "`"$(Join-Path $root 'stop.bat')`"" 2>$null | Out-Null
    Write-Host 'Tablet Deck shortcuts removed and Tablet Deck stopped. You can now delete this folder.'
    return
}

# 1. Python (the py launcher comes with Python from python.org or winget)
$pyw = Get-Command pyw.exe -ErrorAction SilentlyContinue
if (-not $pyw) {
    Write-Host 'Python is not installed. Install it with this command, then run install.bat again:' -ForegroundColor Yellow
    Write-Host '    winget install Python.Python.3.13'
    Write-Host '(or download it from https://www.python.org/downloads/ and tick "Add python.exe to PATH")'
    return
}
$pyw = $pyw.Source
Write-Host "Python: $pyw"

# 2. adb (Google's tool for talking to the tablet over USB)
$adbFound = (Get-Command adb.exe -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $root 'platform-tools\adb.exe')) -or
            (Test-Path (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\adb.exe'))
if (-not $adbFound) {
    Write-Host 'adb is not installed. Installing Android platform-tools with winget...' -ForegroundColor Yellow
    try { winget install --id Google.PlatformTools -e --accept-source-agreements --accept-package-agreements }
    catch { Write-Host 'Could not install it automatically. Run:  winget install Google.PlatformTools' -ForegroundColor Yellow }
}

# 3. Shortcuts
$ws = New-Object -ComObject WScript.Shell
foreach ($lnk in @($startMenu, $desktop)) {
    $s = $ws.CreateShortcut($lnk)
    $s.TargetPath = $pyw
    $s.Arguments = '"' + (Join-Path $root 'Tablet Deck Settings.pyw') + '"'
    $s.WorkingDirectory = $root
    $s.IconLocation = (Join-Path $root 'tabletdeck.ico')
    $s.Description = 'Set up the buttons on your Tablet Deck'
    $s.Save()
    Write-Host "Shortcut: $lnk"
}

# 4. Start with Windows (also starts it now)
if (-not $NoAutostart) { & (Join-Path $root 'setup-autostart.ps1') }

# 5. Open the settings app
Start-Process $pyw -ArgumentList ('"' + (Join-Path $root 'Tablet Deck Settings.pyw') + '"') -WorkingDirectory $root
Write-Host ''
Write-Host 'Done! Tablet Deck settings is opening. Next time, open "Tablet Deck" from the Start menu.' -ForegroundColor Green
