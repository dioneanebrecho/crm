// POST { empresa, parceiro, termo, codigo? }  (JWT do usuário; o papel é checado em api.fornecedor_recebimento_obter)
// Busca o modelo no site do fabricante configurado no fornecedor (compra.cfg_fornecedor: site_url, plataforma) e devolve
// até 8 candidatos com nome, link, preço "por", preço "de", referência, cores/tamanhos (com EAN quando a loja publica) e fotos.
// Tray: página de busca da loja + dataLayer da página do produto. Shopify e VTEX: APIs públicas de busca. Outras: JSON-LD
// da página de busca, ou só o link de busca. Só leitura, sem gravar nada; cache em memória de 10 minutos por termo.
import { clienteUsuario, cors as corsPainel, ehUuid } from '../_shared/comum.ts'
import { baseSegura, buscarGenerico, buscarShopify, buscarTray, buscarVtex, linkBusca, MAX, type Candidato } from './site.ts'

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
  let c: { empresa?: unknown; parceiro?: unknown; termo?: unknown }
  try { c = await req.json() } catch { return json(req, 400, { erro: 'Corpo inválido.' }) }
  if (!ehUuid(c.empresa) || !ehUuid(c.parceiro)) return json(req, 400, { erro: 'Empresa ou fornecedor inválido.' })
  const termo = typeof c.termo === 'string' ? c.termo.trim().slice(0, 80) : ''
  if (termo.length < 2) return json(req, 422, { erro: 'Informe o nome do modelo ou a referência para buscar.' })

  // a função do banco confere o papel do usuário na empresa (admin, gestor, rentabilidade ou expedição)
  const { data: cfg, error } = await clienteUsuario(req).rpc('fornecedor_recebimento_obter', { p_empresa: c.empresa, p_parceiro: c.parceiro })
  if (error) return json(req, error.code === '42501' ? 403 : 500, { erro: error.code === '42501' ? 'Sem permissão para o recebimento.' : 'Não foi possível ler a configuração do fornecedor.' })
  const site = typeof cfg?.site_url === 'string' ? cfg.site_url : ''
  if (!site) return json(req, 422, { erro: 'O fornecedor não tem site configurado. Informe o site em Configurar fornecedor.' })
  const base = baseSegura(site)
  if (!base) return json(req, 422, { erro: 'O site configurado no fornecedor não é um endereço público válido.' })
  const plataforma: string | null = cfg.plataforma ?? null
  const link = linkBusca(base, plataforma, termo)

  const chave = `${base.origin}|${plataforma}|${termo.toLowerCase()}`
  const guardado = cache.get(chave)
  if (guardado && Date.now() - guardado.em < CACHE_MS) return json(req, 200, { ...(guardado.corpo as object), do_cache: true })

  let candidatos: Candidato[] = []; let aviso: string | null = null
  try {
    if (plataforma === 'tray') candidatos = await buscarTray(base, termo)
    else if (plataforma === 'shopify') candidatos = await buscarShopify(base, termo)
    else if (plataforma === 'vtex') candidatos = await buscarVtex(base, termo)
    else if (plataforma === 'nuvemshop') candidatos = await buscarGenerico(base, link)
    else aviso = 'Para esta plataforma o painel só abre o site: confira o preço lá e digite.'
  } catch (e) { aviso = `Não foi possível ler o site agora (${(e as Error).message}). Abra o link e digite o preço.` }
  const corpo = { termo, plataforma, link_busca: link, candidatos: candidatos.slice(0, MAX), aviso }
  if (!aviso) cache.set(chave, { em: Date.now(), corpo })
  if (cache.size > 300) cache.delete(cache.keys().next().value!)
  return json(req, 200, { ...corpo, do_cache: false })
})
