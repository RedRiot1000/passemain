# Publie une nouvelle version sur GitHub :  .\release.ps1 1.1.1 "ce qui change"
# Les PC qui ont deja PasseMain la recuperent tout seuls a leur prochain lancement.
param([Parameter(Mandatory)][string]$Version, [string]$Notes = '')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$repo = 'RedRiot1000/passemain'
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version attendue sous la forme 1.2.3' }

# Numero de version dans package.json (c'est lui que l'appli compare a GitHub).
$pkg = Get-Content package.json -Raw
$pkg = $pkg -replace '"version":\s*"[^"]+"', "`"version`": `"$Version`""
[IO.File]::WriteAllText("$PSScriptRoot\package.json", $pkg, (New-Object Text.UTF8Encoding $false))

.\build.ps1

# Le code d'abord, l'etiquette ensuite.
$ErrorActionPreference = 'Continue'   # git ecrit ses avertissements (fins de ligne) sur la sortie d'erreur
git add -A
git commit -m "PasseMain $Version" -m "$Notes" -m "Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
git push origin main
git tag "v$Version"
git push origin "v$Version"
$ErrorActionPreference = 'Stop'

# Jeton GitHub deja enregistre par Git sur ce PC (jamais affiche).
$ask = Join-Path $env:TEMP 'pm-cred.txt'
[IO.File]::WriteAllText($ask, "protocol=https`nhost=github.com`n`n", (New-Object Text.ASCIIEncoding))
$cred = cmd /c "git credential fill < `"$ask`" 2>nul"
Remove-Item $ask -Force
$token = ($cred | Where-Object { $_ -like 'password=*' }) -replace '^password=', ''
if (-not $token) { throw 'Pas de jeton GitHub enregistre dans Git.' }
$h = @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'User-Agent' = 'passemain-release' }

$body = @{ tag_name = "v$Version"; name = "PasseMain $Version"; body = $Notes } | ConvertTo-Json
$rel = Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$repo/releases" -Headers $h -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType 'application/json'
foreach ($f in 'app-update.zip', 'PasseMain.zip') {
  $up = "https://uploads.github.com/repos/$repo/releases/$($rel.id)/assets?name=$f"
  Invoke-RestMethod -Method Post -Uri $up -Headers $h -InFile $f -ContentType 'application/zip' -TimeoutSec 1800 | Out-Null
  "envoye : $f"
}
"Version $Version publiee : $($rel.html_url)"
