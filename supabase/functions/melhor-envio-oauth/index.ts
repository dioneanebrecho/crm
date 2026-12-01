// supabase/functions/melhor-envio-oauth/index.ts  (pedido 049, fase 4) — NÃO PUBLICADA: aguarda a conta do Melhor Envio.
// URL a cadastrar no aplicativo (Melhor Envio > Integrações > Área Dev > URL de retorno), idêntica a esta:
//   https://<projeto>.supabase.co/functions/v1/melhor-envio-oauth
// O Melhor Envio não emite token por client_credentials: a loja precisa autorizar o aplicativo uma vez
// no navegador. Esta função fecha esse ciclo — valida o state, troca o code por tokens e guarda no cofre.
// Sem JWT; a proteção é o state de uso único (10 min), igual ao callback do Bling.
import { chamar, clienteServico } from '../_shared/comum.ts'

const ESCOPOS = [
  'shipping-calculate', 'shipping-checkout', 'shipping-generate', 'shipping-print',
  'shipping-tracking', 'shipping-cancel', 'cart-read', 'cart-write', 'orders-read', 'transactions-read',
].join(' ')

const base = (ambiente?: string) =>
  ambiente === 'producao' ? 'https://melhorenvio.com.br' : 'https://sandbox.melhorenvio.com.br'

function voltar(resultado: 'ok' | 'erro', motivo?: string): Response {
  const painel = Deno.env.get('PAINEL_URL')
  const msg = resultado === 'ok'
    ? 'Melhor Envio conectado. Volte ao painel e clique em Testar conexão.'
    : `Não foi possível conectar ao Melhor Envio: ${motivo ?? 'erro'}.`
  if (!painel || !/^https?:\/\//.test(painel)) return new Response(msg, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  const u = new URL(painel)
  u.searchParams.set('integracao', 'melhor_envio'); u.searchParams.set('resultado', resultado)
  if (motivo) u.searchParams.set('motivo', motivo)
  u.hash = 'integracoes'
  return new Response(null, { status: 302, headers: { Location: u.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}

Deno.serve(async (req) => {
  if (req.method !== 'GET') return new Response('método não permitido', { status: 405 })
  const q = new URL(req.url).searchParams
  if (q.get('error')) return voltar('erro', 'autorização negada no Melhor Envio')
  const code = q.get('code') ?? ''; const state = q.get('state') ?? ''
  if (!/^[0-9a-f]{64}$/.test(state) || code.length < 5 || code.length > 2000) return voltar('erro', 'retorno inválido')

  const svc = clienteServico()
  const { data: estado, error: e1 } = await svc.rpc('svc_consumir_oauth_state', { p_state: state })
  const linha = Array.isArray(estado) ? estado[0] : null
  if (e1 || !linha || linha.integracao !== 'melhor_envio') return voltar('erro', 'o link expirou ou já foi usado; inicie de novo no painel')
  const empresa: string = linha.empresa_id

  const { data: cfg } = await svc.rpc('svc_ler_config', { p_empresa: empresa, p_integracao: 'melhor_envio' })
  const { data: secret } = await svc.rpc('svc_ler_segredo', { p_empresa: empresa, p_integracao: 'melhor_envio', p_nome: 'client_secret' })
  const clientId: string | undefined = cfg?.parametros?.client_id
  const agente: string | undefined = cfg?.parametros?.user_agent
  if (!clientId || typeof secret !== 'string' || !secret) return voltar('erro', 'Client ID ou Client Secret não configurados')

  // [validar] a página de emissão de token não abriu na documentação pública; o corpo abaixo é o padrão OAuth2
  // que o fluxo de autorização do Melhor Envio descreve. Confirmar em homologação antes de ligar em produção.
  const r = await chamar(`${base(cfg?.parametros?.ambiente)}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json',
      'User-Agent': agente ?? 'Ane Brecho CRM (suporte@anebrecho.com.br)',
    },
    body: JSON.stringify({
      grant_type: 'authorization_code', client_id: clientId, client_secret: secret,
      redirect_uri: new URL(req.url).origin + '/functions/v1/melhor-envio-oauth', code,
    }),
  }, 15000)
  const j = r.json
  if (!r.ok || typeof j?.access_token !== 'string') {
    console.error('troca de code falhou', r.status)
    return voltar('erro', 'o Melhor Envio recusou a troca do código')
  }
  // access_token vale 30 dias e refresh_token 45; guardamos a validade para o worker renovar antes de vencer
  const expira = typeof j.expires_in === 'number' ? new Date(Date.now() + j.expires_in * 1000).toISOString() : null
  await svc.rpc('svc_gravar_segredo', { p_empresa: empresa, p_integracao: 'melhor_envio', p_nome: 'access_token', p_valor: j.access_token, p_expira: expira, p_invalida_teste: true })
  if (typeof j.refresh_token === 'string') {
    await svc.rpc('svc_gravar_segredo', { p_empresa: empresa, p_integracao: 'melhor_envio', p_nome: 'refresh_token', p_valor: j.refresh_token, p_expira: null, p_invalida_teste: false })
  }
  return voltar('ok')
})
