// Etiqueta da peça em PDF, para o agente imprimir pelo driver do Windows em tamanho real. Cada página é uma linha do rolo.
// Mesmo desenho da impressão pelo navegador (painel/src/etiquetaRolo.ts): QR à esquerda; descrição, grade, preço e código à direita;
// aviso no rodapé. Mudou lá, mude aqui.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'npm:pdf-lib@1.17.1'
import qrcode from 'npm:qrcode-generator@2.0.4'

export interface Medidas { largura: number; altura: number; colunas: number; vao: number; margem: number; ajusteX: number; ajusteY: number }
export interface EtiquetaRolo { codigo: string; titulo: string; tamanho: string | null; preco: number | null }
export interface ConteudoRolo { tipo: 'rolo'; medidas?: unknown; rodape?: string | null; etiquetas: EtiquetaRolo[] }

export const LINK_CONSULTA = 'https://crm.evoconecta.io/#p='
export const MEDIDAS_PADRAO: Medidas = { largura: 50, altura: 30, colunas: 2, vao: 5, margem: 2.5, ajusteX: 0, ajusteY: 0 }
const LIMITES: Record<keyof Medidas, [number, number]> = {
  largura: [20, 110], altura: [15, 100], colunas: [1, 4], vao: [0, 20], margem: [0, 20], ajusteX: [-30, 30], ajusteY: [-15, 15],
}
const RODAPE_PADRAO = 'NÃO TROCAMOS MERCADORIA'
const PT = 72 / 25.4          // pontos tipográficos por mm
const SILENCIO = 4            // margem branca do QR, em módulos
const ALTURA_RODAPE = 2.8     // mm
const FOLGA = 1               // mm
const ENTRELINHA = 1.12
const PRETO = rgb(0, 0, 0)

export function normalizarMedidas(x: unknown): Medidas {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
  const m = { ...MEDIDAS_PADRAO }
  for (const k of Object.keys(LIMITES) as (keyof Medidas)[]) {
    const n = Number(o[k])
    if (o[k] == null || o[k] === '' || !Number.isFinite(n)) continue
    const v = Math.min(LIMITES[k][1], Math.max(LIMITES[k][0], n))
    m[k] = k === 'colunas' ? Math.round(v) : v
  }
  return m
}
export const larguraDoRolo = (m: Medidas) => m.margem * 2 + m.largura * m.colunas + m.vao * (m.colunas - 1)
/** Medida do papel, para o agente escolher o papel certo no driver. */
export const papelDoRolo = (c: ConteudoRolo) => { const m = normalizarMedidas(c.medidas); return { largura_mm: larguraDoRolo(m), altura_mm: m.altura } }
const reais = (n: number) => 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d),)/g, '.')

/** A fonte do PDF só tem os caracteres ocidentais: o que ela não conhece (emoji, por exemplo) sai do texto. */
function imprimivel(f: PDFFont, t: string): string {
  return [...t.normalize('NFC').replace(/\s+/g, ' ')].filter((c) => { try { f.encodeText(c); return true } catch { return false } }).join('').trim()
}
function quebrar(f: PDFFont, texto: string, pt: number, larg: number): { linhas: string[]; cabe: boolean } {
  const linhas: string[] = []
  let atual = '', cabe = true
  for (const p of texto.split(' ')) {
    const junto = atual ? `${atual} ${p}` : p
    if (atual && f.widthOfTextAtSize(junto, pt) > larg) { linhas.push(atual); atual = p } else atual = junto
    if (f.widthOfTextAtSize(p, pt) > larg) cabe = false
  }
  if (atual) linhas.push(atual)
  return { linhas, cabe }
}
/** Maior letra em que o texto cabe quebrando por palavra; no limite, corta as linhas que sobram. */
function ajustar(f: PDFFont, texto: string, larg: number, alt: number, max = 11, min = 5): { pt: number; linhas: string[] } {
  for (let pt = max; ; pt -= 0.5) {
    const { linhas, cabe } = quebrar(f, texto, pt, larg)
    const cabem = Math.max(1, Math.floor(alt / (pt * ENTRELINHA)))
    if (cabe && linhas.length <= cabem) return { pt, linhas }
    if (pt <= min) return { pt, linhas: linhas.slice(0, cabem).map((l) => { while (l.length > 1 && f.widthOfTextAtSize(l, pt) > larg) l = l.slice(0, -1); return l }) }
  }
}
function linhaUnica(f: PDFFont, t: string, larg: number, alt: number, max: number): number {
  let pt = max
  while (pt > 4 && (f.widthOfTextAtSize(t, pt) > larg || pt * ENTRELINHA > alt)) pt -= 0.5
  return pt
}

/** (x0, topo) em pontos, com o eixo y do PDF para cima. */
function desenhar(pg: PDFPage, e: EtiquetaRolo, m: Medidas, x0: number, topo: number, dpi: number, rodape: string, negrito: PDFFont, normal: PDFFont) {
  const ponto = 72 / dpi
  const q = qrcode(0, 'M'); q.addData(LINK_CONSULTA + encodeURIComponent(e.codigo), 'Byte'); q.make()
  const n = q.getModuleCount(), total = n + SILENCIO * 2
  const espaco = Math.min(m.altura - 2 - ALTURA_RODAPE, m.largura * 0.5) * PT
  // módulo com número inteiro de pontos da cabeça térmica (até 1 mm), e o QR começando em cima de um ponto: as bordas saem nítidas
  const mod = Math.max(1, Math.min(Math.floor(PT / ponto), Math.floor(espaco / total / ponto))) * ponto
  const lado = total * mod
  const aviso = imprimivel(negrito, rodape)
  const alt = (m.altura - FOLGA * 2 - (aviso ? ALTURA_RODAPE : 0)) * PT
  const cima = topo - FOLGA * PT
  const alinhar = (v: number) => Math.round(v / ponto) * ponto
  const qx = alinhar(x0), qy = pg.getHeight() - alinhar(pg.getHeight() - (cima - (alt - lado) / 2))
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!q.isDark(y, x)) continue
    let w = 1
    while (x + w < n && q.isDark(y, x + w)) w++
    d += `M${x + SILENCIO} ${y + SILENCIO}h${w}v1h-${w}z`
    x += w
  }
  pg.drawSvgPath(d, { x: qx, y: qy, scale: mod, color: PRETO, borderWidth: 0 })

  const tx = x0 + lado + FOLGA * PT, larg = (m.largura - FOLGA * 2) * PT - lado
  const grade = imprimivel(negrito, `TAM ${e.tamanho === 'UNICO' ? 'Único' : e.tamanho ?? ''}`)
  const preco = e.preco == null ? '' : reais(Number(e.preco))
  const blocos = [
    { t: grade, f: negrito, pt: linhaUnica(negrito, grade, larg, alt * 0.2, 13) },
    ...(preco ? [{ t: preco, f: negrito, pt: linhaUnica(negrito, preco, larg, alt * 0.24, 16) }] : []),
    { t: e.codigo, f: normal, pt: linhaUnica(normal, e.codigo, larg, alt * 0.13, 8) },
  ]
  let y = cima - alt
  for (const b of [...blocos].reverse()) {
    pg.drawText(b.t, { x: tx, y: y + b.pt * 0.25, size: b.pt, font: b.f, color: PRETO })
    y += b.pt * ENTRELINHA
  }
  const nome = ajustar(negrito, imprimivel(negrito, e.titulo), larg, cima - y - 2)
  nome.linhas.forEach((l, i) => pg.drawText(l, { x: tx, y: cima - nome.pt * (0.85 + i * ENTRELINHA), size: nome.pt, font: negrito, color: PRETO }))
  if (aviso) {
    const larAviso = (m.largura - FOLGA * 4) * PT, pt = linhaUnica(negrito, aviso, larAviso, ALTURA_RODAPE * PT, 7)
    pg.drawText(aviso, { x: x0 + (m.largura * PT - negrito.widthOfTextAtSize(aviso, pt)) / 2, y: cima - alt - ALTURA_RODAPE * PT + pt * 0.3, size: pt, font: negrito, color: PRETO })
  }
}

/** PDF em base64. As cópias entram uma ao lado da outra, para aproveitar as colunas do rolo. */
export async function pdfDoRolo(c: ConteudoRolo, copias = 1, dpi = 203): Promise<string> {
  const m = normalizarMedidas(c.medidas)
  const lista = (c.etiquetas ?? []).flatMap((e) => Array.from({ length: Math.max(1, Math.min(copias, 20)) }, () => e))
  if (lista.length === 0) throw new Error('Trabalho sem etiquetas.')
  const doc = await PDFDocument.create()
  doc.setTitle('Etiquetas')
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold), normal = await doc.embedFont(StandardFonts.Helvetica)
  const rodape = c.rodape ?? RODAPE_PADRAO
  for (let i = 0; i < lista.length; i += m.colunas) {
    const pg = doc.addPage([larguraDoRolo(m) * PT, m.altura * PT])
    lista.slice(i, i + m.colunas).forEach((e, k) =>
      desenhar(pg, e, m, (m.margem + k * (m.largura + m.vao) + m.ajusteX) * PT, pg.getHeight() - m.ajusteY * PT, dpi, rodape, negrito, normal))
  }
  return await doc.saveAsBase64()
}
