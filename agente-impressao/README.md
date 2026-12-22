# Agente de impressão: CRM Ane Brechó

Programa que roda no computador da impressora. Busca a fila na Edge Function `impressao-agente` e imprime. Adaptado do `zstock-print-agent`.
Um agente por computador, com quantas impressoras houver nele; cada impressora é cadastrada no painel com o nome que a loja quiser.

- `windows`: PDF pelo driver, em tamanho real (Argox OS-214 plus e outras). O desenho é feito no servidor (`supabase/functions/_shared/etiquetaPdf.ts`),
  então mudar a etiqueta não exige reinstalar o agente. O agente procura no driver o papel com a medida da etiqueta (`AneRawPrint.exe --papel`).
- `zpl_windows` e `zpl_tcp`: ZPL direto, para impressoras que aceitam essa linguagem.

## Pacote para o Windows
`npm run build:installer` gera `dist-installer/ane-impressao-v<versão>.zip`. A instalação está em `installer-assets/LEIA-ME.txt`.
`vendor/AneRawPrint.exe` vem de `vendor/AneRawPrint.cs` (`mcs -platform:x86`); `vendor/nssm.exe` mantém o agente como serviço.

## Desenvolvimento
`npm install`, `node src/index.js --parear` e `node src/index.js`. Para outro projeto Supabase: `ANE_SUPABASE_URL` e `ANE_ANON_KEY`.
Testes: `npm test`. Nada aqui é segredo; a credencial fica em `credencial.dat`, criptografada no Windows.
