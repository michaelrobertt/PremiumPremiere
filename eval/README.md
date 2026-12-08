# Avaliação com verdade conhecida

Esta pasta mede o PremiumPremiere contra uma referência que não depende do
código nem de quem o escreveu. Nada aqui é "funciona na minha máquina": cada
número sai de um script que qualquer pessoa roda e que o CI roda a cada push.

## O que é medido

**Silence Remover** — dois números, que não se compensam:

- **fala cortada (ms)**: quanto de fala algum corte removeu. Tem que ser **0**.
  Uma sílaba comida é uma edição quebrada; nenhuma pausa removida paga isso.
- **recall**: fração do tempo de pausa removível que saiu de fato (uma pausa de
  duração L entrega no máximo L − 2 × padding).

**Legendas IA** — conformidade do `.srt` com as regras publicadas pela Netflix
(fonte primária, não resumo de blog):

| Regra | Valor | Fonte |
|---|---|---|
| R1 caracteres por linha | ≤ 42 | [Guia pt-BR](https://partnerhelp.netflixstudios.com/hc/en-us/articles/215600497-Portuguese-Brazil-Timed-Text-Style-Guide) I.2 |
| R2 linhas | ≤ 2 | Guia pt-BR I.11 |
| R3 velocidade de leitura | ≤ 17 caracteres/s (adulto) | Guia pt-BR I.14 |
| R4 duração mínima | 5/6 s | [General Requirements](https://partnerhelp.netflixstudios.com/hc/en-us/articles/215758617-Timed-Text-Style-Guide-General-Requirements) |
| R5 duração máxima | 7 s | General Requirements |
| R6 intervalo mínimo | 2 quadros | [Subtitle Timing Guidelines](https://partnerhelp.netflixstudios.com/hc/en-us/articles/360051554394-Timed-Text-Style-Guide-Subtitle-Timing-Guidelines) |
| R7 encadeamento | intervalos < 0,5 s fecham em 2 quadros | Subtitle Timing Guidelines |
| R8 tempos válidos | sem `,1000`, sem sobreposição | formato SRT |
| R9 quadro inteiro | entrada/saída em quadros da sequência | — |

## De onde vem a verdade

### Silêncio: áudio construído

`silence_eval.py` monta cada faixa a partir de frases separadas, faladas pelas
vozes `flite` que já vêm no ffmpeg, unidas por pausas de duração conhecida
(0,25 a 3 s) e misturadas com ruído rosa + zumbido de rede em um piso RMS
calibrado (−70 a −40 dBFS). Como as pausas foram postas ali, sabemos onde
estão no nível da amostra.

A "fala protegida" de cada frase vai do primeiro ao último bloco de 10 ms a
menos de 40 dB do bloco mais alto. O flite coloca 200–250 ms de um patamar
plano a −50/−57 dB do pico antes de cada frase (o segmento de pausa da voz),
seguido de um salto de ~30 dB no início real da fala. Contar esse patamar como
fala cobraria do detector um "corte" que ninguém ouve sob qualquer ruído de
sala. 40 dB ainda cobre fricativas fracas (f, s, th: 20–35 dB abaixo das
vogais). `--truth-db` muda o critério para quem quiser testar a sensibilidade.

Cada frase é um só grupo de respiração, sem pontuação interna; a coluna
`inner_gap_s` confere que nenhum silêncio interno passa de 0,3 s (medido:
≤ 0,28 s), abaixo do silêncio mínimo de qualquer perfil.

### Segundo juiz: WebRTC VAD

O VAD do Google (modo 2) roda sobre a fala limpa e todo bloco de 10 ms que ele
chama de fala dentro de um corte entra em `vad_ms`. Blocos de silêncio digital
puro são ignorados: a histerese do VAD continua dizendo "fala" por ~80 ms de
zeros depois de cada frase.

### O juiz que mais importa: a sua gravação

```bash
python -I eval/silence_eval.py --audio minha-gravacao.wav --speech-labels falas.txt
```

`falas.txt` é uma faixa de rótulos do Audacity com cada trecho de fala marcado
à mão (Faixas › Adicionar nova › Faixa de rótulos, selecione a frase, Ctrl+B;
Arquivo › Exportar › Exportar rótulos). É o único teste em português real, com
o seu microfone e a sua sala.

### Legendas: linter independente

`lint_srt.py` foi escrito à parte do montador de legendas e em outra linguagem,
para que o montador nunca corrija a própria prova. `captions_gen.js` gera 40
fluxos de palavras no formato do Whisper (2 a 6 palavras/s, pausas de 0,1 a 3 s,
pontuação, tokens vazios, fim antes do início, palavras sobrepostas, palavra
maior que a linha) e passa pelo montador.

## Resultados

Mesma bateria, mesmas sementes. "Antes" é `main` (2.0.0), "depois" é esta
versão. Sequência a 29,97 quadros/s.

| fala dBFS | ruído dBFS | perfil | antes: fala cortada (ms) | antes: recall | depois: fala cortada (ms) | depois: recall |
|---|---|---|---|---|---|---|
| -20 | -70 | padrão | 0 | 0.89 | 0 | 0.97 |
| -20 | -70 | calibrado | 0 | 0.92 | 0 | 0.91 |
| -20 | -62 | padrão | 0 | 0.07 | 0 | 0.97 |
| -20 | -62 | calibrado | 0 | 0.07 | 0 | 0.83 |
| -20 | -55 | padrão | 0 | 0.00 | 0 | 0.97 |
| -20 | -55 | calibrado | 0 | 0.00 | 0 | 0.84 |
| -20 | -50 | padrão | 0 | 0.00 | 0 | 0.97 |
| -20 | -50 | calibrado | 0 | 0.00 | 0 | 0.86 |
| -20 | -45 | padrão | 0 | 0.00 | 0 | 0.95 |
| -20 | -45 | calibrado | 0 | 0.00 | 0 | 0.87 |
| -20 | -40 | padrão | 0 | 0.00 | 0 | 0.20 |
| -20 | -40 | calibrado | 0 | 0.00 | 0 | 0.34 |
| -30 | -70 | padrão | 0 | 0.91 | 0 | 0.97 |
| -30 | -70 | calibrado | 24 | 0.91 | 0 | 0.95 |
| -30 | -62 | padrão | 0 | 0.07 | 0 | 0.97 |
| -30 | -62 | calibrado | 0 | 0.21 | 0 | 0.85 |
| -30 | -55 | padrão | 0 | 0.00 | 0 | 0.95 |
| -30 | -55 | calibrado | 0 | 0.00 | 0 | 0.87 |
| -30 | -50 | padrão | 0 | 0.00 | 0 | 0.30 |
| -30 | -50 | calibrado | 0 | 0.00 | 0 | 0.34 |
| -30 | -45 | padrão | 0 | 0.00 | 0 | 0.00 |
| -30 | -45 | calibrado | 0 | 0.00 | 0 | 0.00 |
| -30 | -40 | padrão | 0 | 0.00 | 0 | 0.00 |
| -30 | -40 | calibrado | 0 | 0.00 | 0 | 0.00 |

Em todas as 72 execuções de cada lado, todo corte cai em quadro inteiro e o
WebRTC VAD concorda com a verdade construída: 0 ms de fala dentro de cortes
depois da correção.

Leitura honesta:

- Antes, o detector só funcionava com ruído abaixo de −63 dBFS. O limiar do
  painel não decidia nada (`classify` comparava com −63 fixo), então numa sala
  comum ele "não achava silêncio" e ninguém percebia.
- Com a fala a 20 dB ou menos do ruído (fala −30 com ruído −50/−45/−40), o
  detector agora recua e corta pouco ou nada. É de propósito: sem margem, cortar
  é arriscar a fala. A calibração avisa (`confident: false`) quando
  fala − piso < 25 dB.
- **Voz humana real.** Em fala do LibriVox (`eval/real/`, outra bateria deste
  projeto), a calibração com silêncio mínimo de 0,45 s cortava até 57 ms de
  fala: pausas reais de 0,45–0,6 s dentro da frase. O piso do silêncio mínimo
  calibrado agora é 0,6 s, igual ao do perfil padrão, e o pior caso caiu para
  8 ms, dentro da margem de 30 ms daquela verdade. O corpus sintético não
  pegava isso; a voz real pegou.
- A margem de 24 dB entre a fala e o limiar foi a menor que deu zero corte de
  fala nesta bateria. Foi ajustada em voz sintética em inglês; confirme na sua
  gravação rotulada antes de confiar nela em português.

**Legendas** (40 fluxos + 1 caso de borda, 29,97 quadros/s):

| Regra | Antes (1047 legendas) | Depois (827 legendas) |
|---|---|---|
| R3 > 17 caracteres/s | 54 | 2 |
| R4 < 5/6 s | 118 | 0 |
| R6 < 2 quadros | 146 | 0 |
| R7 intervalo não encadeado | 286 | 0 |
| R8 tempo inválido (`,1000`) ou sobreposição | 13 | 0 |
| R9 fora do quadro | 1041 | 0 |

As 2 que sobram são fala mais rápida que 17 caracteres/s sem espaço livre
antes da próxima legenda. Resolver isso é condensar o texto, que é decisão
editorial; o painel lista esses blocos em vez de reescrever a fala.

## Como rodar

```bash
pip install -r eval/requirements.txt    # numpy, av, webrtcvad-wheels
python -I eval/silence_eval.py --check  # sai com erro se cortar fala
node eval/captions_gen.js /tmp/srt new && python -I eval/lint_srt.py /tmp/srt/*.srt
node --test tests/*.test.js
```

Para medir outra versão: `--core caminho/core.js` (e `PP_ENGINE_DIR=pasta`
para outro `pp_engine.py`). O ffmpeg precisa ter `libflite` (o do Ubuntu tem).

## O que isto ainda não prova

- **Português real.** A voz sintética é inglesa. A lógica do detector não
  depende de idioma, mas o ajuste fino precisa da sua gravação rotulada.
- **Whisper.** Não medimos a taxa de erro de palavra nem o tempo das palavras
  do Whisper; o linter julga o que o montador faz com os tempos que recebe.
- **O Premiere em si.** `host.jsx` (ripple delete, faixa segura, backup XML)
  só roda dentro do Premiere. O próximo passo é exportar o XML da sequência
  depois do corte e comparar os pontos de edição com o plano.
