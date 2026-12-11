param([Parameter(Mandatory=$true)][long]$RunId)
$ErrorActionPreference = 'Stop'
$source = 'MinecraftFacricModsSG/SG-Client'
$repo = 'MinecraftFacricModsSG/SG-Client-Releases'
$head = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Cannot determine HEAD' }
$run = gh run view $RunId --repo $source --json headSha,headBranch,conclusion,workflowName | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $run.headSha -ne $head -or $run.headBranch -ne 'dev/rust-tauri' -or $run.conclusion -ne 'success' -or $run.workflowName -ne 'SG-Client signed Windows distribution (artifacts only)') { throw 'Run does not match the current successful signed build' }
$version = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
$dir = Join-Path (Split-Path (Get-Location).Path) "SG-Client-Distribution-$version"
$native = Join-Path $dir 'SG-Client-native-signed'
if (Test-Path $dir) { throw "Destination already exists: $dir" }
gh run download $RunId --repo $source --dir $dir
if ($LASTEXITCODE -ne 0) { throw 'Download failed' }
$env:SG_BRIDGE_PUBLIC_KEY = Get-Content "$env:USERPROFILE\SG-Client-Signing\bridge-public.pem" -Raw
node scripts/verify-native-candidate.js $native
if ($LASTEXITCODE -ne 0) { throw 'Artifact verification failed' }
Write-Host "Verified candidate: $native"
Write-Host 'No release created and no public channel changed. Test this installer first.'
