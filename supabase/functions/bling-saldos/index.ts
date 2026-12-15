// supabase/functions/bling-saldos/index.ts  (0100e) — lê o saldo físico do Bling das variações que viraram Peças no CRM.
// Chamada pelo painel com o JWT do usuário (admin/gestor/suporte). Lê em lotes de 50 ids (limite do Bling: 3 req/s),
// grava em bling.cad_saldo e devolve { lidos, restam }. O painel chama de novo enquanto restam > 0.
// Depois, api.bling_gerar_unidades transforma o saldo em unidades rastreáveis (só cria o que falta).
// Só leitura no Bling: nada é gravado lá.
import { chamar, clienteServico, clienteUsuario, cors, ehUuid, json } from '../_shared/comum.ts'

const API = 'https://api.bling.com.br/Api/v3'
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function bling(token: string, caminho: string) {
  await pausa(380)
  const init = { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } }
  let r = await chamar(`${API}${caminho}`, init, 25000)
  if (r.status === 429) { await pausa(2000); r = await chamar(`${API}${caminho}`, init, 25000) }
  return r
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) })
  if (req.method !== 'POST') return json(req, 405, { erro: 'use POST' })
  let corpo: any
  try { corpo = await req.json() } catch { return json(req, 400, { erro: 'corpo inválido' }) }
  const { empresa, horas } = corpo ?? {}
  if (!ehUuid(empresa)) return json(req, 400, { erro: 'empresa inválida' })
  const usuario = clienteUsuario(req)
  const { error: semPapel } = await usuario.rpc('bling_pecas_situacao', { p_empresa: empresa }) // checa o papel
  if (semPapel) return json(req, 403, { erro: semPapel.message })
  const svc = clienteServico()
  const { data: token } = await svc.rpc('svc_ler_segredo', { p_empresa: empresa, p_integracao: 'bling', p_nome: 'access_token' })
  if (typeof token !== 'string' || !token) return json(req, 409, { erro: 'Bling sem token: reconecte em Integrações' })

  const inicio = Date.now()
  let lidos = 0
  try {
    while (Date.now() - inicio < 100_000) { // a função tem limite de tempo; o painel chama de novo
      const { data: ids, error } = await svc.rpc('svc_bling_saldos_pendentes', { p_empresa: empresa, p_limite: 500, p_horas: Number(horas ?? 12) })
      if (error) throw new Error(error.message)
      if (!Array.isArray(ids) || ids.length === 0) break
      for (let i = 0; i < ids.length && Date.now() - inicio < 100_000; i += 50) {
        const lote = ids.slice(i, i + 50)
        const r = await bling(token, `/estoques/saldos?${lote.map((id: number) => `idsProdutos[]=${id}`).join('&')}`)
        if (!r.ok || !Array.isArray(r.json?.data)) {
          throw new Error(`não consegui ler o estoque no Bling (HTTP ${r.status}${r.status === 403 ? ' — escopo Estoques não liberado no aplicativo' : ''}${r.json?.error?.message ? ': ' + r.json.error.message : ''})`)
        }
        const mapa = new Map<string, any>()
        for (const s of r.json.data) mapa.set(String(s.produto?.id), s)
        // produto sem registro de estoque no Bling = saldo 0 (fica lido para não voltar a cada chamada)
        const dados = lote.map((id: number) => {
          const s = mapa.get(String(id))
          return {
            id, fisico: Number(s?.saldoFisicoTotal ?? 0), virtual: Number(s?.saldoVirtualTotal ?? 0),
            depositos: (s?.depositos ?? []).map((d: any) => ({ id: d.id, fisico: Number(d.saldoFisico ?? 0), virtual: Number(d.saldoVirtual ?? 0) })),
          }
        })
        const { error: e2 } = await svc.rpc('svc_bling_saldos_registrar', { p_empresa: empresa, p_dados: dados })
        if (e2) throw new Error(e2.message)
        lidos += dados.length
      }
    }
    const { data: resta } = await svc.rpc('svc_bling_saldos_pendentes', { p_empresa: empresa, p_limite: 1, p_horas: Number(horas ?? 12) })
    return json(req, 200, { lidos, restam: Array.isArray(resta) && resta.length > 0 })
  } catch (e) {
    return json(req, 500, { erro: (e as Error).message, lidos })
  }
})
