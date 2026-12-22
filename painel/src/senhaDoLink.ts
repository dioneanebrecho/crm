import type { Session, SupabaseClient } from '@supabase/supabase-js'

const semSessao = (e: { name?: string } | null | undefined) => e?.name === 'AuthSessionMissingError'
export const ERRO_SESSAO_LINK = 'O acesso aberto pelo link do e-mail se perdeu neste navegador e a senha não foi salva. Peça um novo link a quem convidou você ou, na tela de entrada, use "Esqueci minha senha". Abra o link fora da aba anônima.'

// Grava a senha de quem chegou pelo link do e-mail (convite ou recuperação). Devolve a mensagem de erro, ou null se salvou.
// O link é de uso único: se o navegador perder a sessão guardada enquanto a pessoa digita ("Auth session missing!"),
// reabrir o link não resolve. A tela ainda tem a sessão em memória, então ela é restaurada e a gravação é tentada mais uma vez.
export async function salvarSenhaDoLink(auth: SupabaseClient['auth'], sessao: Session, senha: string): Promise<string | null> {
  let { error } = await auth.updateUser({ password: senha })
  if (semSessao(error)) {
    const r = await auth.setSession({ access_token: sessao.access_token, refresh_token: sessao.refresh_token })
    error = r.error ?? (await auth.updateUser({ password: senha })).error
  }
  if (!error) return null
  return semSessao(error) ? ERRO_SESSAO_LINK : error.message
}
