# Histórico de versões

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)
e versionamento [SemVer](https://semver.org/lang/pt-BR/).

## [2.1.0] — 2026-12-08

### Adicionado

- **IA de fala no Silence Remover** (ligada por padrão). O motor roda o Silero
  VAD que já vem com o faster-whisper das legendas, sem nada novo para
  instalar, e o painel só corta onde não há voz e nenhum som alto (jogo,
  música). Com voz real em sala barulhenta (fala 10–20 dB acima do ruído)
  acha 72% das pausas, contra 16% só com o nível, sem cortar fala nem música
  (`eval/real/`).
- **Avaliação com voz real e com a sua própria edição** (`eval/real/`): compara
  o painel, a 2.0.0, o auto-editor e o Silero no mesmo áudio, e transforma um
  XML da sua sequência editada à mão em gabarito.
- `eval/`: avaliação com verdade conhecida. O Silence Remover
  é medido em fala cortada (tem que ser 0) e em recall, com WebRTC VAD como segundo
  juiz e com rótulos do Audacity para gravações reais. As legendas passam por um
  linter independente das regras da Netflix.
- `tests/`: testes do núcleo com `node --test`, e CI no Ubuntu rodando tudo isso.
- CI no Windows instala o motor como o instalador faz (`uv` + `requirements.txt`)
  e roda `tools/smoke_engine.py` contra o motor instalado.

### Corrigido

- **O limiar de silêncio não fazia efeito.** `classify` tratava como som toda
  fatia acima de −63 dBFS fixos. Com ruído de sala acima disso, o Silence Remover
  não achava corte nenhum, com qualquer limiar e mesmo depois de calibrar. Agora
  o limiar decide, e um pico de 20 ms acima dele quebra o corte.
- **Fala baixa era cortada** quando o limiar ficava perto dela. O limiar usado
  nunca passa de 24 dB abaixo do nível da fala da faixa.
- **A calibração encurtava demais as pausas e o padding em sala ruidosa**,
  porque contava os silêncios da própria articulação. Agora o limiar fica em
  piso + 6 dB, silêncios menores que 0,3 s são ignorados, o silêncio mínimo
  fica em ≥ 0,6 s e o padding em ≥ 120 ms.
- A análise voltava o limiar para −40 dB depois de cada execução e descartava a
  calibração.
- As fatias de 100 ms tiravam a média das amplitudes e não da potência, o que
  subestimava rajadas curtas.
- **Legendas:** `srtTime` podia escrever `00:00:01,1000`. Os blocos agora seguem
  as regras da Netflix para pt-BR: 42 caracteres em até 2 linhas com quebra
  equilibrada, 17 caracteres/s, de 5/6 s a 7 s, 2 quadros entre legendas,
  encadeamento abaixo de 0,5 s e tempos no quadro da sequência. A troca de gírias
  roda antes da blocagem, sobre o texto que vai aparecer na tela.
- O controle de duração das legendas ia até 10 s. O máximo agora é 7 s.
- **O instalador falhava no Windows PowerShell 5.1** com o comando do README
  (`Split-Path ... $PSScriptRoot` vazio no parâmetro `-Root`). Achado pelo novo
  teste de instalação no CI.
- O CI quebrava em `node --check host.jsx` (o Node 22 recusa a extensão `.jsx`).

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
