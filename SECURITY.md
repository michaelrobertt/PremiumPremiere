# Segurança

O PremiumPremiere roda inteiramente na sua máquina. Não existe servidor do projeto,
conta, login nem telemetria.

## O que o motor local faz

- Escuta apenas em `127.0.0.1`, em uma porta aleatória escolhida na inicialização.
- Exige um token aleatório por execução no cabeçalho `X-PP-Token` em todas as rotas.
- Lê arquivos de mídia que o Premiere informa e grava resultados em `engine\cache`.
- Baixa modelos do Whisper do Hugging Face somente quando você pede (primeira
  transcrição ou botão de instalação).

## O que ele nunca faz

- Não envia áudio, vídeo, transcrição ou metadados para fora.
- Não abre porta para a rede local nem para a internet.
- Não grava em pastas do projeto do usuário além de `NappySilencio Backups`.

## Reportando um problema

Abra uma *issue* privada pelo GitHub Security Advisories com: versão do Windows,
versão do Premiere, passos para reproduzir e o trecho relevante de
`%LOCALAPPDATA%\Temp\CEP12-PPRO.log`. Nunca cole caminhos com nome de cliente.
