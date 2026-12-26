# Run from a clean Windows checkout. No personal browser profile is used.
param([switch]$Live, [string]$ExtensionScript)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
node --test test.js
if ($LASTEXITCODE) { throw 'Core tests failed' }
if ($ExtensionScript) {
    node compare.js $ExtensionScript
    if ($LASTEXITCODE) { throw 'Extension comparison failed' }
}
& "$PSScriptRoot/build.ps1"
$viewer = Join-Path $PSScriptRoot 'dist/archive.html'
if ((Get-FileHash -LiteralPath $viewer).Hash -ne (Get-FileHash -LiteralPath "$PSScriptRoot/archive.html").Hash) {
    throw 'Offline archive viewer differs from source'
}
$exe = Join-Path $PSScriptRoot 'dist/WeiboGreen.exe'
$work = Join-Path $PSScriptRoot ('.build/check-' + [guid]::NewGuid().ToString('N'))
function Invoke-DesktopCheck([string] $Name, [string] $Flag, [string[]] $Expected) {
    $dir = Join-Path $work $Name
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $testExe = Join-Path $dir 'WeiboGreen.exe'
    if (!(Test-Path $testExe)) { Copy-Item -LiteralPath $exe -Destination $testExe }
    $proc = Start-Process -FilePath $testExe -WorkingDirectory $dir -ArgumentList $Flag -WindowStyle Hidden -PassThru
    if (!$proc.WaitForExit(240000)) {
        $proc.Kill()
        throw "Timeout in $Name"
    }
    $log = Get-Content -LiteralPath "$dir/test.log" -Raw -Encoding utf8
    if ($proc.ExitCode -ne 0) { throw $log }
    foreach ($token in $Expected) {
        if (!$log.Contains($token)) { throw "Missing $token in $log" }
    }
    Write-Host "$Name passed"
}
Invoke-DesktopCheck 'offline' '--selftest' @('SCAN PASS','REMOVAL GUARDS PASS','SELF PASS')
$log = Get-Content "$work/offline/test.log"
if (@($log | Where-Object { $_ -eq 'fixture /afterFailure' }).Count -ne 1) {
    throw 'Expected successful item after a failed download to be fetched just once'
}
Invoke-DesktopCheck 'offline' '--selftest' @('COOKIE RESTORED','SELF PASS')
if ($Live) { Invoke-DesktopCheck 'public' '--live-test' @('LIVE PASS') }
Get-FileHash $exe -Algorithm SHA256 | Format-List Hash
Write-Host "Test artifacts: $work"
