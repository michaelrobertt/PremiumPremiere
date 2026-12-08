# Avaliação com voz real e com a sua própria edição

`eval/silence_eval.py` prova o planejador com vozes sintéticas e verdade exata.
Esta pasta faz as duas perguntas seguintes:

1. **Vale para voz humana de verdade?** Respiração, fim de palavra em "s",
   pausas no meio da frase. Não só voz de síntese.
2. **Detectar por volume é o caminho certo?** Quem responde é o detector de
   outra pessoa: o mesmo áudio passa pelo painel, pela 2.0.0, pelo
   [auto-editor](https://github.com/WyattBlue/auto-editor) e pelo
   [Silero VAD](https://github.com/snakers4/silero-vad).

## Resultado

Três falas reais do LibriVox (clipes do LibriSpeech que o librosa publica no
GitHub), voz a −20 e −30 dBFS, sala de −62 a −40 dBFS (ruído rosa + hum de
60 Hz), 2 sementes. Mais o mesmo teste com música de 1,2 s dentro das pausas
longas (evento de jogo) e o corpus sintético do `silence_eval.py` como
segunda opinião.

| detector | fala cortada, pior caso (real) | fala cortada, pior caso (sintético) | pausa encontrada, SNR ≥ 30 dB | pausa encontrada, SNR 10–20 dB | música cortada, pior caso |
|---|---|---|---|---|---|
| painel, padrão | 8,3 ms | 0 | 0,86 | 0,16 | 0 |
| painel, calibrado | 8,3 ms | 0 | 0,85 | 0,23 | 0 |
| 2.0.0 | 0 | 0 | 0,03 | 0,00 | 0 |
| auto-editor | 497 ms | 15 ms | (corta fala) | (corta fala) | 0 |
| Silero sozinho | 0 | 0 | 0,94 | 0,92 | **1200 ms** |
| **painel + IA de fala** | **0** | **0** | 0,80 | **0,72** | **0** |
| painel + IA de fala, calibrado | 0 | 0 | 0,80 | 0,73 | 0 |

O que isso diz:

- **Volume sozinho não aguenta sala barulhenta.** Com fala 20 dB ou menos acima
  do ruído (headset com ventoinha, quarto com ar-condicionado), não existe
  limiar que fique acima da sala e abaixo das sílabas fracas ao mesmo tempo. O
  painel recua e acha 16% das pausas; a 15 dB não acha nenhuma.
- **Silero sozinho corta o jogo.** Ele só conhece fala: a música no meio da
  pausa foi inteira embora. Não serve para gameplay.
- **Os dois juntos ganham.** A IA diz onde tem voz; o medidor de nível segura
  qualquer som alto fora da voz. Zero fala cortada e zero música cortada em
  todos os casos, e 72% das pausas achadas onde o painel acha 16%. Em sala
  silenciosa perde um pouco (0,80 contra 0,86), de propósito: na dúvida, não
  corta.
- **Calibrar cortava fala real** (57 ms, pausas de 0,45–0,6 s no meio da
  frase). Corrigido no #1 com silêncio mínimo de 0,6 s: agora 8 ms, dentro da
  margem de 30 ms da verdade, como o padrão. Com a IA de fala ligada, zero.
- **auto-editor** corta até meio segundo de fala com voz a −30 dBFS: o limiar
  fixo de 4% não acompanha microfone baixo.

Tabelas completas em `results/` (`real-speech`, `real-speech-music`,
`synthetic`, em `.md` e `.json`).

### De onde vem a verdade

Cada clipe real tem ruído de sala próprio 30–50 dB abaixo da voz. A fala é
tirada desse original: quadros de 10 ms mais de 12 dB acima do piso do
próprio clipe, juntando buracos < 60 ms, descartando estalos isolados < 50 ms
e alargando 30 ms de cada lado. Depois os clipes são juntados com pausas de
tamanho conhecido e misturados com salas mais ruidosas, então todo detector é
julgado num áudio mais difícil do que aquele de onde saiu a verdade. A regra é
aproximada; por isso o WebRTC VAD no original aparece como segundo juiz
(`VAD ms`).

## O juiz que mais importa: a sua edição

Toda vez que você cortou um vídeo à mão, você fez o gabarito: o que ficou é o
que o removedor nunca pode tocar.

1. No Premiere, selecione a sequência já editada à mão e use
   **Arquivo › Exportar › Final Cut Pro XML**.
2. Gere a verdade a partir do XML:
   ```powershell
   python -I eval\real\xml_truth.py final.xml --out kept.txt
   ```
   Ele imprime qual gravação bruta o XML usa.
3. Compare todos os detectores contra ela:
   ```powershell
   python -I eval\real\compare.py --audio C:\caminho\gravacao-bruta.mp4 --labels kept.txt
   ```

O número que tem que ser zero é `clipped_ms` (fala que você manteve e o
detector cortaria). `recall` abaixo de 1 é esperado: você também corta takes
ruins, e isso conta como pausa aqui. Separe 2 projetos que nunca são usados
para ajustar nada e confira neles.

## Rodar

```bash
pip install -r eval/requirements.txt faster-whisper==1.2.1 auto-editor
python -I eval/real/compare.py --json out.json                     # voz real
python -I eval/real/compare.py --sting musica.ogg --noise -55 -45  # com som de jogo
python -I eval/real/compare.py --synthetic                         # vozes do silence_eval
```

Os clipes do LibriVox são baixados para `eval/real/.data/` na primeira vez.
`plan_speech.js` roda o `core.js` do painel com a IA de fala exatamente como o
`silence.js`, e o Silero vem do `speech_spans` do motor, então o que é medido é
o que vai para o usuário.
