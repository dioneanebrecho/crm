// supabase/functions/bling-pedidos-worker/index.ts  (0101a, Fase 2) — um pedido no Bling por envio da Expedição.
// Chamada pelo painel (JWT do usuário, admin/gestor) depois de aprovar envios na aba "Pedido no Bling".
// Só trabalha com a chave venda.cfg_bling_pedido.ativo ligada e só com envios APROVADOS na tela.
//   criar    → confere no Bling se já existe pedido com o numeroLoja "CRM-<envio>" (tentativa anterior interrompida);
//              se não existe, POST /pedidos/vendas; depois põe a situação da preferência (aguardando frete / pronto para envio)
//   situacao → envio já criado cuja situação mudou no CRM (frete pago, postado, entregue): PATCH da situação
// O POST não lança estoque no Bling (CRM é dono do saldo, decisão D1). As transições de situação precisam existir
// no Gerenciador de Transições do Bling e SEM ações de estoque/contas.
import { chamar, clienteServico, clienteUsuario, cors, ehUuid, json } from '../_shared/comum.ts'

const API = 'https://api.bling.com.br/Api/v3'
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function bling(token: string, caminho: string, init: RequestInit = {}) {
  await pausa(380)
  const cab = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  let r = await chamar(`${API}${caminho}`, { ...init, headers: cab }, 25000)
  if (r.status === 429) { await pausa(2000); r = await chamar(`${API}${caminho}`, { ...init, headers: cab }, 25000) }
  return r
}
const erroBling = (r: { status: number; json: any; erroRede?: string }) =>
  r.erroRede ?? `HTTP ${r.status}${r.status === 403 ? ' — sem permissão no Bling (escopo Pedidos de Venda do aplicativo)' : ''}${r.json?.error?.message ? `: ${r.json.error.message}` : ''}${r.json?.error?.description ? `: ${r.json.error.description}` : ''}${Array.isArray(r.json?.error?.fields) ? ' (' + r.json.error.fields.map((f: any) => f?.msg).filter(Boolean).join('; ') + ')' : ''}`

async function existente(token: string, numeroLoja: string): Promise<{ id: number; numero: number } | null> {
  const r = await bling(token, `/pedidos/vendas?numerosLojas[]=${encodeURIComponent(numeroLoja)}`)
  if (!r.ok) throw new Error(`não consegui conferir se o pedido ${numeroLoja} já existe (${erroBling(r)})`)
  const achado = (r.json?.data ?? []).find((p: any) => String(p.numeroLoja ?? '') === numeroLoja)
  return achado ? { id: Number(achado.id), numero: Number(achado.numero) } : null
}
async function porSituacao(token: string, pedido: number, situacao: number) {
  const r = await bling(token, `/pedidos/vendas/${pedido}/situacoes/${situacao}`, { method: 'PATCH' })
  if (!r.ok) throw new Error(`pedido criado, mas a situação ${situacao} não foi aplicada (${erroBling(r)}). Confira a transição no Gerenciador de Transições do Bling.`)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) })
  if (req.method !== 'POST') return json(req, 405, { erro: 'use POST' })
  let corpo: any
  try { corpo = await req.json() } catch { return json(req, 400, { erro: 'corpo inválido' }) }
  const { empresa } = corpo ?? {}
  if (!ehUuid(empresa)) return json(req, 400, { erro: 'empresa inválida' })
  // checa o papel: só quem pode salvar a preferência (admin/gestor) dispara o envio
  const usuario = clienteUsuario(req)
  const { data: cfg, error: semPapel } = await usuario.rpc('cfg_bling_pedido_obter', { p_empresa: empresa })
  if (semPapel) return json(req, 403, { erro: semPapel.message })
  const { data: gestor } = await usuario.rpc('tem_papel', { p_empresa: empresa, p_papeis: ['admin', 'gestor'] })
  if (gestor !== true) return json(req, 403, { erro: 'só admin ou gestor envia pedidos ao Bling' })
  if (!cfg?.ativo) return json(req, 409, { erro: 'envio de pedidos ao Bling está desligado' })
  const svc = clienteServico()
  const { data: token } = await svc.rpc('svc_ler_segredo', { p_empresa: empresa, p_integracao: 'bling', p_nome: 'access_token' })
  if (typeof token !== 'string' || !token) return json(req, 409, { erro: 'Bling sem token: reconecte em Integrações' })

  const { data: trab, error } = await svc.rpc('svc_bling_envios_trabalho', { p_empresa: empresa, p_limite: 5 })
  if (error) return json(req, 500, { erro: error.message })
  const resultado = { criados: 0, situacoes: 0, erros: [] as string[] }

  for (const t of (trab?.criar ?? []) as { expedicao_id: string; corpo: any; situacao_id: number | null; chave: string | null }[]) {
    const numeroLoja = String(t.corpo?.numeroLoja ?? '')
    try {
      let ped = numeroLoja ? await existente(token, numeroLoja) : null
      if (!ped) {
        const r = await bling(token, '/pedidos/vendas', { method: 'POST', body: JSON.stringify(t.corpo) })
        if (!r.ok || !r.json?.data?.id) throw new Error(`o Bling recusou o pedido (${erroBling(r)})`)
        const id = Number(r.json.data.id)
        const l = await bling(token, `/pedidos/vendas/${id}`)
        ped = { id, numero: Number(l.json?.data?.numero ?? 0) }
      }
      await svc.rpc('svc_bling_envio_registrar', { p_expedicao: t.expedicao_id, p_resultado: { bling_pedido_id: ped.id, bling_numero: ped.numero || null } })
      resultado.criados++
      if (t.situacao_id) {
        try {
          await porSituacao(token, ped.id, t.situacao_id)
          await svc.rpc('svc_bling_envio_registrar', { p_expedicao: t.expedicao_id, p_resultado: { acao: 'situacao', situacao_aplicada: t.chave } })
        } catch (e) {
          await svc.rpc('svc_bling_envio_registrar', { p_expedicao: t.expedicao_id, p_resultado: { acao: 'situacao', erro: (e as Error).message } })
          resultado.erros.push(`${numeroLoja}: ${(e as Error).message}`)
        }
      }
    } catch (e) {
      await svc.rpc('svc_bling_envio_registrar', { p_expedicao: t.expedicao_id, p_resultado: { erro: (e as Error).message } })
      resultado.erros.push(`${numeroLoja}: ${(e as Error).message}`)
    }
  }
  for (const s of (trab?.situacao ?? []) as { expedicao_id: string; bling_pedido_id: number; chave: string; situacao_id: number }[]) {
    try {
      await porSituacao(token, s.bling_pedido_id, s.situacao_id)
      await svc.rpc('svc_bling_envio_registrar', { p_expedicao: s.expedicao_id, p_resultado: { acao: 'situacao', situacao_aplicada: s.chave } })
      resultado.situacoes++
    } catch (e) {
      await svc.rpc('svc_bling_envio_registrar', { p_expedicao: s.expedicao_id, p_resultado: { acao: 'situacao', erro: (e as Error).message } })
      resultado.erros.push(`pedido ${s.bling_pedido_id}: ${(e as Error).message}`)
    }
  }
  return json(req, 200, resultado)
})
