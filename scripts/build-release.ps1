#requires -version 5.1
<#
.SYNOPSIS
  Gera os artefatos da release: PremiumPremiere-2.1.0.ccx e PremiumPremiere-2.1.0.zip.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1
#>
[CmdletBinding()]
param([string]$Version = '2.1.0')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
New-Item -ItemType Directory -Force $dist | Out-Null

$stage = Join-Path $env:TEMP ('pp-stage-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $stage | Out-Null

# 1. pacote .ccx: a extensão CEP sem os arquivos de desenvolvimento
$cepSrc = Join-Path $root 'cep\PremiumPremiere'
$cep = Join-Path $stage 'PremiumPremiere'
New-Item -ItemType Directory -Force $cep | Out-Null
robocopy $cepSrc $cep /MIR /NFL /NDL /NJH /NJS /NP /XF '.debug' | Out-Null
$ccx = Join-Path $dist ('PremiumPremiere-' + $Version + '.ccx')
if (Test-Path $ccx) { Remove-Item $ccx -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($cep, $ccx)
Write-Host ('  ccx  ' + $ccx)

# 2. pacote de instalação completo: extensão + motor + instalador
$full = Join-Path $stage 'PremiumPremiere'
New-Item -ItemType Directory -Force $full | Out-Null
robocopy $cepSrc (Join-Path $full 'cep\PremiumPremiere') /MIR /NFL /NDL /NJH /NJS /NP /XF '.debug' | Out-Null
robocopy (Join-Path $root 'engine') (Join-Path $full 'engine') /NFL /NDL /NJH /NJS /NP /XD '.venv' 'cache' '__pycache__' | Out-Null
robocopy (Join-Path $root 'install') (Join-Path $full 'install') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
foreach ($doc in @('README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md')) {
  Copy-Item (Join-Path $root $doc) $full -Force
}
$zip = Join-Path $dist ('PremiumPremiere-' + $Version + '.zip')
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $full -DestinationPath $zip -CompressionLevel Optimal
Write-Host ('  zip  ' + $zip)

Remove-Item $stage -Recurse -Force
Write-Host ''
Write-Host '  Release pronta em dist\' -ForegroundColor Green
