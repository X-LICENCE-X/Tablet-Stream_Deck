# Builds android\TabletDeck.apk with the tools in ..\android-sdk (no Gradle / Android Studio needed).
# Usage:  powershell -ExecutionPolicy Bypass -File android\build.ps1 [-Install]
param([switch]$Install)
$ErrorActionPreference = "Stop"

$here = $PSScriptRoot
$root = Split-Path $here -Parent
$sdk = Join-Path $root "android-sdk"
$bt = Join-Path $sdk "build-tools\34.0.0"
$androidJar = Join-Path $sdk "platforms\android-34\android.jar"
$env:JAVA_HOME = Join-Path $sdk "jdk"
$env:Path = "$env:JAVA_HOME\bin;$bt;$env:Path"
$out = Join-Path $here "build"
$apk = Join-Path $here "TabletDeck.apk"

function Invoke-Step($name, [scriptblock]$cmd) {
    Write-Host "== $name"
    # Tools print progress on stderr; in Windows PowerShell 5.1 that must not count as failure.
    $ErrorActionPreference = "Continue"
    & $cmd 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
}

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force "$out\gen", "$out\classes", "$out\dex" | Out-Null

# App icon from the deck's own icon.
New-Item -ItemType Directory -Force "$here\res\drawable-nodpi" | Out-Null
Copy-Item (Join-Path $root "static\icon-192.png") "$here\res\drawable-nodpi\icon.png" -Force

Invoke-Step "aapt2 compile" { aapt2 compile --dir "$here\res" -o "$out\res.zip" }
Invoke-Step "aapt2 link" {
    aapt2 link -o "$out\base.apk" -I $androidJar --manifest "$here\AndroidManifest.xml" `
        --java "$out\gen" --min-sdk-version 21 --target-sdk-version 34 `
        --version-code 1 --version-name 1.0 "$out\res.zip"
}

$sources = @(Get-ChildItem "$here\src", "$out\gen" -Recurse -Filter *.java | ForEach-Object FullName)
Invoke-Step "javac" { javac -nowarn -Xlint:-options -source 8 -target 8 -bootclasspath $androidJar -d "$out\classes" @sources }

$classes = @(Get-ChildItem "$out\classes" -Recurse -Filter *.class | ForEach-Object FullName)
Invoke-Step "d8" { d8.bat --release --min-api 21 --lib $androidJar --output "$out\dex" @classes }

Invoke-Step "add classes.dex" {
    py -c "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], 'a', zipfile.ZIP_DEFLATED); z.write(sys.argv[2], 'classes.dex'); z.close()" "$out\base.apk" "$out\dex\classes.dex"
}
Invoke-Step "zipalign" { zipalign -f -p 4 "$out\base.apk" "$out\aligned.apk" }

$ks = Join-Path $here "deck-debug.keystore"
if (-not (Test-Path $ks)) {
    Invoke-Step "keytool" {
        keytool -genkeypair -keystore $ks -storepass android -keypass android -alias deck `
            -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Tablet Deck" 2>&1 | Out-Null
    }
}
Invoke-Step "apksigner" { apksigner.bat sign --ks $ks --ks-pass pass:android --key-pass pass:android --out $apk "$out\aligned.apk" }
Write-Host "Built $apk"

if ($Install) {
    $adb = Join-Path $root "platform-tools\adb.exe"
    Invoke-Step "adb install" { & $adb install -r $apk }
}
