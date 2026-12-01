// supabase/functions/melhor-envio-notificacao/index.ts  (pedido 049, fase 4) — NÃO PUBLICADA: aguarda a conta do Melhor Envio.
// URL a cadastrar no aplicativo (Melhor Envio > Integrações > Área Dev > Novo Webhook):
//   https://<projeto>.supabase.co/functions/v1/melhor-envio-notificacao
// Sem JWT; a proteção é a assinatura HMAC-SHA256 do corpo no cabeçalho x-me-signature, com o
// Client Secret do aplicativo como chave. Só chegam etiquetas geradas pelo mesmo aplicativo.
// O Melhor Envio repete a cada 15 min, 5 vezes, se não responder em 6 segundos: responda rápido.
import { clienteServico } from '../_shared/comum.ts'

// order.* → o estado que a expedição entende
const ESTADOS: Record<string, string> = {
  'order.created': 'no_carrinho', 'order.pending': 'no_carrinho', 'order.released': 'paga',
  'order.generated': 'gerada', 'order.received': 'gerada', 'order.posted': 'postada',
  'order.delivered': 'postada', 'order.cancelled': 'cancelada', 'order.undelivered': 'erro',
  'order.paused': 'erro', 'order.suspended': 'erro',
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
function igual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let out = 0
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return out === 0
}
async function assina(segredo: string, corpo: string): Promise<string> {
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(segredo), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', chave, new TextEncoder().encode(corpo)))
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('método não permitido', { status: 405 })
  const corpo = await req.text()
  const assinatura = (req.headers.get('x-me-signature') ?? '').trim().toLowerCase()
  if (!assinatura) return new Response('forbidden', { status: 403 })

  const svc = clienteServico()
  // o webhook não diz de qual empresa é: conferimos a assinatura contra o segredo de cada uma que tem a integração
  const { data: empresas } = await svc.schema('engine').from('cfg_integracao')
    .select('empresa_id').eq('integracao', 'melhor_envio').neq('modo', 'desligado')
  let empresa: string | null = null
  for (const e of empresas ?? []) {
    const { data: segredo } = await svc.rpc('svc_ler_segredo', { p_empresa: e.empresa_id, p_integracao: 'melhor_envio', p_nome: 'client_secret' })
    if (typeof segredo !== 'string' || !segredo) continue
    if (igual(await assina(segredo, corpo), assinatura)) { empresa = e.empresa_id; break }
  }
  if (!empresa) return new Response('forbidden', { status: 403 })

  let evento: Record<string, any>
  try { evento = JSON.parse(corpo) } catch { return new Response('corpo inválido', { status: 400 }) }
  const tipo: string = evento?.event ?? ''
  const dados = evento?.data ?? {}
  const ordem: string | undefined = dados?.id

  // guarda o evento cru antes de interpretar: se a leitura mudar, o histórico continua lá
  await svc.schema('engine').from('log_evento_bruto').insert({
    empresa_id: empresa, fonte: 'melhor_envio', id_externo: `${tipo}:${ordem ?? ''}:${dados?.posted_at ?? dados?.updated_at ?? ''}`,
    tipo, payload: evento, cabecalhos: { 'x-me-signature': 'ok' }, assinatura_valida: true,
  })

  if (!ordem || !ESTADOS[tipo]) return new Response('ok', { status: 200 })
  const { data: et } = await svc.schema('venda').from('mov_etiqueta_envio')
    .select('expedicao_id').eq('pedido_externo_id', ordem).maybeSingle()
  if (!et?.expedicao_id) return new Response('ok', { status: 200 })

  await svc.rpc('svc_etiqueta_registrar', {
    p_expedicao: et.expedicao_id,
    p_dados: {
      estado: ESTADOS[tipo],
      codigo_rastreio: dados?.tracking ?? null,
      url_rastreio: dados?.tracking_url ?? null,
      bruto: dados,
    },
  })
  // entrega confirmada pela transportadora fecha o envio do mesmo jeito que o painel fecharia
  // (variante de serviço: aqui não há usuário logado, então não passa por api._exigir)
  if (tipo === 'order.delivered') {
    await svc.rpc('svc_expedicao_entregue', { p_expedicao: et.expedicao_id, p_em: dados?.delivered_at ?? null })
  }
  return new Response('ok', { status: 200 })
})
