# Arquitetura

```
 ┌────────────────────────── Premiere Pro ──────────────────────────┐
 │  CEP 12 (CEF)                                                    │
 │   hub.html     silence.html     captions.html                    │
 │      │             │                 │                          │
 │      └──── js/bridge.js ──── CSInterface.evalScript ───────┐    │
 │                                                            ▼    │
 │                                              jsx/host.jsx       │
 │                                              ($._nappy.*)       │
 └──────────────────────────────────────────────────────────────────┘
                          │ HTTP 127.0.0.1 + token
                          ▼
                  engine/pp_engine.py
        (PyAV, numpy, faster-whisper/CTranslate2)
```

## Separação de responsabilidades

| Camada | Arquivo | Cuida de |
| --- | --- | --- |
| Interface | `cep/PremiumPremiere/*.html`, `css/premium.css` | layout, estados, acessibilidade |
| Regras | `js/core.js` | classificação das fatias, plano de cortes, mesclagem |
| Regras de legenda | `js/captions-core.js` | blocagem, quebra de linha, tempo (regras Netflix) |
| Avaliação | `eval/`, `tests/` | verdade conhecida, linter de SRT, testes do núcleo |
| Ponte | `js/bridge.js` | ExtendScript, processo do motor, token, fetch |
| Ação no Premiere | `jsx/host.jsx` | in/out, `overwriteClip`, backup XML, WAV seguro, legendas |
| Motor | `engine/pp_engine.py` | níveis dBFS, calibração, transcrição, WAV de segurança |

## Fluxo do corte

1. `bridge.js` sobe `pythonw engine/pp_engine.py` e lê o JSON de boas-vindas
   (`{ready, port, token}`).
2. `silence.js` pede `trackClips` ao Premiere e `POST /levels` ao motor.
3. `core.js` transforma níveis em fatias de 100 ms (`buildSlices`) e decide o que é silêncio (`isSilent`: limiar do painel, limitado a 24 dB abaixo da fala).
4. `applyCuts` → `safeSnapshot` (guarda os clipes originais) → `backupSequence`
   (XML) → `applyCuts` (ripple delete) → `safePieces` + `/safeclip` +
   `placeSafeWav`.

## Fluxo da legenda

1. `captions.js` pede `trackClips` e monta a lista de trechos de mídia.
2. `POST /transcribe` roda o faster-whisper em job com progresso.
3. Palavras → blocos → `.srt` em `%TEMP%`.
4. `insertSrt` importa o `.srt` se preciso e chama `createCaptionTrack(item, 0)`.

## Segurança

- Porta aleatória (`127.0.0.1:0`), token por execução (`secrets.token_hex`).
- Rotas sem token devolvem 401.
- O motor morre junto com o painel (`proc.on('exit')`).
