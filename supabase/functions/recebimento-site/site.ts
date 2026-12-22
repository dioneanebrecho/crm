// Leitura dos sites de loja (Tray, Shopify, VTEX, JSON-LD). Separado do index.ts para poder ser testado sem servidor.

const UA = 'Mozilla/5.0 (compatible; PainelRecebimento/1.0)'
const PRAZO = 7000
export const MAX = 8

export interface Sku { nome: string; cor: string | null; tamanho: string | null; ean: string | null; preco: number | null; disponivel: boolean | null }
export interface Candidato {
  nome: string; url: string; preco: number | null; preco_de: number | null; referencia: string | null; modelo: string | null
  cores: string[]; tamanhos: string[]; skus: Sku[]; fotos: string[]; disponivel: boolean | null
  /** Texto da descrição do produto (sem HTML, com quebras de linha) */
  descricao?: string | null
  /** Itens de características (listas "- ...", "Composição: ...", ficha técnica) */
  caracteristicas?: string[]
  composicao?: string | null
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

/** HTML → texto mantendo as quebras de parágrafo, item de lista e <br>. */
export function textoLinhas(html: string): string {
  const t = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<li[^>]*>/gi, '\n- ')
  return t.split('\n').map((l) => texto(l)).filter((l, i, a) => l || (i > 0 && a[i - 1])).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n\n(?=[-•*·] )/g, '\n').trim()
}

/** Descrição do produto: aba de descrição (Tray: #descricao), itemprop=description ou JSON-LD/og:description; e as características dela. */
export function descricaoDe(html: string, ld?: Record<string, any>): Pick<Candidato, 'descricao' | 'caracteristicas' | 'composicao'> {
  let bruto: string | null = null
  const bloco = html.match(/<div[^>]+id=["']descricao["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]
    ?? html.match(/<[^>]+itemprop=["']description["'][^>]*>([\s\S]*?)<\/(?:div|section|p)>/i)?.[1]
    ?? html.match(/<div[^>]+class=["'][^"']*(?:product-description|descricao-produto|description__content|woocommerce-product-details__short-description)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]
  if (bloco) bruto = textoLinhas(bloco)
  if (!bruto && ld?.description) bruto = textoLinhas(String(ld.description))
  if (!bruto) {
    const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og:)?description["'][^>]*content=["']([^"']{20,})["']/i)
    if (m) bruto = texto(m[1])
  }
  if (!bruto) return { descricao: null, caracteristicas: [], composicao: null }
  const descricao = bruto.slice(0, 4000)
  const linhas = descricao.split('\n').map((l) => l.trim()).filter(Boolean)
  const caracteristicas = unico(linhas.filter((l) => /^[-•*·]\s*/.test(l) || /^(composi[cç][aã]o|tecido|material|forro|modelagem|comprimento|lavagem|cuidados|origem)\s*:/i.test(l))
    .map((l) => l.replace(/^[-•*·]\s*/, '').trim()).filter((l) => l.length >= 2 && l.length <= 200)).slice(0, 20)
  const composicao = descricao.match(/composi[cç][aã]o\s*:?\s*([^\n]{3,160})/i)?.[1]?.trim() ?? null
  return { descricao, caracteristicas, composicao }
}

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

/** Erro de leitura que deve chegar à pessoa como está (site bloqueou, sem resposta). */
export class SiteIlegivel extends Error {}
const BLOQUEIO = /cf-chl|challenge-platform|Attention Required|captcha|Access denied|Just a moment/i
function conferir(r: { ok: boolean; status: number; corpo: string }) {
  if (r.status === 403 || r.status === 429 || r.status === 503 || (!r.ok && BLOQUEIO.test(r.corpo.slice(0, 5000))))
    throw new SiteIlegivel('O site do fornecedor não permite leitura automática. Use “Abrir no site” e digite os dados.')
  if (r.status === 0) throw new SiteIlegivel('O site do fornecedor não respondeu a tempo. Tente de novo ou use “Abrir no site”.')
}

// ---------------------------------------------------------------- detecção da plataforma (cadastro sem plataforma)
const deteccoes = new Map<string, { em: number; plataforma: string }>()
export async function detectarPlataforma(base: URL): Promise<string> {
  const g = deteccoes.get(base.origin)
  if (g && Date.now() - g.em < 6 * 3600_000) return g.plataforma
  const r = await baixar(`${base.origin}/`)
  conferir(r)
  const h = r.corpo
  const plataforma = /tcdn\.com\.br|tray\.com\.br|traycorp|\/loja\/busca\.php/i.test(h) ? 'tray'
    : /vteximg|vtexassets|vtex\.render|vtexcommercestable/i.test(h) ? 'vtex'
    : /cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(h) ? 'shopify'
    : /nuvemshop|tiendanube|mitiendanube|d26lpennugtm8s\.cloudfront/i.test(h) ? 'nuvemshop'
    : /woocommerce|wc-block|wp-content\/plugins\/woocommerce/i.test(h) ? 'woocommerce'
    : 'outra'
  deteccoes.set(base.origin, { em: Date.now(), plataforma })
  return plataforma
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
    fotos: fotos.slice(0, 12), disponivel: d.availability ? d.availability === 'YES' : null,
    ...descricaoDe(html, ldProdutos(html)[0]),
  }
}

export async function buscarTray(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/loja/busca.php?palavra_busca=${encodeURIComponent(termo)}`)
  conferir(r)
  if (!r.ok) throw new Error(`a busca do site respondeu ${r.status || 'sem conexão'}`)
  const cards = cardsTray(r.corpo, base)
  return Promise.all(cards.map(async (c) => {
    const p = await baixar(c.url)
    const det = p.ok ? produtoTray(p.corpo, c.url) : {}
    return {
      nome: det.nome ?? c.nome, url: c.url, preco: det.preco ?? c.preco, preco_de: det.preco_de ?? null, referencia: det.referencia ?? null, modelo: det.modelo ?? null,
      cores: det.cores ?? [], tamanhos: det.tamanhos ?? [], skus: det.skus ?? [], fotos: det.fotos?.length ? det.fotos : (c.foto ? [c.foto] : []),
      disponivel: c.disponivel === false ? false : (det.disponivel ?? c.disponivel),
      descricao: det.descricao ?? null, caracteristicas: det.caracteristicas ?? [], composicao: det.composicao ?? null,
    }
  }))
}

// ---------------------------------------------------------------- Shopify e VTEX (APIs públicas de busca)
export async function buscarShopify(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/search/suggest.json?q=${encodeURIComponent(termo)}&resources[type]=product&resources[limit]=${MAX}`, 'application/json')
  conferir(r)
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
      ...descricaoDe('', { description: j.description ?? p.body ?? '' }),
    }
  }))
}

export async function buscarVtex(base: URL, termo: string): Promise<Candidato[]> {
  const r = await baixar(`${base.origin}/api/catalog_system/pub/products/search?ft=${encodeURIComponent(termo)}&_from=0&_to=${MAX - 1}`, 'application/json')
  conferir(r)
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
      ...descricaoDe('', { description: p.description ?? '' }),
    }
  })
}

// ---------------------------------------------------------------- genérico: JSON-LD, og:* e variações publicadas na página
const meta = (html: string, prop: string) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i'))
    ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i'))
  return m ? texto(m[1]) : null
}
const desescapar = (s: string) => s.replace(/&quot;/g, '"').replace(/&#0?34;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&')
const absoluta = (u: string, base: URL) => { try { return new URL(u.startsWith('//') ? `https:${u}` : u, base).href } catch { return null } }
const TAM = /^(PP|P|M|G|GG|XG|XGG|EG|EGG|U|UN|UNICO|ÚNICO|TAMANHO ÚNICO|\d{2})$/i

function ldProdutos(html: string): Record<string, any>[] {
  const achados: Record<string, any>[] = []
  const visitar = (o: any) => {
    if (!o || typeof o !== 'object') return
    if (Array.isArray(o)) { o.forEach(visitar); return }
    const tipo = ([] as string[]).concat(o['@type'] ?? [])
    if (tipo.includes('Product') || tipo.includes('ProductGroup')) { achados.push(o); return }
    for (const v of Object.values(o)) visitar(v)
  }
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { visitar(JSON.parse(m[1].trim())) } catch { /* bloco inválido */ } }
  return achados
}

/** Lê uma página de produto de qualquer plataforma: JSON-LD (Product/ProductGroup), og:*, Nuvemshop (data-variants) e WooCommerce (data-product_variations). */
export function produtoGenerico(html: string, url: string, base: URL): Candidato | null {
  const ld = ldProdutos(html)[0] ?? {}
  const ofertas = ([] as any[]).concat(ld.offers?.offers ?? ld.offers ?? [])
  const variantesLd = ([] as any[]).concat(ld.hasVariant ?? [])
  const skus: Sku[] = []
  for (const v of variantesLd) {
    const of = ([] as any[]).concat(v.offers ?? [])[0] ?? {}
    skus.push({ nome: texto(String(v.name ?? '')), cor: v.color ?? null, tamanho: v.size ?? null, ean: String(v.gtin13 ?? v.gtin ?? v.gtin14 ?? '') || null,
      preco: num(of.price), disponivel: of.availability ? /InStock/i.test(String(of.availability)) : null })
  }
  // Nuvemshop: <form ... data-variants="[{...}]">
  const dv = html.match(/data-variants=(["'])(\[[\s\S]*?\])\1/)?.[2]
  if (dv && !skus.length) {
    try {
      for (const v of JSON.parse(desescapar(dv)) as Record<string, any>[]) {
        const ops = [v.option0, v.option1, v.option2].filter(Boolean).map(String)
        const tam = ops.find((o) => TAM.test(o.trim())) ?? null
        skus.push({ nome: ops.join(' / '), cor: ops.find((o) => o !== tam) ?? null, tamanho: tam, ean: v.barcode ? String(v.barcode) : null,
          preco: num(v.price_number ?? v.price_short), disponivel: v.available ?? (v.stock == null ? null : v.stock > 0) })
      }
    } catch { /* sem variações legíveis */ }
  }
  // WooCommerce: <form ... data-product_variations="[...]">
  const wv = html.match(/data-product_variations=(["'])(\[[\s\S]*?\])\1/)?.[2]
  if (wv && !skus.length) {
    try {
      for (const v of JSON.parse(desescapar(wv)) as Record<string, any>[]) {
        const at = Object.entries(v.attributes ?? {}).map(([k, x]) => [k.toLowerCase(), String(x)] as const)
        const tam = at.find(([k]) => /tamanho|size/.test(k))?.[1] ?? null
        const cor = at.find(([k]) => /cor|color/.test(k))?.[1] ?? null
        skus.push({ nome: at.map(([, x]) => x).join(' / '), cor, tamanho: tam ? tam.toUpperCase() : null, ean: v.gtin || v.ean || null,
          preco: num(v.display_price), disponivel: v.is_in_stock ?? null })
      }
    } catch { /* sem variações legíveis */ }
  }
  const nome = ld.name ? texto(String(ld.name)) : meta(html, 'og:title') ?? texto(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '')
  if (!nome) return null
  const precos = ofertas.map((o) => num(o.price ?? o.lowPrice)).filter((x): x is number => x != null)
  const por = precos.length ? Math.min(...precos) : num(meta(html, 'product:price:amount') ?? meta(html, 'og:price:amount'))
  const de = num(meta(html, 'product:original_price:amount')) ?? num(html.match(/<del[^>]*>[\s\S]*?([\d.]+,\d{2})[\s\S]*?<\/del>/i)?.[1])
  const fotos = unico([...([] as any[]).concat(ld.image ?? []).map((i) => (typeof i === 'string' ? i : i?.url)), meta(html, 'og:image'),
    ...[...html.matchAll(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/gi)].map((m) => m[1])]
    .filter((x): x is string => !!x).map((u) => absoluta(u, base)).filter((x): x is string => !!x))
  if (ld.gtin13 && !skus.length) skus.push({ nome: '', cor: null, tamanho: null, ean: String(ld.gtin13), preco: por, disponivel: null })
  const disp = ofertas.length ? ofertas.some((o) => /InStock/i.test(String(o.availability ?? ''))) : null
  return {
    nome, url, preco: por ?? null, preco_de: de && por && de > por ? de : null, referencia: ld.sku ?? ld.mpn ?? ld.productID ?? null, modelo: null,
    cores: unico(skus.map((x) => x.cor).filter((x): x is string => !!x)), tamanhos: unico(skus.map((x) => x.tamanho).filter((x): x is string => !!x)),
    skus: skus.filter((x) => x.tamanho || x.cor || x.ean), fotos: fotos.slice(0, 12), disponivel: disp,
    ...descricaoDe(html, ld),
  }
}

/** Links de produto numa página de busca (sem JSON-LD): padrões comuns de URL de produto. */
function linksProduto(html: string, base: URL): string[] {
  const urls: string[] = []
  for (const m of html.matchAll(/<a[^>]+href=["']([^"'#]+)["']/gi)) {
    const u = mesmoSite(m[1], base); if (!u) continue
    const p = new URL(u).pathname
    if (/\/(produtos?|product|products|p)\/[^/]+|\/[^/]+\/p\/?$|-p\d+|\.html$/i.test(p) && !/\/(categoria|category|collections?|busca|search|carrinho|cart|conta|account)\b/i.test(p)) urls.push(u.split('?')[0])
  }
  return unico(urls).slice(0, MAX)
}

/** Busca genérica: tenta a página de busca da plataforma (ou as mais comuns) e lê cada produto encontrado. */
export async function buscarGenerico(base: URL, termo: string, plataforma: string | null): Promise<Candidato[]> {
  const q = encodeURIComponent(termo)
  const tentativas = plataforma === 'nuvemshop' ? [`/search/?q=${q}`] : plataforma === 'woocommerce' ? [`/?s=${q}&post_type=product`]
    : [`/search?q=${q}`, `/busca?q=${q}`, `/?s=${q}&post_type=product`, `/catalogsearch/result/?q=${q}`]
  for (const t of tentativas) {
    const r = await baixar(`${base.origin}${t}`)
    conferir(r)
    if (!r.ok) continue
    // WooCommerce com um único resultado redireciona direto para o produto
    const direto = produtoGenerico(r.corpo, `${base.origin}${t}`, base)
    const links = linksProduto(r.corpo, base)
    if (!links.length && direto && ldProdutos(r.corpo).length) return [direto]
    if (!links.length) continue
    const lidos = await Promise.all(links.map(async (u) => { const p = await baixar(u); return p.ok ? produtoGenerico(p.corpo, u, base) : null }))
    const ok = lidos.filter((x): x is Candidato => !!x)
    const t2 = termo.toLowerCase()
    // páginas de busca trazem vitrines e "mais vendidos": fica com o que tem o termo no nome, se houver
    const comTermo = ok.filter((c) => c.nome.toLowerCase().includes(t2) || (c.referencia ?? '').toLowerCase() === t2)
    return (comTermo.length ? comTermo : ok).slice(0, MAX)
  }
  return []
}

export function linkBusca(base: URL, plataforma: string | null, termo: string): string {
  const q = encodeURIComponent(termo)
  switch (plataforma) {
    case 'tray': return `${base.origin}/loja/busca.php?palavra_busca=${q}`
    case 'shopify': return `${base.origin}/search?q=${q}`
    case 'nuvemshop': return `${base.origin}/search/?q=${q}`
    case 'woocommerce': return `${base.origin}/?s=${q}&post_type=product`
    case 'vtex': return `${base.origin}/${q}?_q=${q}&map=ft`
    default: return `${base.origin}${base.pathname}`
  }
}


// ---------------------------------------------------------------- fotos do site para o armazenamento do CRM
const TIPOS_IMG: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
/** Baixa uma foto pública (só https, host público, imagem até 8 MB). */
export async function baixarFoto(url: string): Promise<{ bytes: Uint8Array; tipo: string; ext: string } | null> {
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'https:' || !baseSegura(u.origin)) return null
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), PRAZO)
  try {
    const r = await fetch(u.href, { headers: { 'User-Agent': UA, Accept: 'image/*' }, redirect: 'follow', signal: ctl.signal })
    const tipo = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!r.ok || !TIPOS_IMG[tipo]) return null
    const bytes = new Uint8Array(await r.arrayBuffer())
    if (bytes.length > 8 * 1024 * 1024 || bytes.length < 200) return null
    return { bytes, tipo, ext: TIPOS_IMG[tipo] }
  } catch { return null } finally { clearTimeout(t) }
}
