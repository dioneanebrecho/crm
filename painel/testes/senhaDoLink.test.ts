// node --test --experimental-strip-types testes/senhaDoLink.test.ts
// Usa o supabase-js de verdade, com servidor de autenticação simulado: nenhum acesso à rede.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient, type Session } from '@supabase/supabase-js'
import { salvarSenhaDoLink, ERRO_SESSAO_LINK } from '../src/senhaDoLink.ts'

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', exp })}.${b64('x')}`
const user = { id: 'u1', aud: 'authenticated', email: 'teste@exemplo.com', app_metadata: {}, user_metadata: {}, created_at: '' }

async function abrirLink(revogada = false) {
  const guardado = new Map<string, string>(); const puts: string[] = []
  const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' } })
  const c = createClient('http://auth.teste', 'chave', {
    auth: { persistSession: true, autoRefreshToken: false, storage: { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => { guardado.set(k, v) }, removeItem: (k) => { guardado.delete(k) } } },
    global: { fetch: async (u, i) => {
      if (String(u).includes('/verify')) return resp({ access_token: token, refresh_token: 'r1', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })
      if (revogada) return resp({ code: 'session_not_found', message: 'Session not found' }, 403)
      if (i?.method === 'PUT') puts.push(String(i.body))
      return resp(user)
    } },
  })
  const { data } = await c.auth.verifyOtp({ token_hash: 'abc', type: 'invite' })
  return { c, guardado, puts, sessao: data.session as Session }
}

test('sessão intacta: salva de primeira', async () => {
  const { c, puts, sessao } = await abrirLink()
  assert.equal(await salvarSenhaDoLink(c.auth, sessao, 'senha-de-teste'), null)
  assert.equal(puts.length, 1)
})

test('navegador perdeu a sessão: reproduz o erro e a tela recupera', async () => {
  const { c, guardado, puts, sessao } = await abrirLink()
  guardado.clear()
  assert.equal((await c.auth.updateUser({ password: 'senha-de-teste' })).error?.message, 'Auth session missing!')
  assert.equal(puts.length, 0)
  assert.equal(await salvarSenhaDoLink(c.auth, sessao, 'senha-de-teste'), null)
  assert.equal(puts.length, 1)
  assert.ok((await c.auth.getSession()).data.session)
})

test('sessão encerrada no servidor: mensagem em português, sem salvar', async () => {
  const { c, guardado, puts, sessao } = await abrirLink(true)
  guardado.clear()
  assert.equal(await salvarSenhaDoLink(c.auth, sessao, 'senha-de-teste'), ERRO_SESSAO_LINK)
  assert.equal(puts.length, 0)
})
