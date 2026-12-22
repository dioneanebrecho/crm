// POST { empresa, parceiro, termo }  (JWT do usuário; o papel é checado em api.fornecedor_recebimento_obter)
// Busca o modelo (ou o código de barras) no site do fabricante configurado no fornecedor (compra.cfg_fornecedor: site_url,
// plataforma) e devolve até 8 candidatos com nome, link, preço "por", preço "de", referência, cores/tamanhos (com EAN quando
// a loja publica) e fotos. Sem plataforma no cadastro, descobre pela página inicial (Tray, VTEX, Shopify, Nuvemshop,
// WooCommerce). Tray: busca da loja + dataLayer do produto. Shopify e VTEX: APIs públicas. Nuvemshop, WooCommerce e outras:
// página de busca + JSON-LD/og/variações da página do produto. Cache em memória de 10 minutos por termo.
//
// A resposta traz também descrição, características e composição do produto (quando a loja publica).
//
// POST { acao: 'fotos', empresa, parceiro, recebimento | peca, urls[] }: baixa as fotos de PRODUTO escolhidas e grava no bucket
// público do catálogo pecas-fotos (o mesmo de cad_peca.fotos), com o JWT do usuário (as políticas do bucket conferem o papel):
// recebimento → empresa/rec/<recebimento>/uuid.ext (vão para a peça ao etiquetar); peça → empresa/<peça>/uuid.ext.
// As fotos da etiqueta continuam no bucket privado recebimento-fotos (enviadas pelo painel).
import { clienteUsuario, cors as corsPainel, ehUuid } from '../_shared/comum.ts'
import { baixarFoto, baseSegura, buscarGenerico, buscarShopify, buscarTray, buscarVtex, detectarPlataforma, linkBusca, MAX, SiteIlegivel, type Candidato } from './site.ts'

const CACHE_MS = 10 * 60 * 1000
const cache = new Map<string, { em: number; corpo: unknown }>()

// Além das origens do painel, aceita o servidor de desenvolvimento na rede local (o celular abre o painel por http://192.168.x.x).
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/
function cors(req: Request): Record<string, string> {
  const h = corsPainel(req)
  const o = req.headers.get('Origin')
  if (!h['Access-Control-Allow-Origin'] && o && LOCAL.test(o)) h['Access-Control-Allow-Origin'] = o
  return h
}
const json = (req: Request, status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...cors(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
  if (req.method !== 'POST') return json(req, 405, { erro: 'Método não permitido.' })
  let c: { acao?: unknown; empresa?: unknown; parceiro?: unknown; termo?: unknown; recebimento?: unknown; peca?: unknown; urls?: unknown }
  try { c = await req.json() } catch { return json(req, 400, { erro: 'Corpo inválido.' }) }
  if (!ehUuid(c.empresa) || !ehUuid(c.parceiro)) return json(req, 400, { erro: 'Empresa ou fornecedor inválido.' })
  if (c.acao === 'fotos') return fotos(req, c)
  const termo = typeof c.termo === 'string' ? c.termo.trim().slice(0, 80) : ''
  if (termo.length < 2) return json(req, 422, { erro: 'Informe o nome do modelo ou a referência para buscar.' })

  // a função do banco confere o papel do usuário na empresa (admin, gestor, rentabilidade ou expedição)
  const { data: cfg, error } = await clienteUsuario(req).rpc('fornecedor_recebimento_obter', { p_empresa: c.empresa, p_parceiro: c.parceiro })
  if (error) return json(req, error.code === '42501' ? 403 : 500, { erro: error.code === '42501' ? 'Sem permissão para o recebimento.' : 'Não foi possível ler a configuração do fornecedor.' })
  const site = typeof cfg?.site_url === 'string' ? cfg.site_url : ''
  if (!site) return json(req, 422, { erro: 'O fornecedor não tem site configurado. Informe o site em Configurar fornecedor.' })
  const base = baseSegura(site)
  if (!base) return json(req, 422, { erro: 'O site configurado no fornecedor não é um endereço público válido.' })
  const configurada: string | null = cfg.plataforma && cfg.plataforma !== 'outra' ? cfg.plataforma : null
  const chave = `${base.origin}|${configurada}|${termo.toLowerCase()}`
  const guardado = cache.get(chave)
  if (guardado && Date.now() - guardado.em < CACHE_MS) return json(req, 200, { ...(guardado.corpo as object), do_cache: true })

  let candidatos: Candidato[] = []; let aviso: string | null = null; let plataforma = configurada
  try {
    plataforma = configurada ?? await detectarPlataforma(base)
    if (plataforma === 'tray') candidatos = await buscarTray(base, termo)
    else if (plataforma === 'shopify') candidatos = await buscarShopify(base, termo)
    else if (plataforma === 'vtex') candidatos = await buscarVtex(base, termo)
    else candidatos = await buscarGenerico(base, termo, plataforma)
  } catch (e) {
    aviso = e instanceof SiteIlegivel ? e.message : `Não foi possível ler o site agora (${(e as Error).message}). Use “Abrir no site” e digite os dados.`
  }
  const link = linkBusca(base, plataforma, termo)
  const corpo = { termo, plataforma, link_busca: link, candidatos: candidatos.slice(0, MAX), aviso }
  if (!aviso) cache.set(chave, { em: Date.now(), corpo })
  if (cache.size > 300) cache.delete(cache.keys().next().value!)
  return json(req, 200, { ...corpo, do_cache: false })
})

// Fotos escolhidas no site → armazenamento do CRM (não só o link): a peça não depende do site continuar no ar.
async function fotos(req: Request, c: { empresa?: unknown; parceiro?: unknown; recebimento?: unknown; peca?: unknown; urls?: unknown }): Promise<Response> {
  const pasta = ehUuid(c.peca) ? `${c.empresa}/${c.peca}` : ehUuid(c.recebimento) ? `${c.empresa}/rec/${c.recebimento}` : null
  if (!pasta) return json(req, 400, { erro: 'Recebimento ou peça inválida.' })
  const urls = Array.isArray(c.urls) ? c.urls.filter((u): u is string => typeof u === 'string').slice(0, 8) : []
  if (!urls.length) return json(req, 422, { erro: 'Nenhuma foto escolhida.' })
  const cli = clienteUsuario(req)
  const { error } = await cli.rpc('fornecedor_recebimento_obter', { p_empresa: c.empresa, p_parceiro: c.parceiro })
  if (error) return json(req, error.code === '42501' ? 403 : 500, { erro: error.code === '42501' ? 'Sem permissão para o recebimento.' : 'Não foi possível conferir o acesso.' })
  const balde = cli.storage.from('pecas-fotos')
  const saida: { url: string; path: string | null; publico: string | null }[] = await Promise.all(urls.map(async (url) => {
    const f = await baixarFoto(url)
    if (!f) return { url, path: null, publico: null }
    const path = `${pasta}/${crypto.randomUUID()}.${f.ext}`
    const { error: e } = await balde.upload(path, f.bytes, { contentType: f.tipo, upsert: false })
    return e ? { url, path: null, publico: null } : { url, path, publico: balde.getPublicUrl(path).data.publicUrl }
  }))
  return json(req, 200, { fotos: saida })
}
