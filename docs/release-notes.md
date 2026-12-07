## PremiumPremiere 2.0.0 — by Nappy

Primeira versão da suíte. Tudo roda na sua máquina: sem assinatura, sem API paga e sem enviar áudio para a nuvem.

### Módulos

- **Central** — estado do Premiere e do motor local, com atalho para cada módulo.
- **Módulo 01 — Silence Remover** — analisa a forma de onda da faixa escolhida, mostra o que vai sair e aplica ripple delete com vídeo, legendas e zooms sincronizados.
- **Módulo 02 — Legendas IA** — transcreve a faixa com Whisper local e cria a faixa de legendas na timeline, sincronizada com o áudio.

### Destaques

- Só silêncio de verdade é cortado: qualquer som acima do limiar interrompe o corte.
- Perfil **Padrão Nappy — A3** calibrado a partir do áudio real da sequência.
- **Modo League of Legends** protegendo abates, torres e objetivos.
- **Modo seguro** com o áudio removido guardado em um WAV, em faixa muda própria.
- **Backup automático** da sequência em XML, reimportado como cópia ao lado.
- **Desfazer no Premiere** pelo painel, além de `Ctrl+Z`.
- Modelos de transcrição escolhidos no painel (*tiny*, *small*, *medium*), baixados uma única vez.

### Arquivos

| Arquivo | Para que serve |
| --- | --- |
| `PremiumPremiere-2.0.0.zip` | Instalação completa: extensão, motor e instalador PowerShell |
| `PremiumPremiere-2.0.0.ccx` | Só a extensão CEP, para quem já tem o motor instalado |

### Requisitos

Premiere Pro 22 ou superior (testado no 26.5.2), Windows 10/11, PowerShell 5.1+ e [uv](https://docs.astral.sh/uv/).

### Instalação

```powershell
# extraia o zip em C:\PremiumPremiere e rode:
powershell -ExecutionPolicy Bypass -File C:\PremiumPremiere\install\Instalar-PremiumPremiere.ps1
```

Depois abra o Premiere e vá em **Janela › Extensões › PremiumPremiere — Central**.

### Nota sobre UXP

O painel usa CEP 12 porque um painel UXP exige o UXP Developer Tool ou um `.ccx` assinado instalado pelo UPIA — os dois vêm com o Creative Cloud Desktop, que não é necessário aqui. Detalhes em [docs/limites-cep-uxp.md](https://github.com/michaelrobertt/PremiumPremiere/blob/main/docs/limites-cep-uxp.md).
