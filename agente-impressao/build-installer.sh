#!/usr/bin/env bash
# Gera dist-installer/ane-impressao-v<versao>.zip a partir de src/. Roda em Linux ou Mac (o pkg compila para Windows).
# Uso: npm run build:installer
set -euo pipefail
cd "$(dirname "$0")"
VERSAO="$(node -p "require('./package.json').version")"
DESTINO="$PWD/dist-installer/ane-impressao-v$VERSAO.zip"
[ ! -e "$DESTINO" ] || { echo "Ja existe $DESTINO. Suba a versao no package.json ou mova o arquivo."; exit 1; }
TRABALHO="$(mktemp -d)"
STAGE="$TRABALHO/ane-impressao"
mkdir -p "$STAGE" dist-installer

npm ci
# --no-bytecode/--public: compilando para outro sistema o bytecode falha e o pkg omitiria o fonte (o codigo nao tem segredos)
npx pkg src/index.js --targets node18-win-x64 --no-bytecode --public-packages "*" --public --output "$STAGE/ane-print-agent.exe"
cp vendor/nssm.exe vendor/AneRawPrint.exe "$STAGE/"
cp node_modules/pdf-to-printer/dist/SumatraPDF-*.exe "$STAGE/SumatraPDF.exe"
# o Windows precisa de fim de linha CRLF nos .bat; o BOM faz o Bloco de Notas abrir os acentos
for f in instalar.bat desinstalar.bat; do sed 's/\r$//; s/$/\r/' "installer-assets/$f" > "$STAGE/$f"; done
{ printf '\xEF\xBB\xBF'; sed 's/\r$//; s/$/\r/' installer-assets/LEIA-ME.txt; } > "$STAGE/LEIA-ME.txt"
chmod 644 "$STAGE"/*
(cd "$TRABALHO" && zip -q -r -X "$DESTINO" ane-impressao)
echo "Pronto: $DESTINO"
