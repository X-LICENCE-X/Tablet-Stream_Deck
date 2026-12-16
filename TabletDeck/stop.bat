@echo off
rem Stops the Tablet Deck server (whether started by start.bat or automatically at login).
powershell -NoProfile -Command ^
  "$c = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'start-hidden\.pyw|server\.py' -and $_.Name -match '^pyw?(thonw?)?\.exe$' });" ^
  "if (-not $c) { 'Tablet Deck is not running.'; exit }" ^
  "$c | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object CommandLine -match 'winhelper\.ps1' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force };" ^
  "'Tablet Deck stopped.'"
timeout /t 3 >nul
