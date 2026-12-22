// Leitura dos sites de loja (Tray, Shopify, VTEX, JSON-LD). Separado do index.ts para poder ser testado sem servidor.

const UA = 'Mozilla/5.0 (compatible; PainelRecebimento/1.0)'
const PRAZO = 7000
export const MAX = 8

export interface Sku { nome: string; cor: string | null; tamanho: string | null; ean: string | null; preco: number | null; disponivel: boolean | null }
export interface Candidato {
  nome: string; url: string; preco: number | null; preco_de: number | null; referencia: string | null; modelo: string | null
  cores: string[]; tamanhos: string[]; skus: Sku[]; fotos: string[]; disponivel: boolean | null
}

// ---------------------------------------------------------------- utilidades
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ccedil: 'ç', Ccedil: 'Ç', atilde: 'ã', otilde: 'õ',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', acirc: 'â', ecirc: 'ê', ocirc: 'ô', agrave: 'à', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Atilde: 'Ã', Otilde: 'Õ' }
const texto = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m)).replace(/\s+/g, ' ').trim()
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null
  if (typeof v !== 'string' || !v.trim()) return null
  let t = v.replace(/[^\d,.]/g, '')
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  const n = Number(t)
  return Number.isFinite(n) && n > 0 ? n : null
}
const unico = <T>(l: T[]) => [...new Set(l)]

/** Só sites públicos: http(s), sem IP de rede interna nem localhost (o endereço vem de um cadastro editável). */
export function baseSegura(site: string): URL | null {
  try {
    const u = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`)
    if (!/^https?:$/.test(u.protocol)) return null
    const h = u.hostname.toLowerCase()
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return null
    u.pathname = u.pathname.replace(/\/+$/, ''); u.search = ''; u.hash = ''
    return u
  } catch { return null }
}
const mesmoSite = (url: string, base: URL) => { try { const u = new URL(url, base); return u.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '') ? u.href : null } catch { return null } }

async function baixar(url: string, aceitar = 'text/html'): Promise<{ ok: boolean; status: number; corpo: string }> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), PRAZO)
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: aceitar, 'Accept-Language': 'pt-BR,pt;q=0.9' }, redirect: 'follow', signal: ctl.signal })
    const corpo = (await r.text()).slice(0, 3_000_000)
    return { ok: r.ok, status: r.status, corpo }
  } catch { return { ok: false, status: 0, corpo: '' } } finally { clearTimeout(t) }
}

// ---------------------------------------------------------------- Tray
const semMiniatura = (u: string) => u.replace(/\/img_prod\/(\d+)\/\d{2,3}_/, '/img_prod/$1/')
function cardsTray(html: string, base: URL): { nome: string; url: string; preco: number | null; foto: string | null; disponivel: boolean }[] {
  const saida: { nome: string; url: string; preco: number | null; foto: string | null; disponivel: boolean }[] = []
  const partes = html.split(/<div class="product[ "][^>]*data-ga4-id=/).slice(1)
  for (const p of partes) {
    const nome = p.match(/data-ga4-name="([^"]*)"/)?.[1]
    const href = p.match(/<a[^>]+href="([^"]+)"/)?.[1]
    if (!nome || !href) continue
    const url = mesmoSite(href, base); if (!url) continue
    const foto = p.match(/data-src="([^"]+\/img_prod\/[^"]+)"/)?.[1] ?? null
    saida.push({ nome: texto(nome), url, preco: num(p.match(/data-ga4-price="([^"]*)"/)?.[1]), foto: foto ? semMiniatura(foto) : null, disponivel: !/product-unavailable/.test(p.slice(0, 4000)) })
    if (saida.length >= MAX) break
  }
  return saida
}

function produtoTray(html: string, url: string): Partial<Candidato> {
  const dl = html.match(/dataLayer\s*=\s*(\[\{[\s\S]*?\}\]);?\s*<\/script>/)?.[1]
  let d: Record<string, any> = {}
  try { d = dl ? JSON.parse(dl)[0] ?? {} : {} } catch { /* sem dataLayer legível */ }
  const skus: Sku[] = (Array.isArray(d.listSku) ? d.listSku : []).map((s: Record<string, any>) => {
    const nome = String(s.nameSku ?? '')
    return { nome, cor: nome.match(/Cor:\s*([^|]+)/i)?.[1]?.trim() ?? null, tamanho: nome.match(/Tamanho:\s*([^|]+)/i)?.[1]?.trim() ?? null,
      ean: typeof s.EAN === 'string' && s.EAN.trim() ? s.EAN.trim() : null, preco: num(s.sellPrice ?? s.price), disponivel: s.availability ? s.availability === 'YES' : null }
  })
  const og = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1]
  const fotos = unico([og, d.urlImage?.replace(/\\\//g, '/'), ...[...html.matchAll(/https?:\/\/images\.tcdn\.com\.br\/img\/img_prod\/\d+\/(?:\d{2,3}_)?[a-z0-9_]+_\d+_\d+_[0-9a-f]+\.(?:jpe?g|png|webp)/gi)]
    .map((m) => semMiniatura(m[0]))].filter((x): x is string => !!x)).filter((f) => {
      const id = String(d.idProduct ?? ''); return !id || f.includes(`_${id}_`) || f === og
    })
  const por = num(d.priceSell), de = num(d.price)
  return {
    nome: d.nameProduct ? texto(String(d.nameProduct)) : undefined, url,
    preco: por ?? de, preco_de: de && por && de > por ? de : null,
    referencia: d.reference ? String(d.reference) : null, modelo: d.model ? String(d.model) : null,
    skus, cores: unico(skus.map((s) => s.cor).filter((x): x is string => !!x)), tamanhos: unico(skus.map((s) => s.tamanho).filter((x): x is string => !!x)),
    fotos: fotos.slice(0, 8), disponivel: d.availability ? d.availability === 'YES' : null,
  }
}

export async function buscarTray(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/loja/busca.php?palavra_busca=${encodeURIComponent(termo)}`)
  if (!r.ok) throw new Error(`a busca do site respondeu ${r.status || 'sem conexão'}`)
  const cards = cardsTray(r.corpo, base)
  return Promise.all(cards.map(async (c) => {
    const p = await baixar(c.url)
    const det = p.ok ? produtoTray(p.corpo, c.url) : {}
    return {
      nome: det.nome ?? c.nome, url: c.url, preco: det.preco ?? c.preco, preco_de: det.preco_de ?? null, referencia: det.referencia ?? null, modelo: det.modelo ?? null,
      cores: det.cores ?? [], tamanhos: det.tamanhos ?? [], skus: det.skus ?? [], fotos: det.fotos?.length ? det.fotos : (c.foto ? [c.foto] : []),
      disponivel: c.disponivel === false ? false : (det.disponivel ?? c.disponivel),
    }
  }))
}

// ---------------------------------------------------------------- Shopify e VTEX (APIs públicas de busca)
export async function buscarShopify(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/search/suggest.json?q=${encodeURIComponent(termo)}&resources[type]=product&resources[limit]=${MAX}`, 'application/json')
  if (!r.ok) throw new Error(`a busca do site respondeu ${r.status || 'sem conexão'}`)
  const prods: Record<string, any>[] = JSON.parse(r.corpo)?.resources?.results?.products ?? []
  return Promise.all(prods.slice(0, MAX).map(async (p) => {
    const url = mesmoSite(String(p.url ?? ''), base) ?? `${base.origin}${p.url}`
    const det = await baixar(`${url.split('?')[0]}.js`, 'application/json')
    let j: Record<string, any> = {}
    try { j = det.ok ? JSON.parse(det.corpo) : {} } catch { /* sem detalhe */ }
    const skus: Sku[] = (j.variants ?? []).map((v: Record<string, any>) => ({ nome: String(v.title ?? ''), cor: null, tamanho: v.option1 ?? null, ean: v.barcode || null, preco: v.price ? v.price / 100 : null, disponivel: v.available ?? null }))
    return {
      nome: texto(String(p.title ?? '')), url, preco: num(p.price), preco_de: num(p.compare_at_price_max) && num(p.compare_at_price_max)! > (num(p.price) ?? 0) ? num(p.compare_at_price_max) : null,
      referencia: j.variants?.[0]?.sku ?? null, modelo: null, cores: [], tamanhos: unico(skus.map((s) => s.tamanho).filter((x): x is string => !!x)), skus,
      fotos: ((j.images ?? []) as string[]).map((f) => (f.startsWith('//') ? `https:${f}` : f)).slice(0, 8).concat(j.images ? [] : [p.image].filter(Boolean)), disponivel: p.available ?? null,
    }
  }))
}

export async function buscarVtex(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(termo)}&_from=0&_to=${MAX - 1}`, 'application/json')
  if (!r.ok) throw new Error(`a busca do site respondeu ${r.status || 'sem conexão'}`)
  const prods: Record<string, any>[] = JSON.parse(r.corpo) ?? []
  return prods.slice(0, MAX).map((p) => {
    const itens: Record<string, any>[] = p.items ?? []
    const oferta = itens[0]?.sellers?.[0]?.commertialOffer ?? {}
    const skus: Sku[] = itens.map((i) => ({ nome: String(i.name ?? ''), cor: (i.Cor ?? i.COR)?.[0] ?? null, tamanho: (i.Tamanho ?? i.TAMANHO)?.[0] ?? null, ean: i.ean || null,
      preco: num(i.sellers?.[0]?.commertialOffer?.Price), disponivel: (i.sellers?.[0]?.commertialOffer?.AvailableQuantity ?? 0) > 0 }))
    return {
      nome: texto(String(p.productName ?? '')), url: mesmoSite(String(p.link ?? ''), base) ?? String(p.link ?? ''), preco: num(oferta.Price),
      preco_de: num(oferta.ListPrice) && num(oferta.ListPrice)! > (num(oferta.Price) ?? 0) ? num(oferta.ListPrice) : null,
      referencia: p.productReference ?? null, modelo: null, cores: unico(skus.map((s) => s.cor).filter((x): x is string => !!x)),
      tamanhos: unico(skus.map((s) => s.tamanho).filter((x): x is string => !!x)), skus,
      fotos: unico(itens.flatMap((i) => (i.images ?? []).map((im: Record<string, any>) => String(im.imageUrl)))).slice(0, 8), disponivel: skus.some((s) => s.disponivel),
    }
  })
}

// ---------------------------------------------------------------- genérico (JSON-LD da página de busca)
export async function buscarGenerico(base: URL, link: string): Promise<Candidato[]> {
  const r = await baixar(link)
  if (!r.ok) return []
  const saida: Candidato[] = []
  const visitar = (o: any) => {
    if (!o || typeof o !== 'object' || saida.length >= MAX) return
    if (Array.isArray(o)) { o.forEach(visitar); return }
    const tipo = ([] as string[]).concat(o['@type'] ?? [])
    if (tipo.includes('Product') && o.name) {
      const of = ([] as any[]).concat(o.offers ?? [])[0] ?? {}
      const url = mesmoSite(String(o.url ?? of.url ?? ''), base)
      if (url) saida.push({ nome: texto(String(o.name)), url, preco: num(of.price ?? of.lowPrice), preco_de: null, referencia: o.sku ?? o.mpn ?? null, modelo: null,
        cores: [], tamanhos: [], skus: o.gtin13 ? [{ nome: '', cor: null, tamanho: null, ean: String(o.gtin13), preco: num(of.price), disponivel: null }] : [],
        fotos: ([] as string[]).concat(o.image ?? []).map(String).slice(0, 8), disponivel: of.availability ? /InStock/i.test(String(of.availability)) : null })
      return
    }
    for (const v of Object.values(o)) visitar(v)
  }
  for (const m of r.corpo.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { visitar(JSON.parse(m[1])) } catch { /* bloco inválido */ } }
  return saida
}

export function linkBusca(base: URL, plataforma: string | null, termo: string): string {
  const q = encodeURIComponent(termo)
  switch (plataforma) {
    case 'tray': return `${base.origin}/loja/busca.php?palavra_busca=${q}`
    case 'shopify': case 'nuvemshop': return `${base.origin}/search?q=${q}`
    case 'vtex': return `${base.origin}/${q}?_q=${q}&map=ft`
    default: return `${base.origin}${base.pathname}`
  }
}

