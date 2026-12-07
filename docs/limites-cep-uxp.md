# Limites do CEP e por que não UXP

Este documento registra a decisão técnica tomada durante o desenvolvimento 2.0.0 e
as APIs do Premiere que não existem (ou se comportam de forma inesperada).

## 1. UXP não instala sem Creative Cloud Desktop

O Premiere 26 carrega painéis UXP de duas formas:

1. pelo **UXP Developer Tool**, atrelado à conta e ao CC Desktop;
2. por um pacote **`.ccx`** assinado, instalado pelo **UPIA**, também distribuído
   com o CC Desktop.

Nesta máquina não há CC Desktop, UXP Developer Tool nem UPIA. Sem eles, um painel
UXP não aparece em Janela › Plugins UXP. O CEP 12 é embutido no próprio Premiere,
carrega a extensão de uma pasta local e funciona **sem conta e sem internet** —
que é o requisito do projeto (tudo local e de graça).

Se um dia o `.ccx` for assinado por uma conta Adobe, o UXP passa a ser viável para
o painel; as APIs listadas abaixo continuariam limitando o corte.

## 2. O que o UXP faz e não faz hoje

| Recurso | UXP | CEP (ExtendScript) |
| --- | --- | --- |
| Ler sequência, clipes, in/out | sim | sim |
| Fazer ripple delete | não exposto | sim (`Sequence`/QE) |
| Criar faixa de legendas | não exposto | sim (`createCaptionTrack`) |
| Transcrição nativa (`Transcript`) | sim | não |
| Rodar sem CC Desktop | não | sim |

Ou seja, mesmo com UXP o corte e a legenda dependeriam do lado ExtendScript.

## 3. APIs ausentes descobertas na prática

- **`overwriteClip(item, time)` ignora in/out do item** a menos que
  `item.setInPoint(s, 4)` / `setOutPoint(s, 4)` tenham sido chamados antes; os
  argumentos extras (`track`, `overwrite`) não têm efeito.
- **O vídeo do clipe cai sempre na faixa de vídeo de mesmo índice** da faixa de
  áudio alvo, e o Premiere **cria** a faixa de vídeo se ela não existir. Por
  isso a faixa segura é alimentada por um **WAV** (áudio puro): um item só de
  áudio não gera clipe de vídeo.
- **Não existe API pública para remover clipes ou faixas.** `track.remove`, e
  `clips.remove` não existem. A recuperação é `Ctrl+Z`, a sequência de backup ou
  Arquivo › Reverter.
- **`track.setName` não existe**; `track.name = 'x'` funciona.
- **`Sequence.createCaptionTrack`** exige `(projectItemDoSrt, startAtTime, formato)`.
  Chamada só com `startAtTime` devolve *Illegal Parameter type*; não há como criar
  a faixa vazia antes de importar o `.srt`.
- **`captionTracks` não é exposto** no extensor de sequência, então a contagem de
  faixas de legenda não é legível: a confirmação vem do retorno de
  `createCaptionTrack`.
- **`sequence.end` é `undefined`**; o fim da sequência vem dos clipes de vídeo.
- **ExtendScript não tem `JSON`** e `in` é palavra reservada em chaves literais
  (usar `{'in': v}`). A ponte serializa à mão.
- **`Sequence.exportAsFinalCutProXML` não exporta faixas de legendas.** Legendas só
  existem dentro do Premiere; o backup XML cobre o corte, não a legenda.
- **`app.project.createNewSequence` abre um diálogo modal** e bloqueia o thread
  do ExtendScript até alguém clicar em OK. Não use em automação.

## 4. O que isso custou no desenho

- Faixa segura = WAV concatenado dos trechos removidos, colocado no zero e mudo.
- Legendas = `.srt` gerado pelo painel → importado → `createCaptionTrack(item, 0)`.
- Backup = XML + reimportação como sequência cópia.
- Corte = recomposição da faixa com `overwriteClip` recortado por in/out.
