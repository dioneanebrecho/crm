// Copia o leitor de texto (tesseract.js) e o idioma português para public/ocr, servidos pelo próprio painel:
// a leitura da etiqueta roda no aparelho, sem serviço externo nem CDN. Roda antes do dev e do build (public/ocr fica fora do git).
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')
const nm = join(raiz, 'node_modules')
const destino = join(raiz, 'public', 'ocr')
mkdirSync(destino, { recursive: true })
const arquivos = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  // só os núcleos LSTM (o idioma "best_int" é só LSTM); o tesseract.js escolhe conforme o aparelho suporta SIMD
  ['tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js'],
  ['@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz', 'por.traineddata.gz'],
]
for (const [de, para] of arquivos) {
  const o = join(nm, de), d = join(destino, para)
  if (!existsSync(o)) { console.error(`ocr: falta ${de} (rode npm install)`); process.exit(1) }
  if (!existsSync(d) || statSync(d).size !== statSync(o).size) copyFileSync(o, d)
}
console.log(`ocr ok: ${arquivos.length} arquivos em public/ocr`)
