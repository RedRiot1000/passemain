# Refabrique PasseMain. A lancer depuis le dossier du projet :  .\build.ps1
# Produit :
#   PasseMain.zip    le dossier complet, pour une premiere installation
#   app-update.zip   les seuls fichiers de l'appli, telecharges par la mise a jour automatique
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

New-Item -ItemType Directory -Force bin | Out-Null
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize /target:exe /out:bin\inputhelper.exe helper\InputHelper.cs
if (-not (Test-Path bin\cloudflared.exe)) { Copy-Item "F:\CLAUDE CODE\Outils\cloudflared\cloudflared.exe" bin\cloudflared.exe }

$ignore = '^/dist', '^/helper', '^/docs', '^/telephone', '^/\.git', '^/\.claude', '\.zip$', '\.ps1$', '^/README', '^/MODE-D-EMPLOI'
$args2 = @('.', 'PasseMain', '--platform=win32', '--arch=x64', '--out=dist', '--overwrite') + ($ignore | ForEach-Object { "--ignore=$_" })
npx electron-packager @args2
if ($LASTEXITCODE -ne 0) { throw 'electron-packager a echoue' }
Copy-Item MODE-D-EMPLOI.html dist\PasseMain-win32-x64\MODE-D-EMPLOI.html

if (Test-Path dist\PasseMain) { Remove-Item dist\PasseMain -Recurse -Force }
Rename-Item dist\PasseMain-win32-x64 PasseMain

# Petit paquet de mise a jour : tout le dossier de l'appli sauf cloudflared.exe (55 Mo, ne change pas).
if (Test-Path dist\maj) { Remove-Item dist\maj -Recurse -Force }
Copy-Item dist\PasseMain\resources\app dist\maj -Recurse
Remove-Item dist\maj\bin\cloudflared.exe -Force
if (Test-Path app-update.zip) { Remove-Item app-update.zip -Force }
& "$env:SystemRoot\System32\tar.exe" -a -cf app-update.zip -C dist\maj .
if ($LASTEXITCODE -ne 0) { throw 'creation de app-update.zip echouee' }
Remove-Item dist\maj -Recurse -Force

if (Test-Path PasseMain.zip) { Remove-Item PasseMain.zip -Force }
& "$env:SystemRoot\System32\tar.exe" -a -cf PasseMain.zip -C dist PasseMain
if ($LASTEXITCODE -ne 0) { throw 'creation de PasseMain.zip echouee' }
Get-Item PasseMain.zip, app-update.zip | Select-Object Name, @{n='Mo';e={[math]::Round($_.Length/1MB, 1)}}
