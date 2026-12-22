const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function gravarPdf(buffer, tempDir) {
  fs.mkdirSync(tempDir, { recursive: true });
  const filePath = path.join(tempDir, `${crypto.randomUUID()}.pdf`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

/** Etiqueta do rolo: o PDF vem pronto do servidor, dentro do proprio trabalho. */
function gravarPdfBase64(base64, tempDir) {
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('O servidor enviou um PDF invalido.');
  return gravarPdf(buffer, tempDir);
}

/**
 * Baixa o PDF de uma URL (Supabase Storage) para um arquivo temporario local,
 * que e o formato que o spooler do Windows / SumatraPDF esperam para imprimir.
 */
async function baixarPdf(url, tempDir) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Falha ao baixar PDF da fila (HTTP ${res.status}).`);
  }
  return gravarPdf(Buffer.from(await res.arrayBuffer()), tempDir);
}

module.exports = { baixarPdf, gravarPdfBase64 };
