# PremiumPremiere

<p align="center"><b>by Nappy</b></p>

Suíte de painéis para o **Adobe Premiere Pro** que resolve as duas tarefas que mais
consomem tempo na edição: **apagar silêncios** e **legendar com IA local**. Tudo roda
na sua máquina, sem assinatura, sem API paga e sem enviar áudio para a nuvem.

Cada módulo abre em um painel próprio em **Janela › Extensões**, com a mesma identidade
visual e o mesmo estado do Premiere. Não existe janela gigante: você abre só o que vai
usar naquele corte.

![Central do PremiumPremiere](docs/images/01-central.png)

## Sumário

- [Módulos](#módulos)
- [Download](#download)
- [Instalação](#instalação)
- [Módulo 01 — Silence Remover](#módulo-01--silence-remover)
- [Módulo 02 — Legendas IA](#módulo-02--legendas-ia)
- [Como o silêncio é detectado](#como-o-silêncio-é-detectado)
- [Modo seguro, backup e desfazer](#modo-seguro-backup-e-desfazer)
- [Desempenho](#desempenho)
- [Por que CEP e não UXP](#por-que-cep-e-não-uxp)
- [Solução de problemas](#solução-de-problemas)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Créditos](#créditos)

## Módulos

| Módulo | O que faz | Onde abre |
| --- | --- | --- |
| **Central** | Estado do Premiere e do motor local, atalho para cada módulo | Janela › Extensões › PremiumPremiere — Central |
| **Módulo 01 — Silence Remover** | Mede a forma de onda, mostra o que vai sair e aplica ripple delete sincronizado | Janela › Extensões › PremiumPremiere — Silence Remover |
| **Módulo 02 — Legendas IA** | Transcreve a faixa com Whisper local e cria a faixa de legendas na timeline | Janela › Extensões › PremiumPremiere — Legendas IA |

## Download

A versão mais recente fica em **[Releases](https://github.com/michaelrobertt/PremiumPremiere/releases/latest)**.
O arquivo `PremiumPremiere-2.0.0.zip` traz a extensão, o motor e o instalador.

## Instalação

Requisitos: **Windows 10/11**, **Premiere Pro 22 ou superior** (testado no 26.5.2),
**PowerShell 5.1+** e **uv** (o instalador baixa sozinho se faltar).

```powershell
# 1. baixe a release e extraia em C:\PremiumPremiere
# 2. rode o instalador
powershell -ExecutionPolicy Bypass -File C:\PremiumPremiere\install\Instalar-PremiumPremiere.ps1
```

O instalador faz três coisas:

1. cria o ambiente Python isolado em `engine\.venv` e instala as bibliotecas locais;
2. copia a extensão para `%APPDATA%\Adobe\CEP\extensions\PremiumPremiere`;
3. confere se o Premiere está fechado e lembra de reiniciá-lo.

Na primeira transcrição o Whisper baixa o modelo escolhido (~500 MB para o *small*)
para `engine\cache\models`. Depois disso, tudo funciona **offline**. Você também pode
baixar antes pelo botão de instalação que aparece no painel de Legendas.

## Módulo 01 — Silence Remover

![Silence Remover](docs/images/02-silence-remover.png)

1. Abra a sequência e escolha a faixa de áudio no painel.
2. Clique em **Calibrar** (opcional): o painel mede o ruído e o nível de fala da
   sequência e ajusta limiar, silêncio mínimo, padding e junção sozinho. O perfil
   resultante é o **Padrão Nappy — A3**.
3. Clique em **Analisar áudio da faixa**.
4. Confira a lista de trechos, o gráfico e o total que sai.
5. Clique em **Aplicar cortes na timeline**.

O corte é aplicado com ripple delete: vídeo, legendas, marcadores e zooms que
estejam presos à sequência andam juntos. Nada desalinha.

### Parâmetros

| Parâmetro | Padrão | O que faz |
| --- | --- | --- |
| Limiar de silêncio | −40 dBFS | Abaixo disso o áudio é considerado silêncio |
| Silêncio mínimo | 0,6 s | Pausa menor que isso não vira corte |
| Padding | 0,15 s | Sobra de silêncio nas duas pontas, para não cortar o início da palavra |
| Junção | 0,2 s | Cuts separados por menos que isso são fundidos em um só |
| Preservar mínimo | 0,3 s | Não deixa um pedaço de fala espremido entre dois cortes |
| Sensibilidade | 5 | Rigor com que um som interrompe o corte |

### Modos

- **Narração** — só entra na lista o que é silêncio de verdade.
- **League of Legends** — protege eventos de jogo (abate, torre, objetivo) mesmo
  quando ninguém está falando, para o corte não apagar um som importante da partida.

## Módulo 02 — Legendas IA

![Legendas IA](docs/images/03-legendas-ia.png)

1. Escolha a faixa de áudio, o modelo e o idioma.
2. Clique em **Transcrever faixa**.
3. Revise os blocos no painel (tempo, texto, quebra de linha).
4. Clique em **Inserir no Premiere**.

O painel gera um `.srt`, importa para o projeto e cria a faixa de legendas na
sequência via `Sequence.createCaptionTrack`, já sincronizada com o áudio.

- **Modelos** — *tiny* (rápido), *small* (equilibrado), *medium* (preciso).
- **Idiomas** — português, inglês, espanhol ou detecção automática.
- **Modo League of Legends** — troca gírias e nomes para o vocabulário do jogo
  (gank, ff, tilt, penta, barão e afins) sem perder o texto original.
- **Destacar palavra atual** — prepara o texto palavra por palavra para estilos
  de legenda destacada.

## Como o silêncio é detectado

O painel pede ao motor local os níveis em dBFS da faixa escolhida, fatia o áudio
em blocos de 100 ms e classifica cada bloco em três estados:

```
rmsDb <= -63 dBFS  e  soundRatio < sustain   -> silêncio
acima do limiar, com picos                   -> som
entre os dois                                -> ambíguo
```

Uma sequência de blocos só vira corte quando **todos** os blocos são silêncio.
Qualquer som no meio — respiração, tosse, teclado, música baixa — quebra a
sequência. É a regra que evita o corte agressivo que come o fim das frases.

## Modo seguro, backup e desfazer

Antes de cortar, o painel:

1. exporta a sequência para um XML em `NappySilencio Backups` e a importa de volta
   como uma cópia inteira ao lado da original;
2. monta um WAV com todo o áudio removido e o coloca em uma faixa muda chamada
   **PremiumPremiere Backup**. Esse WAV é áudio puro: nunca cria clipe de vídeo
   nem estica a sequência.

Com isso existem três caminhos de volta: `Ctrl+Z` no Premiere, a sequência de
backup ao lado da original, ou a faixa de segurança — que começa no zero da
sequência e guarda, em ordem, tudo o que saiu.

## Desempenho

Medido nesta máquina (Ryzen + RTX 3060 12 GB, Premiere 26.5.2):

| Tarefa | Tempo |
| --- | --- |
| Análise de 30 s de áudio | ~4 s |
| Aplicação de 5 cortes com backup e faixa segura | ~2 s |
| Transcrição de 12 s com *small* na GPU | ~2 s |
| Calibração de uma faixa de 30 s | ~9 s |

Faixas longas são medidas em streaming, bloco por bloco, sem carregar o áudio
inteiro na memória.

## Por que CEP e não UXP

O pedido original era UXP primeiro. Nesta máquina, e em qualquer instalação
sem **Creative Cloud Desktop**, um painel UXP não é instalável: o carregamento
exige o UXP Developer Tool ou um `.ccx` assinado instalado pelo UPIA, e os dois
dependem do CC Desktop. O CEP 12, que já vem dentro do Premiere, carrega a
extensão por pasta e funciona offline.

Ou seja: CEP aqui não é preguiça, é o único caminho que instala de graça e sem
ligar em conta Adobe. O detalhamento está em
[docs/limites-cep-uxp.md](docs/limites-cep-uxp.md).

Limitação conhecida: o Premiere não expõe API para inserir um clipe de legenda
por script. A solução usada é `createCaptionTrack(item, 0)`, que consome o
`.srt` importado e cria a faixa com as legendas posicionadas.

## Solução de problemas

**O painel não aparece em Janela › Extensões.**
Confirme a pasta `%APPDATA%\Adobe\CEP\extensions\PremiumPremiere\CSXS\manifest.xml`
e reinicie o Premiere. Em último caso, ligue o modo de desenvolvimento:

```powershell
reg add HKCU\Software\Adobe\CSXS.12 /v PlayerDebugMode /t REG_SZ /d 1 /f
```

**“Motor offline”.**
O painel só encontra o motor se existir `pythonw.exe` dentro de `engine\.venv`.
Rode o instalador de novo e veja o log em `%LOCALAPPDATA%\Temp\CEP12-PPRO.log`.

**A transcrição diz que não reconheceu fala.**
Confira se a faixa escolhida tem áudio de verdade (o painel mostra quantos clipes
cada faixa tem) e se o idioma está certo.

**O modo seguro avisou que não há faixa livre.**
A sequência precisa de pelo menos uma faixa de áudio vazia. Crie uma em
Sequência › Adicionar faixas e aplique de novo.

## Estrutura do projeto

```
PremiumPremiere/
├─ cep/PremiumPremiere/       extensão CEP (HTML, CSS, JS e host.jsx)
│  ├─ js/core.js              detecção e plano de cortes
│  ├─ js/bridge.js            ponte painel <-> Premiere <-> motor local
│  └─ jsx/host.jsx            ExtendScript: cortes, backup, faixa segura, legendas
├─ engine/                    motor Python local (HTTP em 127.0.0.1, token)
├─ install/                   instalador PowerShell
├─ scripts/                   build da release (.ccx e .zip)
└─ docs/                      imagens e documentação técnica
```

## Créditos

Feito por **Nappy**. Bibliotecas de terceiros e suas licenças estão em
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Código sob [MIT](LICENSE).
