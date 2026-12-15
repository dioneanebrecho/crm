import { useEffect, useMemo, useState } from 'react'
import type { Contexto } from '../App'
import { apiBlingConsolidar as api, ESTADO_CONS, type CfgConsolidacao, type Consolidacao, type PedidoDetalhe, type Periodo, type Progresso, type SituacaoBling } from '../apiBlingConsolidar'
import { brl } from '../apiVendas'
import { Abas, Modal, useCarregar, Vazio } from '../ui'

// Pedidos do Bling → um pedido por cliente (0099a).
// 1) Fila: clientes com mais de um pedido aguardando despacho (sem nota).
// 2) Simular: monta o consolidado no CRM. 3) Conferir: relê os originais no Bling (só leitura) e confere os totais.
// 4) Aprovar (admin/gestor; comece por 1 cliente). 5) Gravar: cria o consolidado e põe os originais em "Agrupado".
const dataBr = (d: string | null | undefined) => d ? d.slice(0, 10).split('-').reverse().join('/') : '—'
const linkBling = (id: number) => `https://www.bling.com.br/vendas.php#edit/${id}`
// datas locais AAAA-MM-DD para o filtro de período
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const diasAtras = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d) }
const ATALHOS: { rotulo: string; per: () => Periodo }[] = [
  { rotulo: '7 dias', per: () => ({ de: diasAtras(7), ate: iso(new Date()) }) },
  { rotulo: '15 dias', per: () => ({ de: diasAtras(15), ate: iso(new Date()) }) },
  { rotulo: '30 dias', per: () => ({ de: diasAtras(30), ate: iso(new Date()) }) },
  { rotulo: 'Este mês', per: () => { const d = new Date(); return { de: iso(new Date(d.getFullYear(), d.getMonth(), 1)), ate: iso(d) } } },
  { rotulo: 'Mês passado', per: () => { const d = new Date(); return { de: iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), ate: iso(new Date(d.getFullYear(), d.getMonth(), 0)) } } },
]

// acompanhamento de "Conferir"/"Gravar": a Edge Function grava o andamento a cada pedido e a tela consulta a cada 1,5 s
interface Andamento {
  acao: 'conferir' | 'gravar'; alvos: { id: string; contato: string; n: number }[]
  inicioDb: string; inicioMs: number; ativo: boolean; falha: string | null; dados: Progresso | null
}

const SELO: Record<string, string> = { simulado: 'reservada', conferido: 'disponivel', aprovado: 'reservada', criado: 'reservada', concluido: 'vendida', erro: 'cancelada', descartado: 'cancelada' }

export default function BlingConsolidar({ ctx }: { ctx: Contexto }) {
  const gestor = ctx.papeis.some((p) => ['superadmin', 'admin', 'gestor'].includes(p))
  const pode = gestor || ctx.papeis.includes('expedicao')
  const [versao, setVersao] = useState(0)
  const atualizar = () => setVersao((v) => v + 1)
  const [aviso, setAviso] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [marcados, setMarcados] = useState<Set<number>>(new Set())
  const [aberto, setAberto] = useState<{ contato: number; nome: string; consolidacao: string | null } | null>(null)
  const [modo, setModo] = useState<'tabela' | 'cards'>('tabela')
  const [lote, setLote] = useState<string | null>(null)
  const [verCfg, setVerCfg] = useState(false)
  const [vista, setVista] = useState<'fila' | 'simulacoes'>('fila')
  const [periodo, setPeriodo] = useState<Periodo | null>(null)
  const [andamento, setAndamento] = useState<Andamento | null>(null)

  const cfg = useCarregar(() => api.cfg(ctx.empresa), [ctx.empresa, versao])
  // período inicial = padrão da configuração (últimos N dias); depois o usuário escolhe na tela
  useEffect(() => { if (!periodo && cfg.dados) setPeriodo({ de: diasAtras(cfg.dados.dias || 30), ate: iso(new Date()) }) }, [cfg.dados, periodo])
  const per: Periodo = periodo ?? { de: null, ate: null }
  const periodoInvalido = !!per.de && !!per.ate && per.de > per.ate
  const fila = useCarregar(() => periodo && !periodoInvalido ? api.fila(ctx.empresa, per) : new Promise<never>(() => {}), [ctx.empresa, versao, per.de, per.ate])
  // enquanto confere/grava, consulta o andamento
  useEffect(() => {
    if (!andamento?.ativo || !lote) return
    const t = setInterval(() => { api.progresso(ctx.empresa, lote).then((d) => setAndamento((a) => a && a.ativo ? { ...a, dados: d } : a)).catch(() => {}) }, 1500)
    return () => clearInterval(t)
  }, [andamento?.ativo, lote, ctx.empresa])
  const lotes = useCarregar(() => api.lotes(ctx.empresa), [ctx.empresa, versao])
  useEffect(() => { if (!lote && lotes.dados?.length) setLote(lotes.dados[0].lote) }, [lotes.dados, lote])
  const itens = useCarregar(() => lote ? api.lote(ctx.empresa, lote) : Promise.resolve([] as Consolidacao[]), [ctx.empresa, lote, versao])
  const situacoesOk = !!cfg.dados?.situacao_agrupado_id && !!cfg.dados?.situacao_consolidado_id

  async function rodar(rotulo: string, fn: () => Promise<string | void>) {
    setAviso(null); setOcupado(rotulo)
    try { const m = await fn(); if (m) setAviso(m) } catch (e) { setAviso((e as Error).message) } finally { setOcupado(null); atualizar() }
  }
  const simular = (todos: boolean) => rodar('simular', async () => {
    const r = await api.simular(ctx.empresa, todos ? null : [...marcados], per)
    if (!r.lote) return 'Nenhum cliente com mais de um pedido nos selecionados.'
    setLote(r.lote); setMarcados(new Set()); setVista('simulacoes')
    return `Simulação criada: ${r.clientes} cliente(s), ${r.pedidos} pedido(s). Nada foi gravado no Bling. Agora clique em "1. Conferir no Bling".`
  })
  // a Edge Function processa poucos clientes por chamada; repete até acabar
  const processar = (rotulo: 'conferir' | 'gravar') => rodar(rotulo, async () => {
    if (!lote) return
    const alvos = lista.filter((x) => rotulo === 'conferir' ? x.estado === 'simulado' : ['aprovado', 'criado'].includes(x.estado))
      .map((x) => ({ id: x.id, contato: x.contato ?? String(x.contato_bling_id), n: (x.origens ?? []).filter((o) => o.estado !== 'descartado').length || 1 }))
    const p0 = await api.progresso(ctx.empresa, lote)
    setAndamento({ acao: rotulo, alvos, inicioDb: p0.agora, inicioMs: Date.now(), ativo: true, falha: null, dados: p0 })
    const total: Record<string, number> = {}
    try {
      for (let i = 0; i < 400; i++) {
        const r = await api.processar(ctx.empresa, lote)
        for (const [k, v] of Object.entries(r.resultado)) total[k] = (total[k] ?? 0) + v
        atualizar()
        if (!r.restam || Object.keys(r.resultado).length === 0) break
      }
    } catch (e) {
      setAndamento((a) => a && { ...a, falha: (e as Error).message })
      throw e
    } finally {
      const fim = await api.progresso(ctx.empresa, lote).catch(() => null)
      setAndamento((a) => a && { ...a, ativo: false, dados: fim ?? a.dados })
    }
    return 'Resultado: ' + (Object.entries(total).map(([k, v]) => `${v} ${ESTADO_CONS[k as keyof typeof ESTADO_CONS] ?? k}`).join(', ') || 'nada a processar')
  })
  const aprovar = (ids: string[] | null, limite: number | null) => rodar('aprovar', async () => {
    if (!lote) return
    const n = await api.aprovar(ctx.empresa, lote, ids, limite)
    return n ? `${n} cliente(s) aprovado(s). Clique em "Gravar no Bling" para criar o(s) pedido(s).` : 'Nada para aprovar (só os já conferidos no Bling).'
  })

  const lista = itens.dados ?? []
  const emAndamento = (lotes.dados ?? []).reduce((t, l) => t + Object.entries(l.por_estado ?? {}).filter(([k]) => !['descartado', 'concluido'].includes(k)).reduce((a, [, v]) => a + v, 0), 0)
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
        <button className="sec" onClick={() => setVerCfg(true)}>Configurar situações</button>
        {!situacoesOk && <span className="mudo pequeno">Falta escolher <strong>e salvar</strong> as situações “Agrupado” e “Agrupado – a separar”: sem elas não dá para aprovar.</span>}
      </div>}
      {verCfg && cfg.dados && <ConfigSituacoes ctx={ctx} cfg={cfg.dados} onFechar={() => setVerCfg(false)} onSalvo={() => { setVerCfg(false); setAviso('Configuração salva.'); atualizar() }} />}

      <Abas<'fila' | 'simulacoes'> ativa={vista} onMudar={setVista} abas={[
        { id: 'fila', rotulo: 'Clientes para juntar', contagem: fila.dados?.length },
        { id: 'simulacoes', rotulo: 'Simulações e consolidados', contagem: emAndamento }]} />

      {vista === 'fila' && <>
      <h3>Clientes com mais de um pedido aguardando despacho</h3>
      <div className="acoes" style={{ margin: '6px 0', flexWrap: 'wrap', gap: 8 }} role="group" aria-label="Período dos pedidos">
        <span className="pequeno">Pedidos de</span>
        <input type="date" aria-label="Data inicial" value={per.de ?? ''} max={per.ate ?? undefined} onChange={(e) => setPeriodo({ de: e.target.value || null, ate: per.ate })} />
        <span className="pequeno">até</span>
        <input type="date" aria-label="Data final" value={per.ate ?? ''} min={per.de ?? undefined} onChange={(e) => setPeriodo({ de: per.de, ate: e.target.value || null })} />
        {ATALHOS.map((a) => { const v = a.per(); const ativo = v.de === per.de && v.ate === per.ate
          return <button key={a.rotulo} type="button" className={ativo ? '' : 'sec'} aria-pressed={ativo} onClick={() => { setPeriodo(v); setMarcados(new Set()) }}>{a.rotulo}</button> })}
        {periodoInvalido && <span className="erro pequeno">A data inicial é depois da final.</span>}
      </div>
      {fila.erro ? <div className="erro">{fila.erro}</div> : periodoInvalido ? null : !fila.dados ? <p className="mudo">Carregando…</p>
        : fila.dados.length === 0 ? <Vazio titulo="Nada para juntar" texto="Nenhum cliente com mais de um pedido sem nota nas situações configuradas, nesse período." />
        : <>
          <div className="acoes" style={{ margin: '6px 0' }}>
            {pode && <button disabled={!!ocupado || marcados.size === 0} onClick={() => simular(false)}>Simular selecionados ({marcados.size})</button>}
            {pode && <button className="sec" disabled={!!ocupado} onClick={() => simular(true)}>Simular todos ({fila.dados.length})</button>}
            <span className="mudo pequeno">{fila.dados.reduce((s, c) => s + c.pedidos, 0)} pedidos de {fila.dados.length} clientes entre {dataBr(per.de)} e {dataBr(per.ate)}</span>
          </div>
          <div className="tabela-rolagem"><table>
            <thead><tr><th /><th>Cliente</th><th>Pedidos</th><th>Peças</th><th>Total</th><th>Período</th><th /></tr></thead>
            <tbody>{fila.dados.map((c) => (
              <tr key={c.contato_bling_id}>
                <td><input type="checkbox" checked={marcados.has(c.contato_bling_id)} onChange={(e) => {
                  const s = new Set(marcados); if (e.target.checked) s.add(c.contato_bling_id); else s.delete(c.contato_bling_id); setMarcados(s) }} /></td>
                <td>{c.contato ?? c.contato_bling_id}{(c.vendedores > 1 || c.lojas > 1) && <div className="mudo pequeno">vendedores/lojas diferentes: fica o do primeiro pedido</div>}</td>
                <td>{c.pedidos}</td><td>{c.itens}</td><td>{brl(c.total)}</td><td>{dataBr(c.primeiro)} a {dataBr(c.ultimo)}</td>
                <td><button className="link" onClick={() => setAberto({ contato: c.contato_bling_id, nome: c.contato ?? String(c.contato_bling_id), consolidacao: null })}>ver pedidos</button></td>
              </tr>))}</tbody></table></div>
        </>}

      </>}

      {vista === 'simulacoes' && <>
      {(!lotes.dados || lotes.dados.length === 0) && <Vazio titulo="Nenhuma simulação" texto="Na aba “Clientes para juntar”, marque clientes e clique em Simular (ou use “Simular este cliente” no modal de pedidos)." />}
      {lote && <ol className="pequeno" style={{ display: 'flex', gap: 18, flexWrap: 'wrap', listStyle: 'none', padding: 0, margin: '6px 0' }}>
        <li><strong>{conta.simulado ?? 0}</strong> simulado(s) → conferir</li>
        <li><strong>{conta.conferido ?? 0}</strong> conferido(s) → aprovar</li>
        <li><strong>{(conta.aprovado ?? 0) + (conta.criado ?? 0)}</strong> aprovado(s) → gravar</li>
        <li><strong>{conta.concluido ?? 0}</strong> consolidado(s) no Bling</li>
        {conta.erro ? <li className="erro"><strong>{conta.erro}</strong> com problema</li> : null}
      </ol>}
      {lotes.dados && lotes.dados.length > 0 && <div className="acoes">
        <select value={lote ?? ''} onChange={(e) => setLote(e.target.value || null)}>
          {lotes.dados.map((l) => <option key={l.lote} value={l.lote}>{new Date(l.criado_em).toLocaleString('pt-BR')} · {l.clientes} cliente(s) · {l.pedidos} pedido(s)</option>)}
        </select>
        <span className="mudo pequeno">{Object.entries(conta).map(([k, v]) => `${v} ${ESTADO_CONS[k as keyof typeof ESTADO_CONS] ?? k}`).join(' · ')}</span>
        <span style={{ marginLeft: 'auto' }} role="group" aria-label="Visualização">
          <button type="button" className={modo === 'tabela' ? '' : 'sec'} aria-pressed={modo === 'tabela'} onClick={() => setModo('tabela')}>Tabela</button>
          <button type="button" className={modo === 'cards' ? '' : 'sec'} aria-pressed={modo === 'cards'} onClick={() => setModo('cards')} style={{ marginLeft: 4 }}>Cards</button>
        </span>
      </div>}
      {lote && <div className="acoes" style={{ margin: '8px 0' }}>
        {pode && <button disabled={!!ocupado || !conta.simulado} onClick={() => processar('conferir')} title="Relê os pedidos no Bling e confere totais. Não grava nada.">{ocupado === 'conferir' ? 'Conferindo…' : '1. Conferir no Bling'}</button>}
        {gestor && <button className="sec" disabled={!!ocupado || !conta.conferido || !situacoesOk} onClick={() => aprovar(null, 1)}>2. Aprovar piloto (1 cliente)</button>}
        {gestor && <button className="sec" disabled={!!ocupado || !conta.conferido || !situacoesOk} onClick={() => aprovar(null, null)}>2. Aprovar todos os conferidos</button>}
        {gestor && <button disabled={!!ocupado || !(conta.aprovado || conta.criado)} onClick={() => processar('gravar')} title="Cria o consolidado no Bling e põe os originais em Agrupado.">{ocupado === 'gravar' ? 'Gravando…' : '3. Gravar no Bling'}</button>}
        {pode && <button className="sec" disabled={!!ocupado} onClick={() => rodar('descartar', async () => { await api.descartar(ctx.empresa, lote); return 'Simulação descartada.' })}>Descartar</button>}
      </div>}
      {andamento && <BarraAndamento a={andamento} onFechar={() => setAndamento(null)} />}
      {itens.erro && <div className="erro">{itens.erro}</div>}
      {modo === 'tabela' && lista.some((x) => x.estado !== 'descartado') && <div className="tabela-rolagem"><table>
        <thead><tr><th>Cliente</th><th>Pedidos</th><th>Peças</th><th>Total</th><th>Status</th><th>Problemas</th><th>Pedido no Bling</th><th /></tr></thead>
        <tbody>{lista.filter((x) => x.estado !== 'descartado').map((x) => {
          const probs = x.erro ?? (x.diferencas?.problemas ?? []).join('; ')
          return <tr key={x.id} onClick={() => setAberto({ contato: x.contato_bling_id, nome: x.contato ?? String(x.contato_bling_id), consolidacao: x.id })} style={{ cursor: 'pointer' }} title="Clique para ver os pedidos">
            <td><strong>{x.contato ?? x.contato_bling_id}</strong></td>
            <td>{(x.origens ?? []).filter((o) => o.estado !== 'descartado').length}</td>
            <td>{x.itens_origem}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{brl(x.total_origem)}{x.total_novo != null && Math.abs(x.total_novo - x.total_origem) > 0.02 && <div className="erro pequeno">consolidado {brl(x.total_novo)}</div>}</td>
            <td><span className={`selo selo-${SELO[x.estado] ?? 'reservada'}`}>{ESTADO_CONS[x.estado]}</span></td>
            <td className="pequeno" style={{ maxWidth: 360 }}>{probs ? <span className="erro">{probs}</span> : (x.diferencas?.alertas ?? []).length ? <span className="mudo">{x.diferencas!.alertas!.length} aviso(s)</span> : <span className="mudo">—</span>}</td>
            <td>{x.pedido_novo_id ? <a href={linkBling(x.pedido_novo_id)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>#{x.pedido_novo_numero ?? x.pedido_novo_id}</a> : <span className="mudo">—</span>}</td>
            <td><button className="link" onClick={(e) => { e.stopPropagation(); setAberto({ contato: x.contato_bling_id, nome: x.contato ?? String(x.contato_bling_id), consolidacao: x.id }) }}>detalhar</button></td>
          </tr>
        })}</tbody></table></div>}
      {modo === 'cards' && <div className="lista-envios">{lista.filter((x) => x.estado !== 'descartado').map((x) => (
        <article key={x.id} className="painel envio">
          <div className="envio-topo">
            <strong>{x.contato ?? x.contato_bling_id}</strong>
            <span className={`selo selo-${SELO[x.estado] ?? 'reservada'}`}>{ESTADO_CONS[x.estado]}</span>
          </div>
          <div className="pequeno">{(x.origens ?? []).length} pedido(s) originais · {x.itens_origem} peça(s) · {brl(x.total_origem)}
            {x.total_novo != null && <> → consolidado {x.itens_novo} peça(s) · {brl(x.total_novo)}{Math.abs((x.total_novo ?? 0) - x.total_origem) > 0.02 && <strong> (não bate)</strong>}</>}</div>
          <div className="mudo pequeno">Vendedor {x.vendedor_id ?? '—'} · Loja {x.loja_id || 'sem loja'}</div>
          {x.pedido_novo_id && <div className="pequeno">Pedido consolidado: <a href={linkBling(x.pedido_novo_id)} target="_blank" rel="noopener noreferrer">#{x.pedido_novo_numero ?? x.pedido_novo_id}</a></div>}
          <div className="pequeno" style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: '2px 8px', maxHeight: 72, overflow: 'auto' }}>{(x.origens ?? []).filter((o) => o.estado !== 'descartado').map((o) => (
            <span key={o.bling_id} title={o.erro ?? ''}>
              <a href={linkBling(o.bling_id)} target="_blank" rel="noopener noreferrer">#{o.numero}</a>{o.estado === 'agrupado' ? ' ✓' : o.estado === 'erro' ? ' ⚠' : ''}{o.estornado ? ' ↺' : ''}
            </span>))}</div>
          <div><button className="link pequeno" onClick={() => setAberto({ contato: x.contato_bling_id, nome: x.contato ?? String(x.contato_bling_id), consolidacao: x.id })}>ver pedidos, itens e observações</button></div>
          {x.erro && <div className="erro pequeno">{x.erro}</div>}
          {(x.diferencas?.alertas ?? []).length > 0 && <ul className="pequeno mudo">{x.diferencas!.alertas!.map((a) => <li key={a}>{a}</li>)}</ul>}
          {x.itens_previstos && <details className="pequeno"><summary>Itens do consolidado ({x.itens_previstos.length})</summary>
            <ul>{x.itens_previstos.map((i, k) => <li key={k}>{i.codigo} · {i.descricao} · {i.quantidade} × {brl(i.valor)}{i.desconto ? ` (−${i.desconto}%)` : ''}</li>)}</ul></details>}
          {gestor && x.estado === 'conferido' && situacoesOk && <div className="acoes"><button className="sec" disabled={!!ocupado} onClick={() => aprovar([x.id], null)}>Aprovar este cliente</button></div>}
          {x.retomar && <div className="pequeno">A gravação parou no meio: há pedido em “Agrupado” e/ou com estoque estornado (↺). O backup está guardado; retome para terminar ou desfazer.</div>}
          {gestor && x.retomar && situacoesOk && <div className="acoes"><button className="sec" disabled={!!ocupado} onClick={() => aprovar([x.id], null)}>Retomar gravação</button></div>}
        </article>))}</div>}
      </>}
      {aberto && <PedidosModal ctx={ctx} contato={aberto.contato} nome={aberto.nome} consolidacao={aberto.consolidacao} periodo={per} onFechar={() => setAberto(null)}
        cons={aberto.consolidacao ? lista.find((x) => x.id === aberto.consolidacao) ?? null : null} pode={pode} podeAprovar={gestor && situacoesOk}
        onMudou={atualizar} onAvisar={setAviso} onAprovar={(id) => { setAberto(null); aprovar([id], null) }}
        onSimular={pode && !aberto.consolidacao ? () => { const c = aberto.contato; setAberto(null); rodar('simular', async () => {
          const r = await api.simular(ctx.empresa, [c], per)
          if (!r.lote) return 'Esse cliente não tem mais de um pedido aguardando despacho.'
          setLote(r.lote); setVista('simulacoes'); return `Simulação criada: ${r.pedidos} pedido(s). Agora clique em "1. Conferir no Bling".`
        }) } : undefined} />}
    </div>
  )
}

const duracao = (s: number) => s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`

function BarraAndamento({ a, onFechar }: { a: Andamento; onFechar: () => void }) {
  const itens = new Map((a.dados?.itens ?? []).map((i) => [i.id, i]))
  const agoraDb = a.dados ? Date.parse(a.dados.agora) : Date.now()
  const desde = Date.parse(a.inicioDb) - 2000
  // peso de cada cliente ≈ chamadas ao Bling (conferir: 1 por pedido; gravar: ~2 por pedido)
  const peso = (n: number) => a.acao === 'conferir' ? n : 2 * n + 4
  let feito = 0; let total = 0
  let atual: { contato: string; feito: number; total: number; em: number } | null = null
  const terminados: { contato: string; estado: string; erro: string | null }[] = []
  for (const alvo of a.alvos) {
    const i = itens.get(alvo.id); const w = peso(alvo.n); total += w
    if (!i) continue
    const acabou = a.acao === 'conferir' ? i.estado !== 'simulado' : !['aprovado', 'criado'].includes(i.estado)
    if (acabou) { feito += w; terminados.push({ contato: i.contato, estado: i.estado, erro: i.erro }); continue }
    if (i.etapa === a.acao && i.inicio && Date.parse(i.inicio) >= desde && i.total) {
      feito += w * Math.min(1, (i.feito ?? 0) / i.total)
      const em = i.em ? Date.parse(i.em) : agoraDb
      if (!atual || em > atual.em) atual = { contato: i.contato, feito: i.feito ?? 0, total: i.total, em }
    }
  }
  const parado = atual ? Math.max(0, (agoraDb - atual.em) / 1000) : 0
  const pct = total ? Math.min(100, (feito / total) * 100) : 0
  const passou = (Date.now() - a.inicioMs) / 1000
  const resta = pct > 2 && pct < 100 ? passou * (100 - pct) / pct : null
  const comErro = terminados.filter((t) => t.estado === 'erro')
  const ok = terminados.length - comErro.length
  const naoFeitos = a.alvos.length - terminados.length
  const verbo = a.acao === 'conferir' ? 'Conferindo' : 'Gravando'
  const cor = a.falha ? '#c0392b' : comErro.length ? '#d68910' : 'var(--destaque, #c9a227)'
  return (
    <div className="painel" role="status" aria-live="polite" style={{ padding: 12, margin: '8px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <strong>{a.ativo ? `${verbo} no Bling…` : a.falha ? 'Parou com erro' : a.acao === 'conferir' ? 'Conferência terminada' : 'Gravação terminada'}</strong>
        <span className="pequeno">
          {terminados.length} de {a.alvos.length} cliente(s) · {Math.round(pct)}%
          {a.ativo && <> · {resta != null ? `faltam ~${duracao(resta)}` : 'calculando o tempo…'} · {duracao(passou)} decorrido(s)</>}
          {!a.ativo && <> · levou {duracao(passou)} <button type="button" className="link" onClick={onFechar}>fechar</button></>}
        </span>
      </div>
      <div style={{ height: 10, borderRadius: 5, background: 'var(--borda, #ddd)', overflow: 'hidden', margin: '8px 0' }}
        role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div style={{ width: `${pct}%`, height: '100%', background: cor, transition: 'width .6s ease' }} />
      </div>
      {a.ativo && atual && <div className="pequeno">
        {atual.contato}: {a.acao === 'conferir' ? `pedido ${atual.feito} de ${atual.total}` : `passo ${atual.feito} de ${atual.total}`}
        {parado > 30 && <span className="mudo"> · sem resposta do Bling há {duracao(parado)} (pode ser o limite de requisições; continua sozinho)</span>}
      </div>}
      {a.ativo && !atual && <div className="pequeno mudo">Iniciando…</div>}
      {a.falha && <div className="erro pequeno">{a.falha}. O que já foi {a.acao === 'conferir' ? 'conferido' : 'gravado'} ficou salvo: clique no botão de novo para continuar de onde parou.</div>}
      {!a.ativo && !a.falha && <div className="pequeno">{ok} cliente(s) {a.acao === 'conferir' ? 'conferido(s)' : 'consolidado(s)'}{comErro.length ? `, ${comErro.length} com problema` : ''}{naoFeitos > 0 ? `, ${naoFeitos} não processado(s)` : ''}.</div>}
      {comErro.length > 0 && <ul className="pequeno erro" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
        {comErro.slice(0, 8).map((t) => <li key={t.contato}><strong>{t.contato}</strong>: {t.erro ?? 'com problema'}</li>)}
        {comErro.length > 8 && <li>… e mais {comErro.length - 8}</li>}</ul>}
    </div>
  )
}

// nomes das situações do Bling (lidos uma vez por sessão; sem a função publicada, mostra o número)
let cacheSituacoes: Promise<Record<number, string>> | null = null
function useSituacoes(empresa: string) {
  const [m, setM] = useState<Record<number, string>>({ 9: 'Atendido', 6: 'Em aberto', 15: 'Em andamento' })
  useEffect(() => {
    cacheSituacoes ??= api.situacoes(empresa).then((r) => Object.fromEntries(r.situacoes.map((s) => [Number(s.id), s.nome]))).catch(() => ({}))
    cacheSituacoes.then((x) => setM((a) => ({ ...a, ...x })))
  }, [empresa])
  return m
}

function PedidosModal({ ctx, contato, nome, consolidacao, periodo, onFechar, onSimular, cons = null, pode = false, podeAprovar = false, onMudou, onAvisar, onAprovar }: {
  ctx: Contexto; contato: number; nome: string; consolidacao: string | null; periodo: Periodo; onFechar: () => void; onSimular?: () => void
  cons?: Consolidacao | null; pode?: boolean; podeAprovar?: boolean; onMudou?: () => void; onAvisar?: (m: string) => void; onAprovar?: (id: string) => void
}) {
  const [versao, setVersao] = useState(0)
  const ped = useCarregar(() => api.pedidosCliente(ctx.empresa, contato, consolidacao, periodo), [ctx.empresa, contato, consolidacao, versao, periodo.de, periodo.ate])
  const sit = useSituacoes(ctx.empresa)
  const [busca, setBusca] = useState('')
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const editavel = !!cons && pode && ['simulado', 'conferido', 'erro'].includes(cons.estado) && !cons.pedido_novo_id
  const todos = ped.dados ?? []
  const comProblema = todos.filter((p) => p.problema || p.tem_nota)
  const lista: PedidoDetalhe[] = todos.filter((p) => {
    if (!busca.trim()) return true
    const q = busca.trim().toLowerCase()
    return String(p.numero).includes(q) || (p.observacoes ?? '').toLowerCase().includes(q)
      || (p.itens ?? []).some((i) => `${i.codigo ?? ''} ${i.descricao ?? ''}`.toLowerCase().includes(q))
  })
  const pecas = lista.reduce((s, p) => s + (p.itens ?? []).reduce((t, i) => t + Number(i.quantidade ?? 0), 0), 0)
  const total = lista.reduce((s, p) => s + Number(p.total ?? 0), 0)

  async function tirar(ids: number[] | null) {
    if (!cons) return
    setErro(null); setOcupado(true)
    try {
      const r = await api.removerOrigens(ctx.empresa, cons.id, ids)
      setSel(new Set()); setVersao((v) => v + 1); onMudou?.()
      const m = r.descartada ? `${r.tirados} pedido(s) retirado(s). Sobrou menos de 2 pedidos, então a simulação foi descartada.`
        : `${r.tirados} pedido(s) retirado(s). Ficaram ${r.restam}. A simulação voltou para “Simulado”: clique em “1. Conferir no Bling” de novo.`
      onAvisar?.(m)
      if (r.descartada) onFechar()
    } catch (e) { setErro((e as Error).message) } finally { setOcupado(false) }
  }

  return (
    <Modal titulo={`Pedidos · ${nome}`} onFechar={onFechar} larga>
      {cons && <div className="pequeno" style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginBottom: 8 }}>
        <span className={`selo selo-${SELO[cons.estado] ?? 'reservada'}`}>{ESTADO_CONS[cons.estado]}</span>
        <span>{cons.itens_origem} peça(s) · {brl(cons.total_origem)}</span>
        {cons.total_novo != null && <span>consolidado {cons.itens_novo} peça(s) · {brl(cons.total_novo)}</span>}
        <span className="mudo">Vendedor {cons.vendedor_id ?? '—'} · Loja {cons.loja_id || 'sem loja'}</span>
        {cons.pedido_novo_id && <span>Pedido consolidado: <a href={linkBling(cons.pedido_novo_id)} target="_blank" rel="noopener noreferrer">#{cons.pedido_novo_numero ?? cons.pedido_novo_id}</a></span>}
      </div>}
      {cons?.erro && <div className="erro pequeno">{cons.erro}</div>}
      {erro && <div className="erro pequeno">{erro}</div>}
      {editavel && comProblema.length > 0 && <div className="aviso-caixa pequeno" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span><strong>{comProblema.length}</strong> pedido(s) com problema ({comProblema.map((p) => `#${p.numero}`).join(', ')}).</span>
        <button disabled={ocupado} onClick={() => tirar(null)}>Tirar os com problema e simular de novo</button>
      </div>}
      {(cons?.diferencas?.alertas ?? []).length > 0 && <details className="pequeno mudo" style={{ marginBottom: 6 }}><summary>{cons!.diferencas!.alertas!.length} aviso(s) da conferência</summary>
        <ul>{cons!.diferencas!.alertas!.map((a) => <li key={a}>{a}</li>)}</ul></details>}
      <div className="acoes" style={{ marginBottom: 8 }}>
        <input type="search" placeholder="Buscar por nº, código, peça ou observação" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ flex: 1, minWidth: 260 }} />
        <span className="mudo pequeno">{lista.length} pedido(s) · {pecas} peça(s) · {brl(total)}</span>
        {editavel && <button className="sec" disabled={ocupado || sel.size === 0} onClick={() => tirar([...sel])}>Tirar selecionados ({sel.size})</button>}
        {cons && podeAprovar && cons.estado === 'conferido' && onAprovar && <button onClick={() => onAprovar(cons.id)}>Aprovar este cliente</button>}
        {onSimular && <button onClick={onSimular}>Simular este cliente</button>}
      </div>
      {ped.erro ? <div className="erro">{ped.erro}</div> : !ped.dados ? <p className="mudo">Carregando…</p>
        : lista.length === 0 ? <Vazio titulo="Nenhum pedido" texto="Nada encontrado para este cliente." />
        : <div className="tabela-rolagem" style={{ maxHeight: '60vh' }}><table>
            <thead><tr>{editavel && <th />}<th>Pedido</th><th>Data</th><th>Situação</th><th>Código</th><th>Peça</th><th>Tam.</th><th style={{ textAlign: 'right' }}>Valor</th><th>Observação</th></tr></thead>
            <tbody>{lista.flatMap((p) => {
              const itens = p.itens?.length ? p.itens : [null]
              const prob = p.problema ?? (p.tem_nota ? 'já tem nota' : null)
              return itens.map((i, k) => (
                <tr key={`${p.bling_id}-${k}`} style={{ ...(k === 0 ? { borderTop: '2px solid var(--borda, #ddd)' } : {}), ...(prob ? { background: 'rgba(220, 60, 60, .08)' } : {}) }}>
                  {k === 0 && <>
                    {editavel && <td rowSpan={itens.length}><input type="checkbox" aria-label={`Selecionar #${p.numero}`} checked={sel.has(p.bling_id)}
                      onChange={(e) => setSel((s0) => { const n = new Set(s0); if (e.target.checked) n.add(p.bling_id); else n.delete(p.bling_id); return n })} /></td>}
                    <td rowSpan={itens.length}><a href={linkBling(p.bling_id)} target="_blank" rel="noopener noreferrer">#{p.numero}</a>
                      {prob && <div className="erro pequeno">{prob}</div>}
                      {p.origem_estado === 'agrupado' && <div className="mudo pequeno">agrupado ✓</div>}</td>
                    <td rowSpan={itens.length}>{dataBr(p.data)}</td>
                    <td rowSpan={itens.length} className="pequeno">{sit[p.situacao_id] ?? p.situacao_id}</td>
                  </>}
                  <td className="pequeno">{i?.codigo ?? '—'}</td>
                  <td>{i ? i.descricao?.replace(/\s*tam:\s*\S+\s*$/i, '') : <span className="mudo">itens ainda não lidos do Bling</span>}{i && Number(i.quantidade) !== 1 && <span className="mudo"> × {i.quantidade}</span>}</td>
                  <td>{i?.tamanho ?? '—'}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{i ? brl(Number(i.valor_total)) : brl(p.total)}{i && Number(i.desconto) > 0 && <div className="mudo pequeno">−{i.desconto}%</div>}</td>
                  {k === 0 && <td rowSpan={itens.length} className="pequeno" style={{ whiteSpace: 'pre-line', minWidth: 140 }}>{p.observacoes ?? <span className="mudo">—</span>}</td>}
                </tr>))
            })}</tbody></table></div>}
    </Modal>
  )
}

// agrupa situações repetitivas ("LIVE CAIXA 1..45", "PRATELEIRA 1..13") para não virar uma parede de caixas
function grupoDe(nome: string) { const m = nome.trim().match(/^(.*?)\s*\d+$/); return m && m[1] ? m[1].toUpperCase() : null }

function ConfigSituacoes({ ctx, cfg, onSalvo, onFechar }: { ctx: Contexto; cfg: CfgConsolidacao; onSalvo: () => void; onFechar: () => void }) {
  const [sits, setSits] = useState<SituacaoBling[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [origem, setOrigem] = useState<number[]>(cfg.situacoes_origem.map(Number))
  const [agrupado, setAgrupado] = useState<string>(cfg.situacao_agrupado_id ? String(cfg.situacao_agrupado_id) : '')
  const [consolidado, setConsolidado] = useState<string>(cfg.situacao_consolidado_id ? String(cfg.situacao_consolidado_id) : '')
  const [dias, setDias] = useState(cfg.dias)
  const [busca, setBusca] = useState('')
  const [abertos, setAbertos] = useState<Set<string>>(new Set())
  const [salvando, setSalvando] = useState(false)
  useEffect(() => { api.situacoes(ctx.empresa).then((r) => setSits(r.situacoes)).catch((e) => setErro((e as Error).message)) }, [ctx.empresa])
  const nome = (id: number) => sits?.find((s) => Number(s.id) === Number(id))?.nome ?? String(id)
  const alterado = String(cfg.situacao_agrupado_id ?? '') !== agrupado || String(cfg.situacao_consolidado_id ?? '') !== consolidado
    || dias !== cfg.dias || [...origem].sort().join() !== cfg.situacoes_origem.map(Number).sort().join()
  const alternar = (id: number, sim: boolean) => setOrigem((o) => sim ? [...new Set([...o, id])] : o.filter((x) => x !== id))

  // situações escolhidas como "Agrupado" não podem contar como aguardando despacho
  const candidatas = (sits ?? []).filter((s) => String(s.id) !== agrupado && String(s.id) !== consolidado)
  const q = busca.trim().toLowerCase()
  const filtradas = candidatas.filter((s) => !q || s.nome.toLowerCase().includes(q) || String(s.id).includes(q))
  const contagem = new Map<string, number>()
  for (const s of candidatas) { const g = grupoDe(s.nome); if (g) contagem.set(g, (contagem.get(g) ?? 0) + 1) }
  const blocos: { grupo: string | null; itens: SituacaoBling[] }[] = []
  for (const s of filtradas) {
    const g = grupoDe(s.nome)
    const chave = g && (contagem.get(g) ?? 0) >= 3 ? g : null
    const b = chave ? blocos.find((x) => x.grupo === chave) : undefined
    if (b) b.itens.push(s); else blocos.push({ grupo: chave, itens: [s] })
  }

  async function salvar() {
    setErro(null)
    if (!agrupado || !consolidado) { setErro('Escolha as duas situações.'); return }
    if (agrupado === consolidado) { setErro('As duas situações precisam ser diferentes.'); return }
    if (origem.length === 0) { setErro('Marque pelo menos uma situação de "aguardando despacho".'); return }
    setSalvando(true)
    try {
      await api.salvarCfg(ctx.empresa, { situacoes_origem: origem.filter((x) => String(x) !== agrupado && String(x) !== consolidado), dias,
        situacao_agrupado_id: Number(agrupado), situacao_consolidado_id: Number(consolidado) })
      onSalvo()
    } catch (e) { setErro((e as Error).message) } finally { setSalvando(false) }
  }
  const opcoes = (sits ?? []).map((s) => <option key={s.id} value={s.id}>{s.nome} ({s.id})</option>)

  return (
    <Modal titulo="Configurar a consolidação" onFechar={onFechar} larga>
      {erro && <div className="erro">{erro}</div>}
      {!sits && !erro && <p className="mudo">Lendo as situações no Bling…</p>}
      <h4 style={{ margin: '4px 0' }}>1. Situações novas</h4>
      <p className="pequeno mudo" style={{ marginTop: 0 }}>“Agrupado” vai nos pedidos originais (não gera nota nem entra na separação). “Agrupado – a separar” vai no consolidado (precisa aparecer na separação/checkout).</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        <label className="pequeno">Originais (“Agrupado”)<select value={agrupado} onChange={(e) => { setAgrupado(e.target.value); alternar(Number(e.target.value), false) }} style={{ width: '100%' }}><option value="">— escolha —</option>{opcoes}</select></label>
        <label className="pequeno">Consolidado (“Agrupado – a separar”)<select value={consolidado} onChange={(e) => { setConsolidado(e.target.value); alternar(Number(e.target.value), false) }} style={{ width: '100%' }}><option value="">— escolha —</option>{opcoes}</select></label>
      </div>

      <h4 style={{ margin: '14px 0 4px' }}>2. O que conta como “aguardando despacho” <span className="mudo pequeno">({origem.length} marcada{origem.length === 1 ? '' : 's'})</span></h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {origem.length === 0 && <span className="mudo pequeno">Nenhuma marcada.</span>}
        {origem.map((id) => <span key={id} className="selo selo-disponivel" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {nome(id)}<button type="button" className="link" aria-label={`Remover ${nome(id)}`} onClick={() => alternar(id, false)}>×</button></span>)}
      </div>
      <input type="search" placeholder="Buscar situação" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
      <div style={{ maxHeight: '38vh', overflow: 'auto', border: '1px solid var(--borda, #ddd)', borderRadius: 8, padding: 8 }}>
        {blocos.map((b) => b.grupo === null
          ? <div key={b.itens[0].id} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '2px 12px' }}>
              {b.itens.map((s) => <Caixa key={s.id} s={s} marcada={origem.includes(Number(s.id))} onMudar={alternar} />)}</div>
          : (() => {
              const marcadas = b.itens.filter((s) => origem.includes(Number(s.id))).length
              const aberto = abertos.has(b.grupo!) || !!q
              return <div key={b.grupo} style={{ margin: '6px 0' }}>
                <div className="acoes" style={{ gap: 8 }}>
                  <button type="button" className="link" onClick={() => setAbertos((a) => { const n = new Set(a); if (n.has(b.grupo!)) n.delete(b.grupo!); else n.add(b.grupo!); return n })}>
                    {aberto ? '▾' : '▸'} {b.grupo} ({b.itens.length}){marcadas ? ` · ${marcadas} marcada(s)` : ''}</button>
                  <button type="button" className="link pequeno" onClick={() => b.itens.forEach((s) => alternar(Number(s.id), true))}>marcar todas</button>
                  <button type="button" className="link pequeno" onClick={() => b.itens.forEach((s) => alternar(Number(s.id), false))}>desmarcar</button>
                </div>
                {aberto && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '2px 12px', paddingLeft: 16 }}>
                  {b.itens.map((s) => <Caixa key={s.id} s={s} marcada={origem.includes(Number(s.id))} onMudar={alternar} />)}</div>}
              </div>
            })())}
        {sits && filtradas.length === 0 && <p className="mudo pequeno">Nenhuma situação com “{busca}”.</p>}
      </div>

      <div className="acoes" style={{ marginTop: 12, justifyContent: 'space-between' }}>
        <label className="pequeno">Período padrão da lista: últimos <input type="number" min={1} max={365} value={dias} onChange={(e) => setDias(Number(e.target.value) || 30)} style={{ width: 70 }} /> dias</label>
        <div className="acoes">
          {alterado && <span className="mudo pequeno">Alterações não salvas</span>}
          <button type="button" className="sec" onClick={onFechar}>Cancelar</button>
          <button type="button" disabled={salvando || !alterado} onClick={salvar}>{salvando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </div>
    </Modal>
  )
}

function Caixa({ s, marcada, onMudar }: { s: SituacaoBling; marcada: boolean; onMudar: (id: number, sim: boolean) => void }) {
  return <label className="pequeno" style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' }}>
    <input type="checkbox" checked={marcada} onChange={(e) => onMudar(Number(s.id), e.target.checked)} /> {s.nome}</label>
}
