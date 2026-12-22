// Leitura dos textos da etiqueta do fabricante (tipo/modelo, REF, COR, preço, tamanho) no próprio aparelho, com o
// tesseract.js carregado só quando precisa. O leitor e o idioma português são servidos pelo painel (public/ocr, copiados
// por scripts/copiar-ocr.mjs): nada vai para serviço externo. O parser é separado para poder ser testado sem navegador.

export interface LeituraEtiqueta {
  tipo: string | null; modelo: string | null; ref: string | null; cor: string | null
  /** Número impresso que parece preço (ex.: 18999 → 189,99). É só um palpite: a tela pede para conferir. */
  preco_etiqueta: number | null; tamanho: string | null; codigo: string | null; texto_bruto: string
}

const TAMANHOS = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'EG', 'EGG', 'G1', 'G2', 'G3', 'U', 'UN', 'UNICO']
const ehTamanho = (t: string) => TAMANHOS.includes(t) || (/^\d{2}$/.test(t) && Number(t) >= 34 && Number(t) <= 48)
// erros comuns do OCR em campos numéricos
const digitos = (s: string) => s.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8')
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const titulo = (s: string) => s.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())

export function analisarEtiqueta(texto: string): LeituraEtiqueta {
  const linhas = texto.split(/\r?\n/).map((l) => l.replace(/[“”"'`´]/g, '').replace(/\s+/g, ' ').trim()).filter((l) => l.length > 0)
  const up = linhas.map((l) => semAcento(l).toUpperCase())
  let tipo: string | null = null, modelo: string | null = null, ref: string | null = null, cor: string | null = null
  let preco: number | null = null, tamanho: string | null = null, codigo: string | null = null

  for (let i = 0; i < up.length; i++) {
    const l = up[i]
    const mRef = l.match(/\bR[EF]{1,2}\.?\s*[:.\-]?\s*([0-9OIl][0-9OIlSB.\-/ ]{2,20})/)
    if (!ref && mRef) { ref = digitos(mRef[1]).replace(/\s+/g, '').replace(/[.\-/]+$/, ''); continue }
    const mCor = l.match(/\bC[O0]R\s*[:.\-]?\s*([A-Z][A-Z ]{1,30})/)
    if (!cor && mCor) { cor = titulo(linhas[i].slice(linhas[i].length - mCor[1].length).trim() || mCor[1].trim()); continue }
    // código de barras impresso embaixo das barras: 8 a 14 dígitos, com espaços
    const soDig = digitos(l).replace(/[\s.]/g, '')
    if (!codigo && /^\d{8,14}$/.test(soDig) && /\d[\d ]{7,20}/.test(l)) { codigo = soDig; continue }
    // "TIPO / MODELO"
    if (!modelo && /[A-Z]{2,}\s*[/|\\]\s*[A-Z]{2,}/.test(l) && !/\d{3,}/.test(l)) {
      const [a, ...b] = linhas[i].split(/\s*[/|\\]\s*/)
      tipo = titulo(a.trim()); modelo = titulo(b.join(' ').trim()); continue
    }
    // linha com preço e/ou tamanho: "18999   GG"
    const toks = digitos(l).split(/\s+/)
    const tamTok = l.split(/\s+/).find((t) => ehTamanho(t.replace(/[^A-Z0-9]/g, '')))
    const precoTok = toks.find((t) => /^\d{3,6}$/.test(t) && !(tamTok && t === tamTok))
    const precoVirgula = toks.find((t) => /^(R\$)?\d{1,4}[,.]\d{2}$/.test(t))
    if (!preco && precoVirgula) preco = Number(precoVirgula.replace(/^R\$/, '').replace(',', '.'))
    else if (!preco && precoTok && (tamTok || /^\d{3,6}(\s|$)/.test(digitos(l)))) {
      const n = Number(precoTok)
      if (n >= 500 && n <= 999999) preco = Math.round(n) / 100
    }
    if (!tamanho && tamTok) {
      const t = tamTok.replace(/[^A-Z0-9]/g, '')
      // uma letra solta só vale numa linha curta (evita o "P" de uma palavra quebrada)
      if (t.length > 1 || toks.length <= 3) tamanho = t === 'UN' || t === 'U' ? 'UNICO' : t
    }
  }
  // sem "TIPO / MODELO": a primeira linha só de letras vira o modelo
  if (!modelo) {
    const i = up.findIndex((l) => /^[A-Z ]{4,}$/.test(l) && !/\b(REF|COR|TAM|TAMANHO|MADE|BRASIL|INDUSTRIA)\b/.test(l))
    if (i >= 0) modelo = titulo(linhas[i])
  }
  return { tipo, modelo, ref, cor, preco_etiqueta: preco, tamanho, codigo, texto_bruto: texto.slice(0, 2000) }
}

/** Termos de busca no site, do mais específico ao mais amplo: modelo, tipo + modelo, primeira palavra do modelo. */
export function termosDaEtiqueta(e: LeituraEtiqueta | null): string[] {
  if (!e?.modelo) return []
  const m = e.modelo.trim()
  const lista = [m, e.tipo ? `${e.tipo} ${m}` : '', m.split(/\s+/)[0].length >= 3 ? m.split(/\s+/)[0] : '']
  return [...new Set(lista.filter((t) => t.length >= 2).map((t) => t.toLowerCase()))]
}

export const resumoEtiqueta = (e: LeituraEtiqueta) =>
  [[e.tipo, e.modelo].filter(Boolean).join(' '), e.ref && `Ref ${e.ref}`, e.cor, e.tamanho === 'UNICO' ? 'U' : e.tamanho,
    e.preco_etiqueta != null && `${e.preco_etiqueta.toFixed(2).replace('.', ',')}?`].filter(Boolean).join(' · ')

/** Compara sem acento e sem maiúsculas (ROSE x Rosê). */
export const mesmaPalavra = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && semAcento(a).toLowerCase().replace(/\s+/g, '') === semAcento(b).toLowerCase().replace(/\s+/g, '')

// ---------------------------------------------------------------- OCR (navegador)
type Trabalhador = { recognize: (img: Blob | HTMLCanvasElement) => Promise<{ data: { text: string } }> }
let trabalhador: Promise<Trabalhador> | null = null

function iniciar(): Promise<Trabalhador> {
  trabalhador ??= (async () => {
    const { createWorker, OEM, PSM } = await import('tesseract.js')
    const base = `${import.meta.env.BASE_URL}ocr`
    const w = await createWorker('por', OEM.LSTM_ONLY, {
      workerPath: `${base}/worker.min.js`, corePath: base, langPath: base, gzip: true, workerBlobURL: false,
    })
    await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT })
    return w as unknown as Trabalhador
  })().catch((e) => { trabalhador = null; throw e })
  return trabalhador
}

/** Lê os textos de uma foto (arquivo ou quadro da câmera). Devolve null se o leitor não carregar. */
export async function lerEtiqueta(imagem: Blob): Promise<LeituraEtiqueta | null> {
  try {
    const w = await iniciar()
    const { data } = await w.recognize(imagem)
    return analisarEtiqueta(data.text ?? '')
  } catch { return null }
}
