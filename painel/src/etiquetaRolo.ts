import qrcode from 'qrcode-generator'
import { linkDaUnidade } from './codigoEtiqueta'

// Etiqueta de peça impressa pelo navegador, para rolo com uma ou mais colunas (Argox e outras térmicas com driver instalado).
// Cada página é uma linha do rolo, com a largura do papel inteiro. Medidas em mm.
export interface MedidasRolo { largura: number; altura: number; colunas: number; vao: number; margem: number; ajusteX: number; ajusteY: number }
export interface Etiqueta { codigo: string; titulo: string; tamanho: string; preco: string | null }

// Rolo da loja: 110 × 30 mm com duas etiquetas por linha (medida do Dione, 22/12/2026). A largura de cada etiqueta e o vão
// foram deduzidos da foto do rolo; por isso são ajustáveis na tela.
export const MEDIDAS_PADRAO: MedidasRolo = { largura: 50, altura: 30, colunas: 2, vao: 5, margem: 2.5, ajusteX: 0, ajusteY: 0 }
export const LIMITES: Record<keyof MedidasRolo, [number, number]> = {
  largura: [20, 110], altura: [15, 100], colunas: [1, 4], vao: [0, 20], margem: [0, 20], ajusteX: [-10, 10], ajusteY: [-10, 10],
}

const r2 = (n: number) => Math.round(n * 100) / 100
export const larguraDoRolo = (m: MedidasRolo) => r2(m.margem * 2 + m.largura * m.colunas + m.vao * (m.colunas - 1))

export function normalizarMedidas(x: unknown): MedidasRolo {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
  const m = { ...MEDIDAS_PADRAO }
  for (const k of Object.keys(LIMITES) as (keyof MedidasRolo)[]) {
    const n = Number(o[k])
    if (o[k] == null || o[k] === '' || !Number.isFinite(n)) continue
    const v = Math.min(LIMITES[k][1], Math.max(LIMITES[k][0], n))
    m[k] = k === 'colunas' ? Math.round(v) : v
  }
  return m
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

const PONTO = 25.4 / 203     // um ponto da cabeça térmica de 203 dpi
const SILENCIO = 4           // margem branca que a norma do QR pede, em módulos de cada lado
const PONTOS_MIN = 3         // módulo de 0,38 mm: abaixo disso a leitura pelo celular falha com frequência
const PT = 0.3528
const ALTURA_RODAPE = 2.8     // mm reservados embaixo para o aviso da loja
export const RODAPE_PADRAO = 'NÃO TROCAMOS MERCADORIA'

/** Lado do QR com a margem branca. O módulo é múltiplo inteiro do ponto da impressora, para as bordas saírem nítidas. */
export function medirQr(modulos: number, m: MedidasRolo): { lado: number; pontos: number } {
  const total = modulos + SILENCIO * 2
  const espaco = Math.min(m.altura - 2 - ALTURA_RODAPE, m.largura * 0.5)
  const pontos = Math.max(1, Math.min(8, Math.floor(espaco / total / PONTO)))
  return { lado: total * pontos * PONTO, pontos }
}

function montarQr(texto: string) {
  const q = qrcode(0, 'M'); q.addData(texto, 'Byte'); q.make()
  const n = q.getModuleCount()
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!q.isDark(y, x)) continue
    let w = 1
    while (x + w < n && q.isDark(y, x + w)) w++
    d += `M${x + SILENCIO} ${y + SILENCIO}h${w}v1h-${w}z`
    x += w
  }
  const t = n + SILENCIO * 2
  return { n, svg: (lado: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" style="display:block;width:${lado}mm;height:${lado}mm" shape-rendering="crispEdges"><path d="${d}" fill="#000"/></svg>` }
}

/** false quando a etiqueta é pequena demais para um QR que o celular leia bem. */
export function qrLegivel(codigo: string, m: MedidasRolo): boolean {
  return medirQr(montarQr(linkDaUnidade(codigo)).n, m).pontos >= PONTOS_MIN
}

/** Maior letra (pt) em que o texto cabe no espaço, quebrando por palavra. Estimativa folgada para Arial em negrito. */
export function tamanhoDaLetra(texto: string, larguraMm: number, alturaMm: number, max = 11, min = 5): { pt: number; linhas: number } {
  const palavras = texto.trim().split(/[ \t\n]+/)
  for (let pt = max; ; pt -= 0.5) {
    const larg = (s: string) => [...s].reduce((t, c) => t + (/[MW@%]/.test(c) ? 0.92 : /[A-Z0-9ÁÉÍÓÚÂÊÔÃÕÇ]/.test(c) ? 0.74 : /[mw]/.test(c) ? 0.9 : 0.6), 0) * pt * PT
    let linhas = 1, atual = 0, cabe = true
    for (const p of palavras) {
      const w = larg(p)
      if (w > larguraMm) cabe = false
      if (atual > 0 && atual + 0.28 * pt * PT + w > larguraMm) { linhas++; atual = w } else atual += (atual > 0 ? 0.28 * pt * PT : 0) + w
    }
    const cabem = Math.max(1, Math.floor(alturaMm / (pt * PT * 1.12)))
    if ((cabe && linhas <= cabem) || pt <= min) return { pt, linhas: cabem }
  }
}

const MM_LINHA = PT * 1.15
/** Texto que não pode quebrar (grade, preço, código, rodapé): maior letra que cabe em uma linha. */
const linhaUnica = (t: string, largura: number, altura: number, max: number) => tamanhoDaLetra(t.replace(/\s/g, '\u00a0'), largura, altura, max, 4).pt

/** Uma etiqueta: QR com área livre à esquerda; descrição, grade, preço e código à direita; rodapé embaixo.
 *  Só estilos embutidos, para servir à tela e à impressão. */
export function etiquetaHtml(e: Etiqueta, m: MedidasRolo, rodape = RODAPE_PADRAO): string {
  const qr = montarQr(linkDaUnidade(e.codigo))
  const { lado } = medirQr(qr.n, m)
  const folga = 1
  const larg = m.largura - lado - folga * 2
  const util = m.altura - folga * 2
  const aviso = rodape.trim()
  const ptAviso = aviso ? linhaUnica(aviso, m.largura - folga * 4, ALTURA_RODAPE, 7) : 0
  const alt = util - (aviso ? ALTURA_RODAPE : 0)
  const grade = `TAM ${e.tamanho}`
  const ptGrade = linhaUnica(grade, larg, alt * 0.2, 13)
  const ptPreco = e.preco ? linhaUnica(e.preco, larg, alt * 0.24, 16) : 0
  const ptCod = linhaUnica(e.codigo, larg, alt * 0.13, 8)
  const altNome = alt - (ptGrade + ptPreco + ptCod) * MM_LINHA - 0.8
  const nome = tamanhoDaLetra(e.titulo, larg, altNome)
  const linhaNome = nome.pt * PT * 1.12
  const linha = (t: string, pt: number, negrito = true) => `<div style="font-weight:${negrito ? 700 : 400};font-size:${pt}pt;line-height:1.15;white-space:nowrap">${esc(t)}</div>`
  return `<div style="box-sizing:border-box;width:${m.largura}mm;height:${m.altura}mm;padding:${folga}mm 0;overflow:hidden;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;text-align:left">`
    + `<div style="display:flex;align-items:center;height:${alt}mm"><div style="flex:none;width:${lado}mm">${qr.svg(lado)}</div>`
    + `<div style="box-sizing:border-box;width:${larg + folga}mm;height:${alt}mm;padding-left:${folga}mm;display:flex;flex-direction:column;justify-content:space-between">`
    + `<div style="font-weight:700;font-size:${nome.pt}pt;line-height:${linhaNome}mm;max-height:${Math.max(1, Math.floor(altNome / linhaNome)) * linhaNome}mm;overflow:hidden;overflow-wrap:anywhere">${esc(e.titulo)}</div>`
    + `<div>${linha(grade, ptGrade)}${e.preco ? linha(e.preco, ptPreco) : ''}${linha(e.codigo, ptCod, false)}</div></div></div>`
    + (aviso ? `<div style="height:${ALTURA_RODAPE}mm;line-height:${ALTURA_RODAPE}mm;font-size:${ptAviso}pt;font-weight:700;text-align:center;white-space:nowrap">${esc(aviso)}</div>` : '')
    + '</div>'
}

/** Documento de impressão: uma página por linha do rolo. */
export function documentoRolo(etiquetas: Etiqueta[], m: MedidasRolo, rodape = RODAPE_PADRAO): string {
  const total = larguraDoRolo(m)
  const linhas: string[] = []
  for (let i = 0; i < etiquetas.length; i += m.colunas) {
    linhas.push(`<section>${etiquetas.slice(i, i + m.colunas).map((e, c) =>
      `<div style="position:absolute;top:${m.ajusteY}mm;left:${r2(m.margem + c * (m.largura + m.vao) + m.ajusteX)}mm">${etiquetaHtml(e, m, rodape)}</div>`).join('')}</section>`)
  }
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Etiquetas</title><style>
    @page { size: ${total}mm ${m.altura}mm; margin: 0 }
    html, body { margin: 0; padding: 0 }
    section { position: relative; width: ${total}mm; height: ${m.altura}mm; overflow: hidden; break-after: page; break-inside: avoid }
    section:last-child { break-after: auto }
    @media screen { body { background: #ddd; padding: 8px } section { background: #f6f2e8; margin: 0 auto 8px } }
  </style></head><body>${linhas.join('')}</body></html>`
}

/** Abre a janela só com as etiquetas e chama a impressão. Devolve false se o navegador bloqueou a janela. */
export function imprimirRolo(etiquetas: Etiqueta[], m: MedidasRolo, rodape: string): boolean {
  const w = window.open('', '_blank', 'width=720,height=800')
  if (!w) return false
  w.document.write(documentoRolo(etiquetas, m, rodape))
  w.document.close()
  // chamado daqui, e não por script dentro da janela, porque a política de segurança do painel bloqueia script embutido
  window.setTimeout(() => { if (!w.closed) { w.focus(); w.print() } }, 300)
  return true
}

/** Medidas do rolo e aviso do rodapé guardados neste navegador pela aba Etiquetas da peça (as mesmas chaves). */
export function configRoloSalva(empresa: string): { medidas: MedidasRolo; rodape: string } {
  let medidas = MEDIDAS_PADRAO, rodape = RODAPE_PADRAO
  try { medidas = normalizarMedidas(JSON.parse(localStorage.getItem(`etq_rolo_${empresa}`) ?? 'null')) } catch { /* padrão */ }
  try { rodape = localStorage.getItem(`etq_rodape_${empresa}`) ?? RODAPE_PADRAO } catch { /* padrão */ }
  return { medidas, rodape }
}

/** Para imprimir depois de uma chamada ao banco: abra a janela no clique (senão o navegador bloqueia) e escreva depois. */
export const abrirJanelaRolo = (): Window | null => window.open('', '_blank', 'width=720,height=800')
export function imprimirNaJanela(w: Window, etiquetas: Etiqueta[], m: MedidasRolo, rodape: string) {
  w.document.open(); w.document.write(documentoRolo(etiquetas, m, rodape)); w.document.close()
  window.setTimeout(() => { if (!w.closed) { w.focus(); w.print() } }, 300)
}
