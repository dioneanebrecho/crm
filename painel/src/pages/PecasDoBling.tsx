import { useState } from 'react'
import type { Contexto } from '../App'
import { api, data } from '../api'
import { apiPedidos } from '../apiPedidos'
import { useCarregar } from '../ui'

// Códigos do Bling viram Peças do CRM (0100e): produto pai/simples = peça, variação = código da etiqueta.
// O saldo físico do Bling é lido pela Edge Function bling-saldos (só leitura) e vira unidades rastreáveis,
// que são a identificação usada nos pedidos, na reserva e na Expedição.
export default function PecasDoBling({ ctx }: { ctx: Contexto }) {
  const s = useCarregar(() => apiPedidos.pecasBlingSituacao(ctx.empresa), [ctx.empresa])
  const locais = useCarregar(() => api.locais(ctx.empresa), [ctx.empresa])
  const [local, setLocal] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const pode = ctx.papeis.some((p) => ['superadmin', 'admin', 'gestor'].includes(p))
  const rodar = async (nome: string, fn: () => Promise<string>) => {
    setOcupado(nome); setErro(null); setMsg(null)
    try { setMsg(await fn()); s.recarregar() } catch (e) { setErro((e as Error).message) } finally { setOcupado(null) }
  }
  const lerSaldos = () => rodar('saldo', async () => {
    let total = 0
    for (let volta = 0; volta < 60; volta++) { // cada chamada lê ~100 s; o painel repete enquanto restar
      const r = await apiPedidos.lerSaldosBling(ctx.empresa)
      total += r.lidos; setMsg(`Lendo saldo no Bling… ${total.toLocaleString('pt-BR')} variações lidas`)
      if (!r.restam) break
    }
    return `Saldo lido de ${total.toLocaleString('pt-BR')} variações.`
  })
  const d = s.dados
  return (
    <div className="painel" style={{ marginBottom: 12 }}>
      <strong>Peças do CRM a partir do Bling</strong>
      <p className="mudo pequeno">Cada produto do Bling vira uma peça com o mesmo código; cada variação fica com o código da etiqueta (ex.: 1000507-2). O saldo do Bling vira unidades rastreáveis, usadas no pedido, na reserva e na Expedição. Nada é gravado no Bling.</p>
      {s.erro ? <div className="erro">{s.erro}</div> : !d ? <p className="mudo">Carregando…</p> :
        <div className="resumo-faixa">
          <div className={d.pecas < d.produtos_bling ? 'v-alerta' : ''}><strong>{d.pecas.toLocaleString('pt-BR')}</strong><span>de {d.produtos_bling.toLocaleString('pt-BR')} produtos viraram peças</span></div>
          <div><strong>{d.variacoes.toLocaleString('pt-BR')}</strong><span>de {d.variacoes_bling.toLocaleString('pt-BR')} variações</span></div>
          <div className={d.saldos_lidos < d.variacoes ? 'v-alerta' : ''}><strong>{d.saldos_lidos.toLocaleString('pt-BR')}</strong><span>saldos lidos{d.saldo_lido_em ? ` (${data(d.saldo_lido_em)})` : ''}</span></div>
          <div><strong>{d.com_saldo.toLocaleString('pt-BR')}</strong><span>variações com saldo</span></div>
          <div><strong>{d.unidades_disponiveis.toLocaleString('pt-BR')}</strong><span>unidades disponíveis no CRM</span></div>
        </div>}
      {pode && <div className="acoes">
        <button className="sec" disabled={!!ocupado} onClick={() => void rodar('importar', async () => {
          const r = await apiPedidos.pecasBlingImportar(ctx.empresa)
          return `${r.pecas_criadas} peça(s) e ${(r.variacoes_criadas ?? 0) + (r.simples_criados ?? 0)} variação(ões) novas.${r.produtos_sem_peca ? ` ${r.produtos_sem_peca} produto(s) com código já usado por outra peça.` : ''}`
        })}>{ocupado === 'importar' ? 'Importando…' : '1. Trazer produtos novos do Bling'}</button>
        <button className="sec" disabled={!!ocupado} onClick={() => void lerSaldos()}>{ocupado === 'saldo' ? 'Lendo saldo…' : '2. Ler saldo no Bling'}</button>
        <select value={local} onChange={(e) => setLocal(e.target.value)} aria-label="Local das unidades">
          <option value="">Local das unidades…</option>
          {(locais.dados ?? []).filter((l) => l.ativo).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
        </select>
        <button disabled={!!ocupado || !local} onClick={() => void rodar('unidades', async () => {
          const r = await apiPedidos.gerarUnidades(ctx.empresa, local)
          return `${r.unidades_criadas.toLocaleString('pt-BR')} unidade(s) criadas.${r.variacoes_sem_saldo_lido ? ` ${r.variacoes_sem_saldo_lido.toLocaleString('pt-BR')} variação(ões) ainda sem saldo lido.` : ''}`
        })}>{ocupado === 'unidades' ? 'Gerando…' : '3. Gerar unidades do saldo'}</button>
      </div>}
      {msg && <div className="ok" role="status">{msg}</div>}
      {erro && <div className="erro" role="alert">{erro}</div>}
    </div>
  )
}
