// supabase/functions/bling-consolidar-pedidos/index.ts  (0099a) — pedido único por cliente no Bling.
// Chamada pelo painel com o JWT do usuário. Ações:
//   situacoes  → lista as situações do módulo Vendas (para configurar "Agrupado" e "Agrupado – a separar")
//   processar  → para um lote: CONFERE as consolidações simuladas (só leitura no Bling) e GRAVA as aprovadas
// Gravar = backup dos originais → originais em "Agrupado" → estorno do estoque dos originais → POST do consolidado
//          → situação "Agrupado – a separar" → relê e compara o estoque físico antes/depois (líquido não pode mudar).
// Provisório (0099h): o certo será o pedido nascer no CRM. Os originais NÃO são cancelados (contas a receber ficam neles).
import { chamar, clienteServico, clienteUsuario, cors, ehUuid, json } from '../_shared/comum.ts'

const API = 'https://api.bling.com.br/Api/v3'
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms))
const r2 = (n: number) => Math.round(n * 100) / 100
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())

type Svc = ReturnType<typeof clienteServico>
interface Origem { bling_id: number; numero: number; total: number; situacao_id: number; estado: string; situacao_backup?: number | null; estornado?: boolean }
interface Tarefa {
  id: string; acao: 'conferir' | 'gravar'; contato_bling_id: number; vendedor_id: number | null; loja_id: number | null
  pedido_novo_id: number | null; corpo_post: Record<string, any> | null; estoque_antes: Record<string, { fisico: number; virtual: number }> | null; origens: Origem[]
}
interface Cfg { situacoes_origem: number[]; situacao_agrupado_id: number | null; situacao_consolidado_id: number | null }

// Bling: 3 requisições por segundo. Uma chamada por vez, com folga.
async function bling(token: string, caminho: string, init: RequestInit = {}) {
  await pausa(380)
  let r = await chamar(`${API}${caminho}`, {
    ...init,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  }, 25000)
  if (r.status === 429) { await pausa(2000); r = await chamar(`${API}${caminho}`, { ...init, headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }, 25000) }
  return r
}
const erroBling = (r: { status: number; json: any; erroRede?: string }) =>
  r.erroRede ?? `HTTP ${r.status}${r.status === 403 ? ' — sem permissão no Bling (escopo do aplicativo ou permissão do usuário que conectou)' : ''}${r.json?.error?.type ? ` [${r.json.error.type}]` : ''}${r.json?.error?.message ? `: ${r.json.error.message}` : ''}${r.json?.error?.description ? `: ${r.json.error.description}` : ''}${Array.isArray(r.json?.error?.fields) ? ' (' + r.json.error.fields.map((f: any) => f?.msg).filter(Boolean).join('; ') + ')' : ''}`

async function lerPedido(token: string, id: number): Promise<Record<string, any>> {
  const r = await bling(token, `/pedidos/vendas/${id}`)
  if (!r.ok || !r.json?.data) throw new Error(`pedido ${id}: não consegui ler no Bling (${erroBling(r)})`)
  return r.json.data
}

// total de um item: valor × quantidade menos o desconto do item (percentual no Bling)
const totalItem = (i: any) => Number(i.valor ?? 0) * Number(i.quantidade ?? 0) * (1 - Number(i.desconto ?? 0) / 100)
const descontoReal = (p: any) => {
  const v = Number(p.desconto?.valor ?? 0)
  if (!v) return 0
  return String(p.desconto?.unidade ?? 'REAL').toUpperCase().startsWith('PERC') ? r2(Number(p.totalProdutos ?? 0) * v / 100) : v
}

// Monta o consolidado a partir dos originais lidos agora no Bling. Devolve o corpo e os alertas.
function montarCorpo(t: Tarefa, originais: Record<string, any>[]) {
  const alertas: string[] = []
  const itens = originais.flatMap((p) => (p.itens ?? []).map((i: any) => ({
    ...(i.produto?.id ? { produto: { id: i.produto.id } } : {}),
    codigo: i.codigo, descricao: i.descricao, unidade: i.unidade || 'UN',
    quantidade: Number(i.quantidade), valor: Number(i.valor), desconto: Number(i.desconto ?? 0),
    ...(i.aliquotaIPI ? { aliquotaIPI: Number(i.aliquotaIPI) } : {}),
    ...(i.descricaoDetalhada ? { descricaoDetalhada: i.descricaoDetalhada } : {}),
  })))
  if (itens.some((i: any) => !i.produto)) alertas.push('há item sem produto vinculado (vai como item avulso)')
  const desconto = r2(originais.reduce((s, p) => s + descontoReal(p), 0))
  const frete = r2(originais.reduce((s, p) => s + Number(p.transporte?.frete ?? 0), 0))
  const outras = r2(originais.reduce((s, p) => s + Number(p.outrasDespesas ?? 0), 0))
  const fretePorConta = Number(originais[0]?.transporte?.fretePorConta ?? 0)
  if (new Set(originais.map((p) => p.transporte?.fretePorConta ?? 0)).size > 1) alertas.push('os originais têm "frete por conta" diferente; usei o do primeiro')
  if (new Set(originais.map((p) => p.vendedor?.id ?? 0)).size > 1) alertas.push('vendedores diferentes nos originais; ficou o do primeiro pedido')
  if (new Set(originais.map((p) => p.loja?.id ?? 0)).size > 1) alertas.push('lojas diferentes nos originais; ficou a do primeiro pedido')
  const parcelas = originais.reduce((s, p) => s + (p.parcelas?.length ?? 0), 0)
  if (parcelas) alertas.push(`${parcelas} parcela(s) nos originais ficam nos originais (o consolidado vai sem parcelas)`)
  const numeros = originais.map((p) => p.numero).join(', ')
  const internas = originais.map((p) => (p.observacoesInternas ?? '').trim() ? `#${p.numero}: ${String(p.observacoesInternas).trim()}` : '').filter(Boolean).join(' | ')
  const corpo: Record<string, any> = {
    data: hoje(), dataSaida: hoje(),
    contato: { id: t.contato_bling_id },
    ...(t.vendedor_id ? { vendedor: { id: t.vendedor_id } } : {}),
    ...(t.loja_id ? { loja: { id: t.loja_id } } : {}),
    itens,
    ...(desconto ? { desconto: { valor: desconto, unidade: 'REAL' } } : {}),
    ...(outras ? { outrasDespesas: outras } : {}),
    transporte: { fretePorConta, frete },
    observacoes: `Pedido consolidado dos pedidos nº ${numeros}`.slice(0, 1000),
    observacoesInternas: `Consolidado pelo CRM. Originais: ${numeros}${internas ? '. ' + internas : ''}`.slice(0, 2000),
  }
  const totalNovo = r2(itens.reduce((s: number, i: any) => s + totalItem(i), 0) - desconto + frete + outras)
  return { corpo, totalNovo, itensNovo: itens.length, alertas }
}

async function saldos(token: string, ids: number[]) {
  const unicos = [...new Set(ids.filter(Boolean))]
  const mapa: Record<string, { fisico: number; virtual: number }> = {}
  for (let i = 0; i < unicos.length; i += 50) {
    const q = unicos.slice(i, i + 50).map((id) => `idsProdutos[]=${id}`).join('&')
    const r = await bling(token, `/estoques/saldos?${q}`)
    if (!r.ok || !Array.isArray(r.json?.data)) throw new Error(`não consegui ler o estoque (${erroBling(r)})`)
    for (const s of r.json.data) mapa[String(s.produto?.id)] = { fisico: Number(s.saldoFisicoTotal ?? 0), virtual: Number(s.saldoVirtualTotal ?? 0) }
  }
  return mapa
}

// progresso visível no painel ("pedido X de N"); falha aqui nunca para o processamento
const progresso = (svc: Svc, id: string, etapa: string, feito: number, total: number) =>
  svc.rpc('svc_bling_consolidar_progresso', { p_id: id, p_etapa: etapa, p_feito: feito, p_total: total }).then(() => {}, () => {})

async function conferir(svc: Svc, token: string, cfg: Cfg, t: Tarefa) {
  const originais: Record<string, any>[] = []
  const problemas: string[] = []
  const n = t.origens.length
  await progresso(svc, t.id, 'conferir', 0, n)
  for (const [k, o] of t.origens.entries()) {
    const p = await lerPedido(token, o.bling_id)
    await progresso(svc, t.id, 'conferir', k + 1, n)
    await svc.rpc('svc_bling_consolidar_origem', { p_id: t.id, p_bling_id: o.bling_id, p_estado: 'pendente', p_antes: p, p_erro: null })
    if (Number(p.contato?.id) !== Number(t.contato_bling_id)) problemas.push(`#${o.numero}: outro cliente`)
    if (Number(p.notaFiscal?.id ?? 0) !== 0) problemas.push(`#${o.numero}: já tem nota`)
    if (!cfg.situacoes_origem.map(Number).includes(Number(p.situacao?.id))) problemas.push(`#${o.numero}: situação mudou (${p.situacao?.id})`)
    if (Math.abs(Number(p.total) - Number(o.total)) > 0.01) problemas.push(`#${o.numero}: total mudou de ${o.total} para ${p.total}`)
    originais.push(p)
  }
  const { corpo, totalNovo, itensNovo, alertas } = montarCorpo(t, originais)
  const totalOrigem = r2(originais.reduce((s, p) => s + Number(p.total ?? 0), 0))
  if (Math.abs(totalNovo - totalOrigem) > 0.02) problemas.push(`total do consolidado (${totalNovo}) não bate com a soma dos originais (${totalOrigem})`)
  const dados = { corpo_post: corpo, total_novo: totalNovo, itens_novo: itensNovo, diferencas: { alertas, problemas, total_origem: totalOrigem } }
  await svc.rpc('svc_bling_consolidar_registrar', { p_id: t.id, p_estado: problemas.length ? 'erro' : 'conferido', p_dados: dados, p_erro: problemas.length ? problemas.join('; ') : null })
  return problemas.length ? 'erro' : 'conferido'
}

// Rollback antes de o consolidado existir: relança o estoque dos originais estornados e volta a situação do backup.
// Devolve o que não conseguiu desfazer (vai junto na mensagem de erro; a linha fica retomável pelo backup).
async function desfazer(svc: Svc, token: string, cfg: Cfg, t: Tarefa, estornados: Set<number>, agrupados: Set<number>) {
  const falhas: string[] = []
  for (const o of t.origens) {
    if (estornados.has(o.bling_id)) {
      const r = await bling(token, `/pedidos/vendas/${o.bling_id}/lancar-estoque`, { method: 'POST' })
      if (r.ok) { estornados.delete(o.bling_id); await svc.rpc('svc_bling_consolidar_backup', { p_id: t.id, p_bling_id: o.bling_id, p_evento: 'relancado', p_dados: null, p_erro: null }) }
      else falhas.push(`#${o.numero} estoque não relançado (${erroBling(r)})`)
    }
  }
  for (const o of t.origens) {
    if (!agrupados.has(o.bling_id) || estornados.has(o.bling_id)) continue // sem estoque de volta, não mexe na situação
    const sit = o.situacao_backup ?? o.situacao_id
    const r = await bling(token, `/pedidos/vendas/${o.bling_id}/situacoes/${sit}`, { method: 'PATCH' })
    if (r.ok) await svc.rpc('svc_bling_consolidar_backup', { p_id: t.id, p_bling_id: o.bling_id, p_evento: 'situacao_restaurada', p_dados: null, p_erro: null })
    else falhas.push(`#${o.numero} não voltou para a situação ${sit} (${erroBling(r)})`)
  }
  void cfg
  return falhas
}

// Situação do consolidado = a que os originais tinham antes de ir para "Agrupado" (decisão do Dione, 15/12/2026):
// a mais comum entre eles; empate → a do pedido mais recente. Sem nenhuma conhecida, usa a configurada.
function situacaoHerdada(t: Tarefa, cfg: Cfg): number | null {
  const conta = new Map<number, number>()
  let ultima: number | null = null
  for (const o of t.origens) { // origens vêm em ordem de data/número
    const sit = Number(o.situacao_backup ?? o.situacao_id)
    if (!sit || sit === Number(cfg.situacao_agrupado_id)) continue
    conta.set(sit, (conta.get(sit) ?? 0) + 1); ultima = sit
  }
  if (!conta.size) return cfg.situacao_consolidado_id
  const max = Math.max(...conta.values())
  const empatadas = [...conta.entries()].filter(([, v]) => v === max).map(([k]) => k)
  return ultima != null && empatadas.includes(ultima) ? ultima : empatadas[0]
}

// Gravar (provisório até o pedido nascer no CRM), por cliente:
//   backup dos originais → originais em "Agrupado" → estorno do estoque dos originais → confere saldo
//   → POST do consolidado (lança o estoque) → situação que os originais tinham (situacaoHerdada) → releitura e conferência.
// Falha antes do consolidado existir: desfaz (relança estoque, volta situação). Queda no meio: "aprovar" de novo retoma.
async function gravar(svc: Svc, token: string, cfg: Cfg, t: Tarefa) {
  if (!cfg.situacao_agrupado_id) throw new Error('situação "Agrupado" não configurada')
  if (!t.corpo_post) throw new Error('consolidação sem corpo conferido')
  const itens = (t.corpo_post.itens ?? []) as any[]
  const produtos = itens.map((i) => Number(i.produto?.id)).filter(Boolean)
  let novoId = t.pedido_novo_id
  let antes: Record<string, any> | null = null
  const estornados = new Set(t.origens.filter((o) => o.estornado).map((o) => o.bling_id))
  const agrupados = new Set(t.origens.filter((o) => o.estado === 'agrupado').map((o) => o.bling_id))
  const n = t.origens.length
  // passos: (sem consolidado) backup n + estoque 1 + agrupar n + estornar n + saldo 1 + criar 1 + situação 1; (com) agrupar pendentes; + releitura 1
  const total = novoId ? n - agrupados.size + 1 : 3 * n + 6
  let feito = 0
  const passo = () => progresso(svc, t.id, 'gravar', ++feito, total)
  await progresso(svc, t.id, 'gravar', 0, total)
  if (!novoId) {
    try {
      // 1. backup: os originais não podem ter mudado desde a conferência
      for (const o of t.origens) {
        const p = await lerPedido(token, o.bling_id)
        await passo()
        if (Number(p.notaFiscal?.id ?? 0) !== 0) throw new Error(`#${o.numero} ganhou nota depois da conferência`)
        const sit = Number(p.situacao?.id)
        const sitOk = agrupados.has(o.bling_id) ? sit === Number(cfg.situacao_agrupado_id) : cfg.situacoes_origem.map(Number).includes(sit)
        if (!sitOk) throw new Error(`#${o.numero} mudou de situação depois da conferência (${sit})`)
        if (Math.abs(Number(p.total) - Number(o.total)) > 0.01) throw new Error(`#${o.numero} mudou de valor depois da conferência`)
        if (!agrupados.has(o.bling_id) && !estornados.has(o.bling_id)) {
          await svc.rpc('svc_bling_consolidar_backup', { p_id: t.id, p_bling_id: o.bling_id, p_evento: 'backup', p_dados: p, p_erro: null })
          o.situacao_backup = sit
        }
      }
      // estoque de referência: lido antes de mexer; numa retomada vale o que foi gravado na primeira tentativa
      if (t.estoque_antes && (estornados.size || agrupados.size)) antes = t.estoque_antes
      else {
        antes = await saldos(token, produtos)
        await svc.rpc('svc_bling_consolidar_estoque_antes', { p_id: t.id, p_estoque: antes })
      }
      await passo()
      // 2. originais em "Agrupado" com o estoque ainda lançado (assim a troca de situação não lança de novo)
      for (const o of t.origens) {
        if (!agrupados.has(o.bling_id)) {
          const s = await bling(token, `/pedidos/vendas/${o.bling_id}/situacoes/${cfg.situacao_agrupado_id}`, { method: 'PATCH' })
          if (!s.ok) throw new Error(`#${o.numero} não foi para "Agrupado" (${erroBling(s)})`)
          agrupados.add(o.bling_id)
          await svc.rpc('svc_bling_consolidar_origem', { p_id: t.id, p_bling_id: o.bling_id, p_estado: 'agrupado', p_antes: null, p_erro: null })
        }
        await passo()
      }
      // 3. estorno do estoque dos originais (as peças voltam a ter saldo para o consolidado)
      for (const o of t.origens) {
        if (!estornados.has(o.bling_id)) {
          const e = await bling(token, `/pedidos/vendas/${o.bling_id}/estornar-estoque`, { method: 'POST' })
          if (!e.ok) throw new Error(`#${o.numero}: o Bling não estornou o estoque (${erroBling(e)})`)
          estornados.add(o.bling_id)
          await svc.rpc('svc_bling_consolidar_backup', { p_id: t.id, p_bling_id: o.bling_id, p_evento: 'estornado', p_dados: null, p_erro: null })
        }
        await passo()
      }
      // 4. saldo suficiente para o consolidado (senão o Bling recusa; melhor desfazer já)
      const precisa: Record<string, number> = {}
      for (const i of itens) if (i.produto?.id) precisa[String(i.produto.id)] = (precisa[String(i.produto.id)] ?? 0) + Number(i.quantidade)
      const agora = await saldos(token, produtos)
      await passo()
      const faltam = Object.entries(precisa).filter(([k, q]) => (agora[k]?.fisico ?? 0) + 0.0001 < q).map(([k]) => k)
      if (faltam.length) throw new Error(`depois do estorno ainda falta saldo em ${faltam.length} produto(s): ${faltam.slice(0, 5).join(', ')}`)
      // 5. consolidado
      const r = await bling(token, '/pedidos/vendas', { method: 'POST', body: JSON.stringify(t.corpo_post) })
      if (!r.ok || !r.json?.data?.id) throw new Error(`o Bling recusou o pedido consolidado (${erroBling(r)})`)
      novoId = Number(r.json.data.id)
    } catch (e) {
      const falhas = await desfazer(svc, token, cfg, t, estornados, agrupados)
      throw new Error(`${(e as Error).message}. ${falhas.length ? 'NÃO DESFEITO: ' + falhas.join('; ') + ' (aprove de novo para retomar)' : 'Estoque e situação dos originais restaurados.'}`)
    }
    await svc.rpc('svc_bling_consolidar_registrar', { p_id: t.id, p_estado: 'criado', p_dados: { pedido_novo_id: novoId, estoque_antes: antes }, p_erro: null })
    await passo()
    // o POST não lança estoque (piloto CELIA, 15/12: peças ficaram 0→1); lança no consolidado o que foi estornado dos originais
    const l = await bling(token, `/pedidos/vendas/${novoId}/lancar-estoque`, { method: 'POST' })
    if (!l.ok) throw new Error(`consolidado ${novoId} criado, mas o Bling não lançou o estoque dele (${erroBling(l)}); lance o estoque do pedido no Bling`)
    await passo()
    const sitNovo = situacaoHerdada(t, cfg)
    if (sitNovo) {
      const s = await bling(token, `/pedidos/vendas/${novoId}/situacoes/${sitNovo}`, { method: 'PATCH' })
      if (!s.ok) throw new Error(`consolidado ${novoId} criado, mas não foi para a situação ${sitNovo} dos originais (${erroBling(s)}); ajuste a situação dele no Bling`)
    }
    await passo()
  } else {
    // retomada com o consolidado já criado: só falta agrupar o que ficou pendente (o estoque já está no consolidado)
    for (const o of t.origens.filter((x) => !agrupados.has(x.bling_id))) {
      const s = await bling(token, `/pedidos/vendas/${o.bling_id}/situacoes/${cfg.situacao_agrupado_id}`, { method: 'PATCH' })
      await passo()
      await svc.rpc('svc_bling_consolidar_origem', { p_id: t.id, p_bling_id: o.bling_id, p_estado: s.ok ? 'agrupado' : 'erro', p_antes: null, p_erro: s.ok ? null : erroBling(s) })
      if (!s.ok) throw new Error(`#${o.numero} não foi para "Agrupado" (${erroBling(s)})`)
    }
  }
  const novo = await lerPedido(token, novoId!)
  const depois = await saldos(token, produtos)
  await passo()
  // estoque físico líquido não muda: os originais devolveram e o consolidado baixou as mesmas peças
  const base = antes ?? t.estoque_antes ?? {}
  const mudou = Object.keys(base).filter((k) => depois[k] && Math.abs(depois[k].fisico - base[k].fisico) > 0.0001)
  const totalOrigem = r2(t.origens.reduce((s, o) => s + Number(o.total), 0))
  const problemas: string[] = []
  if (Math.abs(Number(novo.total) - totalOrigem) > 0.02) problemas.push(`total do consolidado no Bling (${novo.total}) difere dos originais (${totalOrigem})`)
  if (mudou.length) problemas.push(`estoque físico mudou em ${mudou.length} produto(s): ${mudou.slice(0, 5).map((k) => `${k} ${base[k].fisico}→${depois[k].fisico}`).join(', ')}`)
  await svc.rpc('svc_bling_consolidar_registrar', {
    p_id: t.id, p_estado: problemas.length ? 'erro' : 'concluido',
    p_dados: { pedido_novo_numero: novo.numero, total_novo: novo.total, itens_novo: novo.itens?.length ?? null, estoque_depois: depois, diferencas: { problemas } },
    p_erro: problemas.length ? problemas.join('; ') : null,
  })
  return problemas.length ? 'erro' : 'concluido'
}

async function situacoes(token: string) {
  const m = await bling(token, '/situacoes/modulos')
  if (!m.ok || !Array.isArray(m.json?.data)) throw new Error(`não consegui listar os módulos (${erroBling(m)})`)
  const vendas = m.json.data.find((x: any) => /vendas/i.test(x.nome ?? '') && !/compra/i.test(x.nome ?? ''))
  if (!vendas) throw new Error('módulo de vendas não encontrado no Bling')
  const s = await bling(token, `/situacoes/modulos/${vendas.id}`)
  if (!s.ok || !Array.isArray(s.json?.data)) throw new Error(`não consegui listar as situações (${erroBling(s)})`)
  return s.json.data.map((x: any) => ({ id: x.id, nome: x.nome, herdada: x.idHerdado ?? null }))
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) })
  if (req.method !== 'POST') return json(req, 405, { erro: 'use POST' })
  let corpo: any
  try { corpo = await req.json() } catch { return json(req, 400, { erro: 'corpo inválido' }) }
  const { acao, empresa, lote } = corpo ?? {}
  if (!ehUuid(empresa)) return json(req, 400, { erro: 'empresa inválida' })
  const usuario = clienteUsuario(req)
  const svc = clienteServico()
  const { data: token } = await svc.rpc('svc_ler_segredo', { p_empresa: empresa, p_integracao: 'bling', p_nome: 'access_token' })
  if (typeof token !== 'string' || !token) return json(req, 409, { erro: 'Bling sem token: reconecte em Integrações' })

  try {
    if (acao === 'situacoes') {
      const { error } = await usuario.rpc('bling_consolidar_cfg', { p_empresa: empresa }) // checa o papel
      if (error) return json(req, 403, { erro: error.message })
      return json(req, 200, { situacoes: await situacoes(token) })
    }
    if (acao !== 'processar' || !ehUuid(lote)) return json(req, 400, { erro: 'ação inválida' })
    const { data, error } = await usuario.rpc('bling_consolidar_tarefas', { p_empresa: empresa, p_lote: lote, p_limite: 1 })
    if (error) return json(req, 403, { erro: error.message })
    const cfg = data.cfg as Cfg
    const resultado: Record<string, number> = {}
    const inicio = Date.now()
    for (const t of (data.tarefas ?? []) as Tarefa[]) {
      if (Date.now() - inicio > 100_000) break // a função tem limite de tempo; o painel chama de novo
      let r: string
      try {
        r = t.acao === 'conferir' ? await conferir(svc, token, cfg, t) : await gravar(svc, token, cfg, t)
      } catch (e) {
        r = 'erro'
        await svc.rpc('svc_bling_consolidar_registrar', { p_id: t.id, p_estado: 'erro', p_dados: {}, p_erro: (e as Error).message })
        if (t.acao === 'gravar') { resultado[r] = (resultado[r] ?? 0) + 1; break } // erro na gravação para o lote
      }
      resultado[r] = (resultado[r] ?? 0) + 1
    }
    const { data: resta } = await usuario.rpc('bling_consolidar_tarefas', { p_empresa: empresa, p_lote: lote, p_limite: 1 })
    return json(req, 200, { resultado, restam: (resta?.tarefas ?? []).length > 0 })
  } catch (e) {
    return json(req, 500, { erro: (e as Error).message })
  }
})
