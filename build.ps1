$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$work = Join-Path $PSScriptRoot '.build'
New-Item -ItemType Directory -Force $work,dist | Out-Null
if(!(Test-Path "$work/w.zip")){
 Invoke-WebRequest https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg -OutFile "$work/w.zip"
}
if((Get-FileHash "$work/w.zip").Hash -ne 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74'){throw 'SDK checksum mismatch'}
Expand-Archive -LiteralPath "$work/w.zip" -DestinationPath "$work/w" -Force
$lib="$work/w/lib/net462"
$refs=@('/r:System.Web.Extensions.dll','/r:System.Net.Http.dll','/r:System.Security.dll')
foreach($part in 'Core','WinForms'){
 $name="Microsoft.Web.WebView2.$part.dll"
 $refs+="/r:$lib/$name","/resource:$lib/$name,$name"
}
$bytes=[IO.File]::ReadAllBytes("$PSScriptRoot/icon.png")
[IO.File]::WriteAllBytes("$work/icon.ico",([byte[]](0,0,1,0,1,0,128,128,0,0,1,0,32,0)+[BitConverter]::GetBytes($bytes.Length)+[BitConverter]::GetBytes(22)+$bytes))
& "$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /codepage:65001 /platform:x64 /target:winexe /optimize+ /out:dist/WeiboGreen.exe "/win32icon:$work/icon.ico" @refs "/resource:$work/w/runtimes/win-x64/native/WebView2Loader.dll,loader" /resource:index.html,index /resource:core.js,core /resource:app.js,app /resource:feed.js,feed /resource:unfavorite.js,unfavorite /resource:WebView2-LICENSE.txt,license /resource:LICENSE,mit Program.cs
if($LASTEXITCODE){throw 'compile failed'}
Copy-Item -LiteralPath archive.html -Destination dist/archive.html
