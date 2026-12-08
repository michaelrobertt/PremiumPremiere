## PremiumPremiere 2.1.0 — by Nappy

Esta versão não traz módulo novo. Ela faz o Silence Remover e as Legendas IA
fazerem o que prometem, e mostra os números de cada afirmação.

### O que muda para você

- **O Silence Remover funciona em sala com ruído.** Na 2.0.0, o limiar do painel
  não decidia nada: acima de −63 dBFS de ruído de fundo, que é o comum em microfone
  doméstico, o painel não achava corte nenhum. Agora o limiar decide e nunca chega
  perto demais da sua voz.
- **IA de fala (ligada por padrão).** O Silero VAD local, que já vinha com as
  legendas, diz onde há voz. Em sala barulhenta, o painel acha 72% das pausas,
  contra 16% sem a IA, e não corta fala nem som de jogo.
- **Calibrar ficou mais seguro.** A calibração não encurta mais as pausas e o
  padding em sala ruidosa, e não é mais descartada depois de cada análise.
- **Legendas no padrão Netflix pt-BR.** Até 42 caracteres em 2 linhas,
  17 caracteres/s, de 5/6 s a 7 s, 2 quadros entre blocos e tempos no quadro da
  sequência. Blocos rápidos demais para ler aparecem marcados para você condensar.
  O bug do `,1000` no `.srt` foi corrigido.

### Medido, não prometido

| | 2.0.0 | 2.1.0 |
| --- | --- | --- |
| Fala cortada (voz sintética, 72 cenários) | até 24 ms | 0 ms |
| Fala cortada (voz humana real, calibrado) | — | 8 ms (dentro da margem de 30 ms) |
| Pausas achadas, voz a −20 dBFS, ruído −62 a −45 dBFS | 0–7% | 83–97% |
| Violações das regras Netflix (40 transcrições de teste) | 1.658 | 2 |

Método e tabelas completas: `eval/README.md` e `eval/real/README.md`.

### Arquivos

| Arquivo | Para que serve |
| --- | --- |
| `PremiumPremiere-2.1.0.zip` | Instalação completa: extensão, motor e instalador PowerShell |
| `PremiumPremiere-2.1.0.ccx` | Só a extensão CEP, para quem já tem o motor instalado |

### Atualizando da 2.0.0

Extraia o zip por cima da pasta antiga e rode o instalador de novo. As
bibliotecas são as mesmas, então ele só confere o ambiente e copia a extensão
nova. Reinicie o Premiere.

### Requisitos

Premiere Pro 22 ou superior (testado no 26.5.2), Windows 10/11, PowerShell 5.1+ e [uv](https://docs.astral.sh/uv/).
