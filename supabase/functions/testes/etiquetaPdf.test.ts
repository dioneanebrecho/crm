// Roda com: deno test --allow-env --allow-read testes/etiquetaPdf.test.ts   (na pasta supabase/functions)
import assert from 'node:assert/strict'
import { PDFDocument } from 'npm:pdf-lib@1.17.1'
import { larguraDoRolo, normalizarMedidas, pdfDoRolo, type EtiquetaRolo } from '../_shared/etiquetaPdf.ts'

const et = (i: number, x: Partial<EtiquetaRolo> = {}): EtiquetaRolo => ({ codigo: `305672-UNICO-00${i}`, titulo: 'Vestido Midi Estampado Farm', tamanho: 'UNICO', preco: 189.9, ...x })
const mm = (pt: number) => Math.round(pt / 72 * 25.4 * 10) / 10

Deno.test('uma página por linha do rolo, no tamanho do papel', async () => {
  const doc = await PDFDocument.load(await pdfDoRolo({ tipo: 'rolo', etiquetas: [et(1), et(2), et(3)] }))
  assert.equal(doc.getPageCount(), 2)
  const { width, height } = doc.getPage(0).getSize()
  assert.deepEqual([mm(width), mm(height)], [110, 30])
})
Deno.test('cópias ocupam as colunas', async () => {
  assert.equal((await PDFDocument.load(await pdfDoRolo({ tipo: 'rolo', etiquetas: [et(1)] }, 2))).getPageCount(), 1)
})
Deno.test('outro papel, uma coluna, sem rodapé e sem preço', async () => {
  const doc = await PDFDocument.load(await pdfDoRolo({ tipo: 'rolo', medidas: { largura: 60, altura: 40, colunas: 1, margem: 0 }, rodape: '', etiquetas: [et(1, { preco: null })] }, 1, 300))
  assert.deepEqual([mm(doc.getPage(0).getWidth()), mm(doc.getPage(0).getHeight())], [60, 40])
})
Deno.test('nome enorme ou com emoji não quebra', async () => {
  await pdfDoRolo({ tipo: 'rolo', etiquetas: [et(1, { titulo: '👗 Conjunto ' + 'superlongoxx'.repeat(20) + ' ação' })] })
})
Deno.test('medida inválida volta ao padrão ou ao limite', () => {
  assert.equal(larguraDoRolo(normalizarMedidas({ largura: 'x', colunas: 9 })), 220)
})
Deno.test('trabalho vazio é recusado', async () => { await assert.rejects(pdfDoRolo({ tipo: 'rolo', etiquetas: [] })) })
