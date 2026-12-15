import { useEffect, useState } from 'react'
import { rpc } from '../api'
import { Campo } from '../ui'
import type { Contexto } from '../App'

// Envio automático do link de pagamento da reserva (política engine.cfg_politica_acao
// para meta_dm / enviar_link_reserva). Lê/grava via api.automacao_dm_ler / automacao_dm_definir.
type ModoDm = 'automatico' | 'aprovacao' | 'bloqueado'
interface Automacao { modo: ModoDm; limite_por_hora: number | null; observacao: string | null; atualizado_em: string | null }

const OPCOES: { valor: ModoDm; rotulo: string; resumo: string }[] = [
  { valor: 'automatico', rotulo: 'Automático', resumo: 'O link vai sozinho assim que a peça é reservada.' },
  { valor: 'aprovacao', rotulo: 'Aprovação (central)', resumo: 'A reserva gera o link, mas a equipe libera o envio na Central.' },
  { valor: 'bloqueado', rotulo: 'Bloqueado', resumo: 'Nada sai automático; a equipe trata tudo na mão.' },
]

export default function AutomacaoDmCartao({ ctx }: { ctx: Contexto }) {
  const admin = ctx.papeis.includes('admin') || ctx.papeis.includes('gestor') || ctx.papeis.includes('superadmin')
  const [dados, setDados] = useState<Automacao | null>(null)
  const [modo, setModo] = useState<ModoDm>('bloqueado')
  const [limite, setLimite] = useState<string>('')
  const [erro, setErro] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [ajuda, setAjuda] = useState(false)

  async function carregar() {
    try {
      const d = await rpc<Automacao>('automacao_dm_ler', { p_empresa: ctx.empresa })
      setDados(d); setModo(d.modo); setLimite(d.limite_por_hora != null ? String(d.limite_por_hora) : '')
    } catch (e) { setErro((e as Error).message) }
  }
  useEffect(() => { carregar() }, [ctx.empresa])

  if (erro) return <div className="erro">{erro}</div>
  if (!dados) return <p className="sub">Carregando…</p>

  const limiteNum = limite.trim() === '' ? null : Number(limite)
  const sujo = modo !== dados.modo || limiteNum !== dados.limite_por_hora

  async function salvar() {
    setMsg(null)
    const lim = limite.trim() === '' ? null : Number(limite)
    if (lim != null && (!Number.isInteger(lim) || lim < 1)) return setMsg({ ok: false, texto: 'O limite por hora deve ser inteiro (1 ou mais), ou vazio para sem limite.' })
    setOcupado(true)
    try {
      const d = await rpc<Automacao>('automacao_dm_definir', { p_empresa: ctx.empresa, p_modo: modo, p_limite: lim })
      setDados(d); setMsg({ ok: true, texto: 'Automação do envio salva.' })
    } catch (e) { setMsg({ ok: false, texto: (e as Error).message }) } finally { setOcupado(false) }
  }

  return (
    <div className="int-cartao">
      <div className="int-topo">
        <div>
          <h2>Envio automático do link de pagamento{' '}
            <button type="button" aria-label="O que é isto?" title="O que é isto e qual o impacto?"
              onClick={() => setAjuda(v => !v)}
              style={{ marginLeft: 6, width: 22, height: 22, borderRadius: '50%', cursor: 'pointer', lineHeight: '20px', fontWeight: 700 }}>?</button>
          </h2>
          <p className="sub">Depois que a peça é reservada na live (cliente comenta o código), o sistema manda o link de pagamento no Direct. Aqui você escolhe se ele sai sozinho ou se a equipe revisa antes.</p>
        </div>
      </div>
      {ajuda && (
        <div className="info" role="note">
          <p><strong>Para que serve:</strong> controla o envio do link de pagamento da reserva — comentou o código na live, reservou a peça, recebe o link.</p>
          <p><strong>Automático:</strong> o link vai sozinho em segundos. Resposta imediata e zero trabalho manual. Impacto: todo cliente que reservar recebe o link na hora (exige a conta Meta liberada e o envio ligado).</p>
          <p><strong>Aprovação (central):</strong> a reserva gera o link, mas ele espera a equipe liberar na Central de Atendimento. Impacto: controle humano antes de enviar (evita engano), ao custo de um clique por envio. Indicado no começo.</p>
          <p><strong>Bloqueado:</strong> nada sai automático; a equipe trata tudo manualmente. Impacto: máximo controle, nenhuma automação.</p>
          <p><strong>Limite por hora:</strong> trava de segurança — acima desse número de envios por hora, o excedente cai para a fila de aprovação. Em branco = sem limite.</p>
        </div>
      )}
      <div className="form">
        <Campo rotulo="Como enviar o link" dica={OPCOES.find(o => o.valor === modo)?.resumo}>
          <select value={modo} disabled={!admin} onChange={e => setModo(e.target.value as ModoDm)}>
            {OPCOES.map(o => <option key={o.valor} value={o.valor}>{o.rotulo}</option>)}
          </select>
        </Campo>
        <Campo rotulo="Limite por hora (opcional)" dica="Acima deste número de envios por hora, o excedente vai para aprovação. Em branco = sem limite.">
          <input type="number" min={1} step={1} value={limite} disabled={!admin} onChange={e => setLimite(e.target.value)} placeholder="sem limite" />
        </Campo>
      </div>
      {msg && <div className={msg.ok ? 'info' : 'erro'} role="status">{msg.texto}</div>}
      {admin
        ? <div className="barra-acoes"><button onClick={salvar} disabled={ocupado || !sujo}>{ocupado ? 'Salvando…' : 'Salvar'}</button>{sujo && !ocupado && <span className="sujo">Alterações não salvas</span>}</div>
        : <p className="sub">Só gestor e administrador alteram esta configuração.</p>}
    </div>
  )
}
