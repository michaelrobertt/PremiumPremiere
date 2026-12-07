# Contribuindo

Valeu pelo interesse. O projeto é pequeno e o fluxo é direto.

## Como rodar em modo de desenvolvimento

1. Copie a extensão para a pasta de extensões do CEP:

   ```powershell
   robocopy cep\PremiumPremiere "$env:APPDATA\Adobe\CEP\extensions\PremiumPremiere" /MIR
   ```

2. Ligue o modo de depuração (uma vez só):

   ```powershell
   reg add HKCU\Software\Adobe\CSXS.12 /v PlayerDebugMode /t REG_SZ /d 1 /f
   ```

3. Crie o ambiente do motor:

   ```powershell
   uv venv engine\.venv --python 3.12
   uv pip install --python engine\.venv\Scripts\python.exe -r engine\requirements.txt
   ```

4. No Chrome, abra `http://localhost:8093` com o painel aberto para inspecionar.
   O log do CEP fica em `%LOCALAPPDATA%\Temp\CEP12-PPRO.log`.

## Regras do código

- JavaScript do painel em ES2018, sem framework e sem dependência de CDN.
- ExtendScript precisa continuar ES3: sem `JSON`, sem `let`, sem arrow function.
- Textos, comentários e mensagens em português.
- Ícones sempre em SVG inline; nada de emoji na interface.

## Enviando uma mudança

1. Crie um branch curto (`fix/corte-fim-de-frase`).
2. Teste em uma cópia de projeto, nunca no projeto de trabalho.
3. Descreva no pull request o que mudou e como testou.

## Licença

Ao contribuir você concorda em publicar o código sob a licença MIT do projeto.
