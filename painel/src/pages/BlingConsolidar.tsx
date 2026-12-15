import { Fragment, useEffect, useMemo, useState } from 'react'
import type { Contexto } from '../App'
import { apiBlingConsolidar as api, ESTADO_CONS, type CfgConsolidacao, type Consolidacao, type SituacaoBling } from '../apiBlingConsolidar'
import { brl } from '../apiVendas'
import { useCarregar, Vazio } from '../ui'

// Pedidos do Bling → um pedido por cliente (0099a).
// 1) Fila: clientes com mais de um pedido aguardando despacho (sem nota).
// 2) Simular: monta o consolidado no CRM. 3) Conferir: relê os originais no Bling (só leitura) e confere os totais.
// 4) Aprovar (admin/gestor; comece por 1 cliente). 5) Gravar: cria o consolidado e põe os originais em "Agrupado".
const dataBr = (d: string | null | undefined) => d ? d.slice(0, 10).split('-').reverse().join('/') : '—'
const linkBling = (id: number) => `https://www.bling.com.br/vendas.php#edit/${id}`
const SELO: Record<string, string> = { simulado: 'reservada', conferido: 'disponivel', aprovado: 'reservada', criado: 'reservada', concluido: 'vendida', erro: 'cancelada', descartado: 'cancelada' }

export default function BlingConsolidar({ ctx }: { ctx: Contexto }) {
  const gestor = ctx.papeis.some((p) => ['superadmin', 'admin', 'gestor'].includes(p))
  const pode = gestor || ctx.papeis.includes('expedicao')
  const [versao, setVersao] = useState(0)
  const atualizar = () => setVersao((v) => v + 1)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [marcados, setMarcados] = useState<Set<number>>(new Set())
  const [aberto, setAberto] = useState<number | null>(null)
  const [lote, setLote] = useState<string | null>(null)
  const [verCfg, setVerCfg] = useState(false)

  const cfg = useCarregar(() => api.cfg(ctx.empresa), [ctx.empresa, versao])
  const fila = useCarregar(() => api.fila(ctx.empresa, null), [ctx.empresa, versao])
  const lotes = useCarregar(() => api.lotes(ctx.empresa), [ctx.empresa, versao])
  useEffect(() => { if (!lote && lotes.dados?.length) setLote(lotes.dados[0].lote) }, [lotes.dados, lote])
  const itens = useCarregar(() => lote ? api.lote(ctx.empresa, lote) : Promise.resolve([] as Consolidacao[]), [ctx.empresa, lote, versao])
  const situacoesOk = !!cfg.dados?.situacao_agrupado_id && !!cfg.dados?.situacao_consolidado_id

  async function rodar(rotulo: string, fn: () => Promise<string | void>) {
    setAviso(null); setOcupado(rotulo)
    try { const m = await fn(); if (m) setAviso(m) } catch (e) { setAviso((e as Error).message) } finally { setOcupado(null); atualizar() }
  }
  const simular = (todos: boolean) => rodar('simular', async () => {
    const r = await api.simular(ctx.empresa, todos ? null : [...marcados], null)
    if (!r.lote) return 'Nenhum cliente com mais de um pedido nos selecionados.'
    setLote(r.lote); setMarcados(new Set())
    return `Simulação criada: ${r.clientes} cliente(s), ${r.pedidos} pedido(s). Nada foi gravado no Bling. Agora clique em "Conferir no Bling".`
  })
  // a Edge Function processa poucos clientes por chamada; repete até acabar
  const processar = (rotulo: string) => rodar(rotulo, async () => {
    if (!lote) return
    const total: Record<string, number> = {}
    for (let i = 0; i < 200; i++) {
      const r = await api.processar(ctx.empresa, lote)
      for (const [k, v] of Object.entries(r.resultado)) total[k] = (total[k] ?? 0) + v
      atualizar()
      if (!r.restam || Object.keys(r.resultado).length === 0) break
    }
    return 'Resultado: ' + (Object.entries(total).map(([k, v]) => `${v} ${ESTADO_CONS[k as keyof typeof ESTADO_CONS] ?? k}`).join(', ') || 'nada a processar')
  })
  const aprovar = (ids: string[] | null, limite: number | null) => rodar('aprovar', async () => {
    if (!lote) return
    const n = await api.aprovar(ctx.empresa, lote, ids, limite)
    return n ? `${n} cliente(s) aprovado(s). Clique em "Gravar no Bling" para criar o(s) pedido(s).` : 'Nada para aprovar (só os já conferidos no Bling).'
  })

  const lista = itens.dados ?? []
  const conta = useMemo(() => lista.reduce<Record<string, number>>((a, x) => ({ ...a, [x.estado]: (a[x.estado] ?? 0) + 1 }), {}), [lista])

  return (
    <div>
      <div className="aviso-caixa">
        A separação e a etiqueta do Bling são por pedido. Aqui os pedidos do mesmo cliente que aguardam despacho viram <strong>um pedido consolidado</strong>,
        e os originais vão para a situação <strong>“Agrupado”</strong> (não são cancelados). O estoque baixa na nota, então a nota sai <strong>só do consolidado</strong>.
        Simular e conferir não gravam nada no Bling.
      </div>
      {aviso && <div className="aviso-caixa" role="status">{aviso}</div>}

      {gestor && <div className="acoes" style={{ margin: '8px 0' }}>
        <button className="sec" onClick={() => setVerCfg(!verCfg)}>{verCfg ? 'Fechar configuração' : 'Configurar situações'}</button>
        {!situacoesOk && <span className="mudo pequeno">Falta configurar as situações “Agrupado” e “Agrupado – a separar”: sem elas não dá para aprovar.</span>}
      </div>}
      {verCfg && cfg.dados && <ConfigSituacoes ctx={ctx} cfg={cfg.dados} onSalvo={() => { setVerCfg(false); atualizar() }} />}

      <h3>Clientes com mais de um pedido aguardando despacho</h3>
      {fila.erro ? <div className="erro">{fila.erro}</div> : !fila.dados ? <p className="mudo">Carregando…</p>
        : fila.dados.length === 0 ? <Vazio titulo="Nada para juntar" texto="Nenhum cliente com mais de um pedido sem nota nas situações configuradas." />
        : <>
          <div className="acoes" style={{ margin: '6px 0' }}>
            {pode && <button disabled={!!ocupado || marcados.size === 0} onClick={() => simular(false)}>Simular selecionados ({marcados.size})</button>}
            {pode && <button className="sec" disabled={!!ocupado} onClick={() => simular(true)}>Simular todos ({fila.dados.length})</button>}
            <span className="mudo pequeno">{fila.dados.reduce((s, c) => s + c.pedidos, 0)} pedidos de {fila.dados.length} clientes</span>
          </div>
          <div className="tabela-rolagem"><table>
            <thead><tr><th /><th>Cliente</th><th>Pedidos</th><th>Peças</th><th>Total</th><th>Período</th><th /></tr></thead>
            <tbody>{fila.dados.map((c) => (<Fragment key={c.contato_bling_id}>
              <tr>
                <td><input type="checkbox" checked={marcados.has(c.contato_bling_id)} onChange={(e) => {
                  const s = new Set(marcados); if (e.target.checked) s.add(c.contato_bling_id); else s.delete(c.contato_bling_id); setMarcados(s) }} /></td>
                <td>{c.contato ?? c.contato_bling_id}{(c.vendedores > 1 || c.lojas > 1) && <div className="mudo pequeno">vendedores/lojas diferentes: fica o do primeiro pedido</div>}</td>
                <td>{c.pedidos}</td><td>{c.itens}</td><td>{brl(c.total)}</td><td>{dataBr(c.primeiro)} a {dataBr(c.ultimo)}</td>
                <td><button className="link" onClick={() => setAberto(aberto === c.contato_bling_id ? null : c.contato_bling_id)}>{aberto === c.contato_bling_id ? 'ocultar' : 'ver pedidos'}</button></td>
              </tr>
              {aberto === c.contato_bling_id && <tr><td /><td colSpan={6} className="pequeno">
                {c.lista.map((p) => <span key={p.bling_id} style={{ marginRight: 10 }}><a href={linkBling(p.bling_id)} target="_blank" rel="noopener noreferrer">#{p.numero}</a> {dataBr(p.data)} {brl(p.total)}</span>)}
              </td></tr>}
            </Fragment>))}</tbody></table></div>
        </>}

      <h3 style={{ marginTop: 18 }}>Simulações</h3>
      {lotes.dados && lotes.dados.length > 0 && <div className="acoes">
        <select value={lote ?? ''} onChange={(e) => setLote(e.target.value || null)}>
          {lotes.dados.map((l) => <option key={l.lote} value={l.lote}>{new Date(l.criado_em).toLocaleString('pt-BR')} · {l.clientes} cliente(s) · {l.pedidos} pedido(s)</option>)}
        </select>
        <span className="mudo pequeno">{Object.entries(conta).map(([k, v]) => `${v} ${ESTADO_CONS[k as keyof typeof ESTADO_CONS] ?? k}`).join(' · ')}</span>
      </div>}
      {lote && <div className="acoes" style={{ margin: '8px 0' }}>
        {pode && <button disabled={!!ocupado || !conta.simulado} onClick={() => processar('conferir')} title="Relê os pedidos no Bling e confere totais. Não grava nada.">{ocupado === 'conferir' ? 'Conferindo…' : 'Conferir no Bling'}</button>}
        {gestor && <button className="sec" disabled={!!ocupado || !conta.conferido || !situacoesOk} onClick={() => aprovar(null, 1)}>Aprovar piloto (1 cliente)</button>}
        {gestor && <button className="sec" disabled={!!ocupado || !conta.conferido || !situacoesOk} onClick={() => aprovar(null, null)}>Aprovar todos os conferidos</button>}
        {gestor && <button disabled={!!ocupado || !(conta.aprovado || conta.criado)} onClick={() => processar('gravar')} title="Cria o consolidado no Bling e põe os originais em Agrupado.">{ocupado === 'gravar' ? 'Gravando…' : 'Gravar no Bling'}</button>}
        {pode && <button className="sec" disabled={!!ocupado} onClick={() => rodar('descartar', async () => { await api.descartar(ctx.empresa, lote); return 'Simulação descartada.' })}>Descartar</button>}
      </div>}
      {itens.erro && <div className="erro">{itens.erro}</div>}
      <div className="lista-envios">{lista.filter((x) => x.estado !== 'descartado').map((x) => (
        <article key={x.id} className="painel envio">
          <div className="envio-topo">
            <strong>{x.contato ?? x.contato_bling_id}</strong>
            <span className={`selo selo-${SELO[x.estado] ?? 'reservada'}`}>{ESTADO_CONS[x.estado]}</span>
          </div>
          <div className="pequeno">{(x.origens ?? []).length} pedido(s) originais · {x.itens_origem} peça(s) · {brl(x.total_origem)}
            {x.total_novo != null && <> → consolidado {x.itens_novo} peça(s) · {brl(x.total_novo)}{Math.abs((x.total_novo ?? 0) - x.total_origem) > 0.02 && <strong> (não bate)</strong>}</>}</div>
          <div className="mudo pequeno">Vendedor {x.vendedor_id ?? '—'} · Loja {x.loja_id || 'sem loja'}</div>
          {x.pedido_novo_id && <div className="pequeno">Pedido consolidado: <a href={linkBling(x.pedido_novo_id)} target="_blank" rel="noopener noreferrer">#{x.pedido_novo_numero ?? x.pedido_novo_id}</a></div>}
          <div className="pequeno" style={{ marginTop: 4 }}>{(x.origens ?? []).map((o) => (
            <span key={o.bling_id} style={{ marginRight: 8 }} title={o.erro ?? ''}>
              <a href={linkBling(o.bling_id)} target="_blank" rel="noopener noreferrer">#{o.numero}</a>{o.estado === 'agrupado' ? ' ✓' : o.estado === 'erro' ? ' ⚠' : ''}
            </span>))}</div>
          {x.erro && <div className="erro pequeno">{x.erro}</div>}
          {(x.diferencas?.alertas ?? []).length > 0 && <ul className="pequeno mudo">{x.diferencas!.alertas!.map((a) => <li key={a}>{a}</li>)}</ul>}
          {x.itens_previstos && <details className="pequeno"><summary>Itens do consolidado ({x.itens_previstos.length})</summary>
            <ul>{x.itens_previstos.map((i, k) => <li key={k}>{i.codigo} · {i.descricao} · {i.quantidade} × {brl(i.valor)}{i.desconto ? ` (−${i.desconto}%)` : ''}</li>)}</ul></details>}
          {gestor && x.estado === 'conferido' && situacoesOk && <div className="acoes"><button className="sec" disabled={!!ocupado} onClick={() => aprovar([x.id], null)}>Aprovar este cliente</button></div>}
        </article>))}</div>
    </div>
  )
}

function ConfigSituacoes({ ctx, cfg, onSalvo }: { ctx: Contexto; cfg: CfgConsolidacao; onSalvo: () => void }) {
  const [sits, setSits] = useState<SituacaoBling[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [origem, setOrigem] = useState<number[]>(cfg.situacoes_origem)
  const [agrupado, setAgrupado] = useState<string>(cfg.situacao_agrupado_id ? String(cfg.situacao_agrupado_id) : '')
  const [consolidado, setConsolidado] = useState<string>(cfg.situacao_consolidado_id ? String(cfg.situacao_consolidado_id) : '')
  const [dias, setDias] = useState(cfg.dias)
  useEffect(() => { api.situacoes(ctx.empresa).then((r) => setSits(r.situacoes)).catch((e) => setErro((e as Error).message)) }, [ctx.empresa])
  const nome = (id: number) => sits?.find((s) => Number(s.id) === Number(id))?.nome ?? String(id)
  async function salvar() {
    setErro(null)
    if (agrupado && agrupado === consolidado) { setErro('As duas situações precisam ser diferentes.'); return }
    try {
      await api.salvarCfg(ctx.empresa, { situacoes_origem: origem, dias, situacao_agrupado_id: agrupado ? Number(agrupado) : null, situacao_consolidado_id: consolidado ? Number(consolidado) : null })
      onSalvo()
    } catch (e) { setErro((e as Error).message) }
  }
  return (
    <div className="painel" style={{ padding: 12, marginBottom: 12 }}>
      {erro && <div className="erro">{erro}</div>}
      {!sits && !erro && <p className="mudo">Lendo as situações no Bling…</p>}
      <p className="pequeno">Crie no Bling (Vendas → Pedidos → situações) duas situações novas e escolha aqui:
        <br />• <strong>Agrupado</strong>: vai nos pedidos originais. Não deve gerar nota nem aparecer na separação.
        <br />• <strong>Agrupado – a separar</strong>: vai no pedido consolidado. Precisa aparecer na separação/checkout.</p>
      <label className="pequeno">Situação dos originais (“Agrupado”)
        <select value={agrupado} onChange={(e) => setAgrupado(e.target.value)}><option value="">—</option>{(sits ?? []).map((s) => <option key={s.id} value={s.id}>{s.nome} ({s.id})</option>)}</select></label>
      <label className="pequeno" style={{ marginLeft: 12 }}>Situação do consolidado (“Agrupado – a separar”)
        <select value={consolidado} onChange={(e) => setConsolidado(e.target.value)}><option value="">—</option>{(sits ?? []).map((s) => <option key={s.id} value={s.id}>{s.nome} ({s.id})</option>)}</select></label>
      <div className="pequeno" style={{ marginTop: 8 }}>Situações que contam como “aguardando despacho”:
        {(sits ?? origem.map((id) => ({ id, nome: String(id), herdada: null }))).map((s) => (
          <label key={s.id} style={{ marginLeft: 10 }}><input type="checkbox" checked={origem.includes(Number(s.id))}
            onChange={(e) => setOrigem(e.target.checked ? [...origem, Number(s.id)] : origem.filter((x) => x !== Number(s.id)))} /> {nome(s.id)}</label>))}
      </div>
      <label className="pequeno">Período (dias) <input type="number" min={1} max={365} value={dias} onChange={(e) => setDias(Number(e.target.value) || 30)} style={{ width: 70 }} /></label>
      <div className="acoes" style={{ marginTop: 8 }}><button onClick={salvar}>Salvar</button></div>
    </div>
  )
}
