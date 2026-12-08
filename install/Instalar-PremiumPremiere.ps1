#requires -version 5.1
<#
.SYNOPSIS
  Instala o PremiumPremiere: ambiente do motor, extensão CEP e modelos.

.DESCRIPTION
  Tudo é local. O script:
    1. confere o uv (baixa de graça pelo winget se faltar) e cria engine\.venv;
    2. instala as bibliotecas do motor (faster-whisper com Silero VAD, PyAV, numpy);
    3. copia a extensão para %APPDATA%\Adobe\CEP\extensions\PremiumPremiere;
    4. liga o PlayerDebugMode do CEP e mostra se o Premiere está aberto.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install\Instalar-PremiumPremiere.ps1
#>
[CmdletBinding()]
param(
  [string]$Root = '',
  [string]$PythonVersion = '3.12',
  [switch]$SkipEngine
)

$ErrorActionPreference = 'Stop'

# No Windows PowerShell 5.1, $PSScriptRoot chega vazio no valor padrão de um
# parâmetro quando o script roda com -File: a pasta é resolvida aqui dentro.
if (-not $Root) {
  $here = $PSScriptRoot
  if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
  $Root = Split-Path -Parent $here
}
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$Message) {
  Write-Host ''
  Write-Host ('  ' + $Message) -ForegroundColor Yellow
}
function Write-Ok([string]$Message) { Write-Host ('    ok  ' + $Message) -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host ('    !   ' + $Message) -ForegroundColor DarkYellow }

Write-Host ''
Write-Host '  PremiumPremiere 2.1.0  -  by Nappy' -ForegroundColor Yellow
Write-Host '  Instalação local, sem assinatura e sem nuvem.' -ForegroundColor DarkGray

# ------------------------------------------------------------------ 1. uv --
if (-not $SkipEngine) {
  Write-Step 'Preparando o motor local'
  $uv = Get-Command uv -ErrorAction SilentlyContinue
  if (-not $uv) {
    Write-Warn 'uv não encontrado. Tentando instalar pelo winget…'
    try {
      winget install --id=astral-sh.uv -e --accept-source-agreements --accept-package-agreements --silent | Out-Null
    } catch {
      Write-Warn 'winget falhou. Instale o uv manualmente: https://docs.astral.sh/uv/'
    }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
    $uv = Get-Command uv -ErrorAction SilentlyContinue
  }
  if (-not $uv) { throw 'Sem uv não dá para criar o ambiente do motor. Instale o uv e rode de novo.' }

  $engine = Join-Path $Root 'engine'
  $venv = Join-Path $engine '.venv'
  $python = Join-Path $venv 'Scripts\python.exe'
  if (-not (Test-Path $python)) {
    & uv venv $venv --python $PythonVersion
    if ($LASTEXITCODE -ne 0) { throw 'Não consegui criar o ambiente Python.' }
  }
  Write-Ok ('ambiente em ' + $venv)

  $req = Join-Path $engine 'requirements.txt'
  & uv pip install --python $python -r $req
  if ($LASTEXITCODE -ne 0) { throw 'Falha ao instalar as bibliotecas do motor.' }
  Write-Ok 'bibliotecas do motor instaladas'

  $models = Join-Path $engine 'cache\models'
  if (-not (Test-Path $models)) { New-Item -ItemType Directory -Force $models | Out-Null }
  Write-Ok ('modelos em ' + $models + ' (baixam na primeira transcrição)')
}

# ------------------------------------------------------------- 2. extensão --
Write-Step 'Instalando a extensão do Premiere'
$src = Join-Path $Root 'cep\PremiumPremiere'
if (-not (Test-Path (Join-Path $src 'CSXS\manifest.xml'))) {
  throw ('Não achei a extensão em ' + $src + '. Extraia o zip inteiro.')
}
$dest = Join-Path $env:APPDATA 'Adobe\CEP\extensions\PremiumPremiere'
New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
robocopy $src $dest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
Write-Ok ('extensão em ' + $dest)

$csxs = 'HKCU:\Software\Adobe\CSXS.12'
if (-not (Test-Path $csxs)) { New-Item -Path $csxs -Force | Out-Null }
New-ItemProperty -Path $csxs -Name 'PlayerDebugMode' -Value '1' -PropertyType String -Force | Out-Null
Write-Ok 'modo de depuração do CEP ligado'

# ----------------------------------------------------------------- 3. fim --
Write-Step 'Conferindo o Premiere'
$premiere = Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue
if ($premiere) {
  Write-Warn 'Feche o Premiere e abra de novo para o painel aparecer em Janela › Extensões.'
} else {
  Write-Ok 'Premiere fechado: abra e vá em Janela › Extensões › PremiumPremiere — Central'
}

Write-Host ''
Write-Host '  Instalação concluída.' -ForegroundColor Green
Write-Host '  Janela › Extensões › PremiumPremiere — Central | Silence Remover | Legendas IA' -ForegroundColor DarkGray
Write-Host ''
