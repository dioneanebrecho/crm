const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { opcoesSumatra } = require('../src/lib/print');
const { gravarPdfBase64 } = require('../src/lib/pdf');

test('rolo mais largo que alto sai sem girar, em tamanho real e no papel achado', () => {
  assert.deepEqual(opcoesSumatra(1, { escala: 'noscale', papel: { largura_mm: 110, altura_mm: 30 } }, 257),
    { copies: 1, scale: 'noscale', orientation: 'landscape', monochrome: true, paperKind: 257 });
});
test('etiqueta mais alta que larga fica em retrato', () => {
  assert.equal(opcoesSumatra(1, { papel: { largura_mm: 40, altura_mm: 60 } }, 300).orientation, 'portrait');
});
test('sem papel informado, vale a orientacao do cadastro', () => {
  assert.equal(opcoesSumatra(2, { orientacao: 'x' }).orientation, undefined);
});
test('so grava o que for PDF', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'ane-'));
  const f = gravarPdfBase64(Buffer.from('%PDF-1.7 ok').toString('base64'), pasta);
  assert.equal(fs.readFileSync(f, 'latin1'), '%PDF-1.7 ok');
  assert.throws(() => gravarPdfBase64(Buffer.from('<html>').toString('base64'), pasta), /PDF invalido/);
});
