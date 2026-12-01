// supabase/functions/melhor-envio-worker/index.ts  (pedido 049, fase 4) — NÃO PUBLICADA: aguarda a conta do Melhor Envio.
// Consome a outbox (engine.mov_outbox, integracao = 'melhor_envio') e executa:
//   cotar_frete       → POST /api/v2/me/shipment/calculate        → api.svc_cotacao_registrar
//   comprar_etiqueta  → cart → checkout → generate → print        → api.svc_etiqueta_registrar
//   cancelar_etiqueta → POST /api/v2/me/shipment/cancel           → api.svc_etiqueta_registrar
// Chamada por cron (ou à mão) com o cabeçalho de serviço; processa um lote por vez.
// Tudo o que é regra de negócio mora no banco: aqui só traduzimos para a API e de volta.
import { chamar, clienteServico, json } from '../_shared/comum.ts'

const LOTE = 10
const base = (ambiente?: string) => ambiente === 'producao' ? 'https://melhorenvio.com.br' : 'https://sandbox.melhorenvio.com.br'

interface Ctx { url: string; token: string; agente: string }

async function contexto(svc: ReturnType<typeof clienteServico>, empresa: string): Promise<Ctx> {
  const { data: cfg } = await svc.rpc('svc_ler_config', { p_empresa: empresa, p_integracao: 'melhor_envio' })
  const { data: token } = await svc.rpc('svc_ler_segredo', { p_empresa: empresa, p_integracao: 'melhor_envio', p_nome: 'access_token' })
  if (typeof token !== 'string' || !token) throw new Error('sem access_token: autorize o aplicativo em Integrações → Fretes')
  const agente = cfg?.parametros?.user_agent
  // O Melhor Envio recusa chamada sem User-Agent com nome da aplicação e e-mail de contato.
  if (typeof agente !== 'string' || !agente.includes('@')) throw new Error('informe a identificação da aplicação (nome e e-mail) em Integrações → Fretes')
  return { url: base(cfg?.parametros?.ambiente), token, agente }
}

const cab = (c: Ctx) => ({
  Accept: 'application/json', 'Content-Type': 'application/json',
  Authorization: `Bearer ${c.token}`, 'User-Agent': c.agente,
})

// ---------------------------------------------------------------- cotação
async function cotar(svc: ReturnType<typeof clienteServico>, c: Ctx, expedicao: string, rodada: number) {
  const { data: p, error } = await svc.rpc('etiqueta_payload', { p_expedicao: expedicao })
  if (error || !p) throw new Error(`não consegui montar o pedido de cotação: ${error?.message ?? 'sem dados'}`)
  const vol = p.volumes?.[0] ?? {}
  const corpo = {
    from: { postal_code: p.from?.postal_code },
    to: { postal_code: p.to?.postal_code },
    products: [{
      id: String(p.expedicao_id), width: Number(vol.width), height: Number(vol.height),
      length: Number(vol.length), weight: Number(vol.weight),
      insurance_value: Number(p.insurance_value ?? 0), quantity: 1,
    }],
    options: { receipt: false, own_hand: false },
  }
  const r = await chamar(`${c.url}/api/v2/me/shipment/calculate`, { method: 'POST', headers: cab(c), body: JSON.stringify(corpo) }, 20000)
  if (!r.ok || !Array.isArray(r.json)) throw new Error(`cotação recusada (HTTP ${r.status})`)
  // custom_price e custom_delivery_time já trazem o acordo e os descontos da conta: são os que valem
  const opcoes = r.json.map((o: Record<string, any>) => o?.error
    ? { servico_id: String(o.id ?? ''), servico: o.name ?? null, transportadora: o.company?.name ?? null, erro: String(o.error) }
    : {
        servico_id: String(o.id ?? ''), servico: o.name ?? null, transportadora: o.company?.name ?? null,
        custo: String(o.custom_price ?? o.price ?? ''),
        prazo_min: String(o.delivery_range?.min ?? o.custom_delivery_time ?? o.delivery_time ?? ''),
        prazo_max: String(o.delivery_range?.max ?? o.custom_delivery_time ?? o.delivery_time ?? ''),
      })
  await svc.rpc('svc_cotacao_registrar', { p_expedicao: expedicao, p_rodada: rodada, p_provedor: 'melhor_envio', p_opcoes: opcoes })
  return { opcoes: opcoes.length }
}

// ---------------------------------------------------------------- compra da etiqueta
async function comprarEtiqueta(svc: ReturnType<typeof clienteServico>, c: Ctx, expedicao: string) {
  const { data: p, error } = await svc.rpc('etiqueta_payload', { p_expedicao: expedicao })
  if (error || !p) throw new Error(`não consegui montar o carrinho: ${error?.message ?? 'sem dados'}`)
  if (!p.servico_id) throw new Error('o envio não tem cotação escolhida: cote e escolha o serviço antes')

  // saldo primeiro: o checkout sem saldo não tem erro documentado, então avisamos antes de tentar
  const saldo = await chamar(`${c.url}/api/v2/me/balance`, { headers: { Accept: 'application/json', Authorization: `Bearer ${c.token}`, 'User-Agent': c.agente } }, 15000)
  if (saldo.ok && typeof saldo.json?.balance === 'number' && saldo.json.balance <= 0) {
    throw new Error('sem saldo na carteira do Melhor Envio: insira saldo antes de comprar a etiqueta')
  }

  const carrinho = {
    service: Number(p.servico_id),
    from: p.from, to: p.to, products: p.products, volumes: p.volumes,
    options: {
      insurance_value: Number(p.insurance_value ?? 0),
      receipt: false, own_hand: false, reverse: false, non_commercial: true,
    },
  }
  const rc = await chamar(`${c.url}/api/v2/me/cart`, { method: 'POST', headers: cab(c), body: JSON.stringify(carrinho) }, 25000)
  const ordem: string | undefined = rc.json?.id
  if (!rc.ok || !ordem) throw new Error(`carrinho recusado (HTTP ${rc.status}): ${JSON.stringify(rc.json?.errors ?? rc.json?.message ?? '')}`)
  await svc.rpc('svc_etiqueta_registrar', {
    p_expedicao: expedicao,
    p_dados: { estado: 'no_carrinho', pedido_externo_id: ordem, protocolo: rc.json?.protocol ?? null, bruto: rc.json },
  })

  const rp = await chamar(`${c.url}/api/v2/me/shipment/checkout`, { method: 'POST', headers: cab(c), body: JSON.stringify({ orders: [ordem] }) }, 30000)
  if (!rp.ok) throw new Error(`compra recusada (HTTP ${rp.status}): ${JSON.stringify(rp.json?.errors ?? rp.json?.message ?? '')}`)
  const compra = rp.json?.purchase ?? rp.json
  const pago = (compra?.orders ?? []).find((o: Record<string, any>) => o?.id === ordem)
  const custo = pago?.price ?? compra?.total ?? null

  const rg = await chamar(`${c.url}/api/v2/me/shipment/generate`, { method: 'POST', headers: cab(c), body: JSON.stringify({ orders: [ordem] }) }, 30000)
  if (!rg.ok) throw new Error(`geração da etiqueta falhou (HTTP ${rg.status})`)
  const ri = await chamar(`${c.url}/api/v2/me/shipment/print`, { method: 'POST', headers: cab(c), body: JSON.stringify({ mode: 'public', orders: [ordem] }) }, 30000)

  // o código de rastreio pode demorar até 1 dia útil depois da postagem: aqui pode vir vazio, e tudo bem
  const rt = await chamar(`${c.url}/api/v2/me/shipment/tracking`, { method: 'POST', headers: cab(c), body: JSON.stringify({ orders: [ordem] }) }, 20000)
  const tr = rt.ok ? rt.json?.[ordem] : null

  await svc.rpc('svc_etiqueta_registrar', {
    p_expedicao: expedicao,
    p_dados: {
      estado: 'gerada', pedido_externo_id: ordem,
      protocolo: compra?.orders?.[0]?.protocol ?? rc.json?.protocol ?? null,
      compra_protocolo: compra?.protocol ?? null,
      custo: custo === null ? null : String(custo),
      etiqueta_url: ri.ok ? (ri.json?.url ?? null) : null,
      codigo_rastreio: tr?.tracking ?? null,
      bruto: { compra, impressao: ri.json, rastreio: tr },
    },
  })
  return { ordem }
}

async function cancelarEtiqueta(svc: ReturnType<typeof clienteServico>, c: Ctx, expedicao: string, motivo: string) {
  const { data: et } = await svc.schema('venda').from('mov_etiqueta_envio').select('pedido_externo_id').eq('expedicao_id', expedicao).maybeSingle()
  const ordem = et?.pedido_externo_id
  if (!ordem) throw new Error('esta etiqueta não chegou a entrar no carrinho do provedor')
  // reason_id é sempre 2 para integrações; o estorno do Melhor Envio leva até 12 h
  const r = await chamar(`${c.url}/api/v2/me/shipment/cancel`, {
    method: 'POST', headers: cab(c),
    body: JSON.stringify({ order: { id: ordem, reason_id: '2', description: motivo.slice(0, 200) } }),
  }, 20000)
  const ok = r.ok && r.json?.[ordem]?.canceled === true
  await svc.rpc('svc_etiqueta_registrar', {
    p_expedicao: expedicao,
    p_dados: ok ? { estado: 'cancelada', bruto: r.json } : { estado: 'erro', erro: `cancelamento recusado (HTTP ${r.status})`, bruto: r.json },
  })
  if (!ok) throw new Error(`cancelamento recusado (HTTP ${r.status})`)
  return { cancelada: true }
}

// ---------------------------------------------------------------- laço da outbox
Deno.serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') return new Response('método não permitido', { status: 405 })
  const svc = clienteServico()
  const { data: itens, error } = await svc.schema('engine').from('mov_outbox')
    .select('id, empresa_id, tipo, entidade_id, payload, tentativas, max_tentativas')
    .eq('integracao', 'melhor_envio').eq('estado', 'pendente')
    .lte('proxima_tentativa_em', new Date().toISOString())
    .order('prioridade').order('criado_em').limit(LOTE)
  if (error) return json(req, 500, { erro: error.message })
  if (!itens?.length) return json(req, 200, { processados: 0 })

  const resultados: Record<string, unknown>[] = []
  for (const it of itens) {
    const inicio = Date.now()
    await svc.schema('engine').from('mov_outbox').update({ estado: 'em_andamento', tentativas: (it.tentativas ?? 0) + 1 }).eq('id', it.id)
    try {
      const c = await contexto(svc, it.empresa_id)
      const exp = it.payload?.expedicao_id ?? it.entidade_id
      let saida: unknown
      if (it.tipo === 'cotar_frete') saida = await cotar(svc, c, exp, Number(it.payload?.rodada ?? 1))
      else if (it.tipo === 'comprar_etiqueta') saida = await comprarEtiqueta(svc, c, exp)
      else if (it.tipo === 'cancelar_etiqueta') saida = await cancelarEtiqueta(svc, c, exp, String(it.payload?.motivo ?? 'cancelado no painel'))
      else throw new Error(`tipo desconhecido: ${it.tipo}`)
      await svc.schema('engine').from('mov_outbox').update({ estado: 'ok', concluido_em: new Date().toISOString(), ultimo_erro: null }).eq('id', it.id)
      await svc.schema('engine').from('log_tentativa').insert({ outbox_id: it.id, numero: (it.tentativas ?? 0) + 1, duracao_ms: Date.now() - inicio, resultado: 'ok', worker: 'melhor-envio-worker' })
      resultados.push({ id: it.id, tipo: it.tipo, ok: true, saida })
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500)
      const acabou = (it.tentativas ?? 0) + 1 >= (it.max_tentativas ?? 5)
      await svc.schema('engine').from('mov_outbox').update({
        estado: acabou ? 'revisao_manual' : 'pendente', ultimo_erro: msg,
        proxima_tentativa_em: new Date(Date.now() + 60000 * Math.pow(2, it.tentativas ?? 0)).toISOString(),
      }).eq('id', it.id)
      // cotação que falhou precisa aparecer na tela, senão a equipe fica olhando para uma lista vazia
      if (it.tipo === 'cotar_frete') {
        await svc.rpc('svc_cotacao_registrar', {
          p_expedicao: it.payload?.expedicao_id ?? it.entidade_id, p_rodada: Number(it.payload?.rodada ?? 1),
          p_provedor: 'melhor_envio', p_opcoes: [{ erro: msg }],
        })
      }
      await svc.schema('engine').from('log_tentativa').insert({ outbox_id: it.id, numero: (it.tentativas ?? 0) + 1, duracao_ms: Date.now() - inicio, resultado: 'erro', resumo: msg, worker: 'melhor-envio-worker' })
      resultados.push({ id: it.id, tipo: it.tipo, ok: false, erro: msg })
    }
  }
  return json(req, 200, { processados: resultados.length, resultados })
})
