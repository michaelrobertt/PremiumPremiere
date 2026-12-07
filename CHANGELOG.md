# Histórico de versões

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)
e versionamento [SemVer](https://semver.org/lang/pt-BR/).

## [2.0.0] — 2026-12-06

Primeira versão do PremiumPremiere. O NappySilencio virou um módulo dentro de uma
suíte: a mesma API de corte, agora com motor local, legenda por IA e identidade nova.

### Adicionado

- **Central** com estado do Premiere, do motor local e atalho para cada módulo.
- **Módulo 01 — Silence Remover** com análise em dBFS, classificação por fatias de
  100 ms e regra anti-corte: só silêncio estritamente silencioso vira corte.
- **Calibração automática** que mede ruído e fala da sequência e gera o perfil
  **Padrão Nappy — A3**.
- **Modo League of Legends**, que protege eventos de jogo mesmo sem fala.
- **Modo seguro** com WAV do áudio removido em faixa muda própria.
- **Backup automático** da sequência em XML, reimportado como cópia ao lado.
- **Desfazer no Premiere** pelo painel, além de `Ctrl+Z`.
- **Módulo 02 — Legendas IA** com faster-whisper local, escolha de modelo e idioma,
  modo de gírias de League e criação de faixa de legendas na timeline.
- **Motor local** em Python (uv + 3.12), HTTP em `127.0.0.1` com token, sem telemetria.
- Interface em português, ícones SVG desenhados à mão e tema preto/dourado.

### Corrigido

- `overwriteClip` sem in/out esticava a sequência; agora cada trecho é cortado pela
  mídia antes de ir para a faixa segura.
- Sliders em milissegundos passavam segundos ao plano e removiam quase tudo.
- O modo seguro criava trilha de vídeo fantasma; a faixa agora é alimentada por um
  WAV e o Premiere insere só áudio.
- ExtendScript não tem `JSON`; a ponte serializa à mão e escapou aspas e acentos.
- `Sequence.createCaptionTrack` exige o item do `.srt`: a chamada foi trocada para a
  assinatura real (`projectItem`, `startAtTime`, `format`).

### Notas

- Testado no Premiere Pro 26.5.2 em Windows 10, com mídia de teste local.
- Instalação por CEP (não UXP). Motivos em `docs/limites-cep-uxp.md`.

## [1.0.1] — 2026-11

Última versão do NappySilencio antes da suíte. Correções de estabilidade no corte
e melhoria no pré-visualização.

## [1.0.0] — 2026-11

Primeira versão pública do NappySilencio.
