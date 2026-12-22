import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useEstadoTela } from '../abas'
import type { Contexto } from '../App'
import { codigoLido } from '../codigoEtiqueta'
import { apiParceiros, type EnderecoParceiro, type ParceiroLinha } from '../api'
import { brl, hora } from '../apiVendas'
import {
  apiPedidos, CANAIS, ESTADO_ITEM, FINANCEIRO, rotuloCanal, STATUS,
  type FiltroPedidos, type PecaParaPedido, type PedidoDetalhe, type SituacaoFinanceira, type StatusPedido,
} from '../apiPedidos'
import { Abas, Busca, Campo, Modal, useCarregar, Vazio, Titulo } from '../ui'

// Pedidos (0100): o pedido nasce na reserva da peça, em qualquer canal, e o status muda sozinho conforme as rotinas
// do CRM (cobrança, pagamento, Expedição). Aqui a equipe acompanha e faz o pedido manual (WhatsApp, loja, telefone).
type Aba = '' | StatusPedido
const ABAS: Aba[] = ['', 'pre_pedido', 'confirmado', 'em_separacao', 'enviado', 'entregue', 'nao_concluido', 'cancelado']
const vazio: FiltroPedidos = { status: '', financeiro: '', busca: '', de: '', ate: '' }
const podeVender = (c: Contexto) => c.papeis.some((p) => ['superadmin', 'admin', 'gestor', 'suporte', 'apresentadora'].includes(p))
const podeReceber = (c: Contexto) => c.papeis.some((p) => ['superadmin', 'admin', 'gestor', 'suporte', 'financeiro'].includes(p))

function vence(iso: string | null) {
  if (!iso) return null
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000)
  if (min <= 0) return <span className="erro-texto">vencida</span>
  const txt = min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : hora(iso)
  return <span className={min < 60 ? 'aviso-texto' : 'mudo'}>{txt}</span>
}
const SeloStatus = ({ s }: { s: StatusPedido }) => <span className={`selo selo-${STATUS[s].selo}`} title={STATUS[s].dica}>{STATUS[s].rotulo}</span>
const SeloFin = ({ s }: { s: SituacaoFinanceira }) => <span className={`selo selo-${FINANCEIRO[s].selo}`}>{FINANCEIRO[s].rotulo}</span>

export default function Pedidos({ ctx, abrir }: { ctx: Contexto; abrir?: (aba: string, q?: string) => void }) {
  const [f, setF] = useEstadoTela<FiltroPedidos>('pedidos.filtro', vazio)
  const [aberto, setAberto] = useState<string | null>(null)
  const [novo, setNovo] = useState(false)
  const lista = useCarregar(() => apiPedidos.listar(ctx.empresa, f), [ctx.empresa, f.status, f.financeiro, f.busca, f.de, f.ate])
  const resumo = useCarregar(() => apiPedidos.resumo(ctx.empresa), [ctx.empresa])
  const atualizar = () => { lista.recarregar(); resumo.recarregar() }
  const r = resumo.dados

  return (
    <section>
      <div className="topo">
        <div><Titulo ajuda={<>O pedido nasce quando a peça é reservada (live, link, WhatsApp ou pedido manual) e muda de status sozinho: <strong>Pré-pedido</strong> (reservada, falta pagar), <strong>Confirmado</strong> (pago ou VIP dentro do limite), <strong>Em separação</strong> (entrou num envio), <strong>Enviado</strong> e <strong>Entregue</strong>. Se as reservas vencem sem pagamento, vira <strong>Não concluído</strong>. A situação financeira e a de cada peça aparecem separadas.</>}>Pedidos</Titulo></div>
        {podeVender(ctx) && <button onClick={() => setNovo(true)}>Novo pedido</button>}
      </div>
      <div className="resumo-faixa">
        <div className={(r?.status.pre_pedido ?? 0) > 0 ? 'v-alerta' : ''}><strong>{r ? r.status.pre_pedido ?? 0 : '—'}</strong><span>Pré-pedidos (a pagar)</span></div>
        <div className={(r?.vencendo_1h ?? 0) > 0 ? 'v-alerta' : ''}><strong>{r ? r.vencendo_1h : '—'}</strong><span>Reserva vence em 1 h</span></div>
        <div><strong>{r ? r.financeiro.a_receber_vip ?? 0 : '—'}</strong><span>VIP a receber</span></div>
        <div><strong>{r ? r.status.confirmado ?? 0 : '—'}</strong><span>Confirmados (a separar)</span></div>
        <div><strong>{r ? r.status.em_separacao ?? 0 : '—'}</strong><span>Em separação</span></div>
        <div><strong>{r ? r.status.enviado ?? 0 : '—'}</strong><span>Enviados</span></div>
      </div>
      <Abas<Aba> ativa={f.status as Aba} onMudar={(a) => setF({ ...f, status: a })}
        abas={ABAS.map((a) => ({ id: a, rotulo: a === '' ? 'Todos' : STATUS[a].rotulo, contagem: a && r?.status[a] !== undefined ? r.status[a] : undefined }))} />
      <div className="filtros">
        <Busca valor={f.busca} onMudar={(v) => setF({ ...f, busca: v })} placeholder="Cliente, número do pedido ou código da peça" />
        <select value={f.financeiro} onChange={(e) => setF({ ...f, financeiro: e.target.value })} aria-label="Situação financeira">
          <option value="">Financeiro: todos</option>
          {(Object.keys(FINANCEIRO) as SituacaoFinanceira[]).map((k) => <option key={k} value={k}>{FINANCEIRO[k].rotulo}</option>)}
        </select>
        <label className="pequeno">De <input type="date" value={f.de} onChange={(e) => setF({ ...f, de: e.target.value })} /></label>
        <label className="pequeno">Até <input type="date" value={f.ate} onChange={(e) => setF({ ...f, ate: e.target.value })} /></label>
        {(f.busca || f.financeiro || f.de || f.ate) && <button className="link" onClick={() => setF({ ...vazio, status: f.status })}>Limpar filtros</button>}
      </div>
      {lista.erro ? <div className="erro">{lista.erro}</div> : !lista.dados ? <p className="mudo">Carregando…</p>
        : lista.dados.length === 0 ? <Vazio titulo="Nenhum pedido" texto="Os pedidos aparecem aqui assim que uma peça é reservada para uma cliente." />
        : <div className="tabela-rolagem"><table>
            <thead><tr><th>Pedido</th><th>Data</th><th>Cliente</th><th>Canal</th><th>Peças</th><th>Valor</th><th>Status</th><th>Financeiro</th><th>Reserva vence</th><th>Envio</th></tr></thead>
            <tbody>{lista.dados.map((p) => (
              <tr key={p.id} className="clicavel" onClick={() => setAberto(p.id)}>
                <td><button className="link">{p.numero}</button></td>
                <td>{hora(p.criado_em)}</td>
                <td>{p.cliente ?? '—'}</td>
                <td>{rotuloCanal(p.canal)}</td>
                <td>{p.pecas}{p.liberadas > 0 && <span className="mudo pequeno"> (+{p.liberadas} liberada{p.liberadas > 1 ? 's' : ''})</span>}</td>
                <td>{brl(p.valor_itens + (p.frete ?? 0) - (p.desconto ?? 0))}</td>
                <td><SeloStatus s={p.status} /></td>
                <td><SeloFin s={p.situacao_financeira} /></td>
                <td>{vence(p.vence_em) ?? <span className="mudo">—</span>}</td>
                <td>{p.envio ? <span className="pequeno">#{p.envio.numero ?? '—'}{p.envio.rastreio ? ` · ${p.envio.rastreio}` : ''}</span> : <span className="mudo">—</span>}</td>
              </tr>))}</tbody></table></div>}
      {novo && <NovoPedido ctx={ctx} onFechar={() => setNovo(false)} onCriado={(id) => { setNovo(false); atualizar(); setAberto(id) }} />}
      {aberto && <DetalhePedido ctx={ctx} id={aberto} abrir={abrir} onFechar={() => { setAberto(null); atualizar() }} />}
    </section>
  )
}

// ------------------------------------------------------------------ escolher peça (bipe ou digitação do código)
function EscolherPeca({ ctx, onEscolher, ocupado }: { ctx: Contexto; onEscolher: (p: PecaParaPedido) => void; ocupado: boolean }) {
  const [texto, setTexto] = useState('')
  const [achados, setAchados] = useState<PecaParaPedido[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const campo = useRef<HTMLInputElement>(null)
  useEffect(() => { campo.current?.focus() }, [])
  const buscar = async (e?: FormEvent) => {
    e?.preventDefault(); setErro(null)
    const alvo = codigoLido(texto).trim()
    if (alvo.length < 2) return
    try {
      const r = await apiPedidos.buscarPecas(ctx.empresa, alvo)
      setAchados(r)
      // bipe do código exato com uma unidade livre: adiciona direto
      const exato = r.filter((p) => p.unidade_id && (p.unidade?.toUpperCase() === alvo.toUpperCase() || p.sku.toUpperCase() === alvo.toUpperCase()))
      if (exato.length === 1) { onEscolher(exato[0]); setTexto(''); setAchados(null) }
    } catch (x) { setErro((x as Error).message) }
  }
  return (
    <div>
      <form className="linha-form" onSubmit={buscar}>
        <input ref={campo} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Bipe ou digite o código do Bling, da unidade ou o nome da peça" aria-label="Código da peça" />
        <button type="submit" className="sec" disabled={ocupado}>Buscar</button>
      </form>
      {erro && <div className="erro">{erro}</div>}
      {achados && (achados.length === 0 ? <p className="mudo">Nenhuma peça encontrada com “{texto}”.</p>
        : <div className="tabela-rolagem"><table>
            <thead><tr><th>Código</th><th>Peça</th><th>Tamanho</th><th>Preço</th><th>Disponíveis</th><th /></tr></thead>
            <tbody>{achados.map((p) => (
              <tr key={p.variacao_id}>
                <td><code>{p.sku}</code></td><td>{p.peca}</td><td>{p.tamanho}</td><td>{brl(p.preco)}</td>
                <td>{p.disponiveis > 0 ? p.disponiveis : <span className="mudo">sem estoque no CRM</span>}</td>
                <td className="acoes-linha"><button disabled={!p.unidade_id || ocupado} onClick={() => { onEscolher(p); setTexto(''); setAchados(null); campo.current?.focus() }}>Adicionar</button></td>
              </tr>))}</tbody></table></div>)}
    </div>
  )
}

// ------------------------------------------------------------------ novo pedido: cliente, canal e a primeira peça
function NovoPedido({ ctx, onFechar, onCriado }: { ctx: Contexto; onFechar: () => void; onCriado: (id: string) => void }) {
  const [busca, setBusca] = useState('')
  const [clientes, setClientes] = useState<ParceiroLinha[] | null>(null)
  const [cliente, setCliente] = useState<ParceiroLinha | null>(null)
  const [canal, setCanal] = useState('whatsapp')
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  useEffect(() => {
    if (busca.trim().length < 2) { setClientes(null); return }
    const t = setTimeout(() => {
      apiParceiros.listar(ctx.empresa, { busca, papel: '', ativo: 'sim', tipo: '', minContatos: '', soRevisao: false }, 0, 15)
        .then(setClientes).catch((e: Error) => setErro(e.message))
    }, 300)
    return () => clearTimeout(t)
  }, [busca, ctx.empresa])
  const adicionar = async (p: PecaParaPedido) => {
    if (!cliente || !p.unidade_id) return
    setOcupado(true); setErro(null)
    try { const r = await apiPedidos.adicionar(ctx.empresa, cliente.id, canal, { unidade: p.unidade_id }); onCriado(r.pedido_id) }
    catch (e) { setErro((e as Error).message) } finally { setOcupado(false) }
  }
  return (
    <Modal titulo="Novo pedido" onFechar={onFechar} larga>
      <p className="mudo pequeno">A peça fica reservada para a cliente na hora (some dos outros canais) e o pedido nasce como <strong>Pré-pedido</strong>. Se a cliente já tem um pedido em aberto, a peça entra nele.</p>
      {!cliente ? <>
        <Campo rotulo="Cliente"><input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, @, telefone ou CPF" autoFocus /></Campo>
        {clientes && (clientes.length === 0 ? <p className="mudo">Nenhuma cliente encontrada. Cadastre em Cadastros › Parceiros.</p>
          : <ul className="lista-escolha">{clientes.map((c) => <li key={c.id}><button className="link" onClick={() => setCliente(c)}>{c.nome}</button>{c.identificadores?.length ? <span className="mudo pequeno"> · {c.identificadores.slice(0, 2).join(' · ')}</span> : null}</li>)}</ul>)}
      </> : <>
        <div className="linha-form"><strong>{cliente.nome}</strong><button className="link" onClick={() => setCliente(null)}>trocar</button>
          <label className="pequeno">Canal <select value={canal} onChange={(e) => setCanal(e.target.value)}>{CANAIS.filter((c) => c.valor !== 'live' && c.valor !== 'link').map((c) => <option key={c.valor} value={c.valor}>{c.rotulo}</option>)}</select></label>
        </div>
        <EscolherPeca ctx={ctx} onEscolher={adicionar} ocupado={ocupado} />
      </>}
      {erro && <div className="erro">{erro}</div>}
    </Modal>
  )
}

// ------------------------------------------------------------------ detalhe do pedido
function DetalhePedido({ ctx, id, abrir, onFechar }: { ctx: Contexto; id: string; abrir?: (aba: string, q?: string) => void; onFechar: () => void }) {
  const d = useCarregar(() => apiPedidos.obter(ctx.empresa, id), [ctx.empresa, id])
  const [acao, setAcao] = useState<null | 'cobrar' | 'pagar' | 'cancelar' | 'endereco' | 'peca'>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const p = d.dados
  const rodar = async (fn: () => Promise<unknown>, msg: string) => {
    setOcupado(true); setErro(null); setOk(null)
    try { await fn(); setOk(msg); setAcao(null); d.recarregar() } catch (e) { setErro((e as Error).message) } finally { setOcupado(false) }
  }
  const aberto = p && (p.status === 'pre_pedido' || p.status === 'confirmado')
  const reservadas = p?.itens.filter((i) => i.estado === 'reservado' || i.estado === 'reservado_vip') ?? []
  const semCobranca = p?.itens.filter((i) => (i.estado === 'reservado' || i.estado === 'reservado_vip') && !i.cobranca_aberta) ?? []
  return (
    <Modal titulo={p ? `Pedido ${p.numero}` : 'Pedido'} onFechar={onFechar} larga>
      {d.erro ? <div className="erro">{d.erro}</div> : !p ? <p className="mudo">Carregando…</p> : <>
        <div className="linha-form" style={{ flexWrap: 'wrap', gap: 8 }}>
          <SeloStatus s={p.status} /><SeloFin s={p.situacao_financeira} />
          <span className="mudo pequeno">{rotuloCanal(p.canal)} · criado {hora(p.criado_em)} · status desde {hora(p.status_em)}</span>
        </div>
        <p className="pequeno" style={{ marginTop: 4 }}>{STATUS[p.status].dica}</p>
        <div className="grade-2">
          <div><strong>Cliente</strong><div>{p.cliente ? <button className="link" onClick={() => abrir?.('parceiros', p.cliente?.nome)}>{p.cliente.nome}</button> : '—'}
            {p.cliente?.vip && <span className="selo selo-reservada" style={{ marginLeft: 6 }}>VIP</span>}</div></div>
          <div><strong>Entrega</strong><div className="pequeno">{p.endereco ? `${p.endereco.logradouro}, ${p.endereco.numero}${p.endereco.complemento ? ' ' + p.endereco.complemento : ''} · ${p.endereco.bairro ?? ''} · ${p.endereco.municipio}/${p.endereco.uf} · ${p.endereco.cep}` : <span className="mudo">sem endereço</span>}
            {aberto && podeVender(ctx) && <> <button className="link" onClick={() => setAcao('endereco')}>{p.endereco ? 'trocar' : 'definir'}</button></>}</div></div>
        </div>

        <h3>Peças</h3>
        <div className="tabela-rolagem"><table>
          <thead><tr><th>Código</th><th>Peça</th><th>Valor</th><th>Situação</th><th>Vence</th><th>Origem</th><th /></tr></thead>
          <tbody>{p.itens.map((i) => (
            <tr key={i.id} className={i.estado === 'liberado' ? 'mudo' : ''}>
              <td><code>{i.unidade}</code>{i.sku && i.sku !== i.unidade && <div className="mudo pequeno">{i.sku}</div>}</td>
              <td>{i.descricao}</td><td>{brl(i.valor)}</td>
              <td><span className={`selo selo-${ESTADO_ITEM[i.estado].selo}`}>{ESTADO_ITEM[i.estado].rotulo}</span>
                {i.motivo_liberacao && <div className="mudo pequeno">{i.motivo_liberacao}</div>}</td>
              <td>{vence(i.expira_em) ?? '—'}</td>
              <td className="pequeno">{rotuloCanal(i.canal)}{i.oferta_tipo === 'live' && i.oferta ? ` · ${i.oferta}` : ''}</td>
              <td className="acoes-linha">{(i.estado === 'reservado' || i.estado === 'reservado_vip') && podeVender(ctx) &&
                <button className="link" disabled={ocupado} onClick={() => { const m = window.prompt('Motivo para tirar a peça do pedido (ela volta para a venda ou vai para a próxima da fila):'); if (m) void rodar(() => apiPedidos.removerItem(ctx.empresa, i.id, m), 'Peça retirada do pedido.') }}>Tirar</button>}</td>
            </tr>))}</tbody></table></div>
        <div className="envio-valores">Peças {brl(p.valor_itens)} · Frete {brl(p.frete)} · Desconto {brl(p.desconto)} · <strong>Total {brl(p.valor_itens + p.frete - p.desconto)}</strong></div>

        {p.cobrancas.length > 0 && <><h3>Cobranças</h3>
          <ul className="pequeno">{p.cobrancas.map((c) => <li key={c.id}>{c.tipo === 'frete' ? 'Frete' : 'Peças'} · {brl(c.valor_total)} · {c.estado}{c.expira_em && c.estado === 'aberta' ? ` · vence ${hora(c.expira_em)}` : ''}{c.link_url && <> · <a href={c.link_url} target="_blank" rel="noopener noreferrer">link</a></>}</li>)}</ul></>}
        {p.envio && <p className="pequeno"><strong>Envio</strong> #{p.envio.numero ?? '—'} · {p.envio.estado}{p.envio.rastreio ? ` · ${p.envio.rastreio}` : ''} <button className="link" onClick={() => abrir?.('envios')}>abrir Expedição</button></p>}

        {ok && <div className="ok" role="status">{ok}</div>}
        {erro && <div className="erro" role="alert">{erro}</div>}
        {aberto && <div className="acoes">
          {podeVender(ctx) && <button className="sec" onClick={() => setAcao('peca')}>Adicionar peça</button>}
          {semCobranca.length > 0 && podeVender(ctx) && <button className="sec" onClick={() => setAcao('cobrar')}>Gerar cobrança</button>}
          {reservadas.length > 0 && podeReceber(ctx) && <button onClick={() => setAcao('pagar')}>Marcar como pago</button>}
          {podeReceber(ctx) && !p.itens.some((i) => i.estado === 'vendido') && <button className="perigo" onClick={() => setAcao('cancelar')}>Cancelar pedido</button>}
        </div>}

        {acao === 'peca' && p.cliente && <div className="painel"><EscolherPeca ctx={ctx} ocupado={ocupado}
          onEscolher={(x) => void rodar(() => apiPedidos.adicionar(ctx.empresa, p.cliente!.parceiro_id, p.canal ?? 'manual', { unidade: x.unidade_id! }), `Peça ${x.unidade ?? x.sku} reservada no pedido.`)} /></div>}
        {acao === 'cobrar' && <FormCobrar ocupado={ocupado} onCancelar={() => setAcao(null)}
          onEnviar={(frete, desc) => void rodar(() => apiPedidos.cobrar(ctx.empresa, p.id, frete, desc), 'Cobrança gerada.')} />}
        {acao === 'pagar' && <FormPagar ocupado={ocupado} onCancelar={() => setAcao(null)}
          onEnviar={(metodo, motivo) => void rodar(() => apiPedidos.marcarPago(ctx.empresa, p.id, metodo, motivo), 'Pagamento registrado.')} />}
        {acao === 'cancelar' && <FormMotivo rotulo="Motivo do cancelamento" botao="Cancelar pedido" ocupado={ocupado} onCancelar={() => setAcao(null)}
          onEnviar={(m) => void rodar(() => apiPedidos.cancelar(ctx.empresa, p.id, m), 'Pedido cancelado; as peças voltaram para a venda.')} />}
        {acao === 'endereco' && p.cliente && <FormEndereco ctx={ctx} parceiro={p.cliente.parceiro_id} ocupado={ocupado} onCancelar={() => setAcao(null)}
          onEnviar={(e) => void rodar(() => apiPedidos.definirEndereco(ctx.empresa, p.id, e), 'Endereço definido.')} />}

        <Observacao ctx={ctx} p={p} onSalvo={() => d.recarregar()} />
        <details><summary>Histórico</summary>
          <ul className="pequeno">{p.historico.map((h, k) => <li key={k}>{hora(h.em)} · {h.campo === 'status' ? 'Status' : 'Financeiro'}: {h.de ? `${rotulo(h.campo, h.de)} → ` : ''}{rotulo(h.campo, h.para)} <span className="mudo">({h.ator === 'sistema' ? 'automático' : 'equipe'})</span></li>)}</ul>
        </details>
      </>}
    </Modal>
  )
}
const rotulo = (campo: string, v: string) => campo === 'status' ? STATUS[v as StatusPedido]?.rotulo ?? v : FINANCEIRO[v as SituacaoFinanceira]?.rotulo ?? v

function FormCobrar({ ocupado, onEnviar, onCancelar }: { ocupado: boolean; onEnviar: (frete: number, desc: number) => void; onCancelar: () => void }) {
  const [frete, setFrete] = useState(''); const [desc, setDesc] = useState('')
  const n = (v: string) => Number(v.replace(/\./g, '').replace(',', '.') || 0)
  return <form className="painel linha-form" onSubmit={(e) => { e.preventDefault(); onEnviar(n(frete), n(desc)) }}>
    <label className="pequeno">Frete <input inputMode="decimal" value={frete} onChange={(e) => setFrete(e.target.value)} placeholder="0,00" /></label>
    <label className="pequeno">Desconto <input inputMode="decimal" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="0,00" /></label>
    <button type="submit" disabled={ocupado}>Gerar cobrança</button><button type="button" className="link" onClick={onCancelar}>cancelar</button>
    <span className="mudo pequeno">O frete também pode ficar para a Expedição, quando as compras da cliente forem juntadas num envio.</span>
  </form>
}
function FormPagar({ ocupado, onEnviar, onCancelar }: { ocupado: boolean; onEnviar: (metodo: string, motivo: string) => void; onCancelar: () => void }) {
  const [metodo, setMetodo] = useState('pix'); const [motivo, setMotivo] = useState('')
  return <form className="painel linha-form" onSubmit={(e) => { e.preventDefault(); onEnviar(metodo, motivo) }}>
    <select value={metodo} onChange={(e) => setMetodo(e.target.value)} aria-label="Forma de pagamento">
      <option value="pix">Pix</option><option value="cartao">Cartão</option><option value="manual">Dinheiro / outro manual</option><option value="outro">Outro</option></select>
    <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Como foi conferido (ex.: Pix no extrato às 14h)" required minLength={3} />
    <button type="submit" disabled={ocupado}>Confirmar pagamento</button><button type="button" className="link" onClick={onCancelar}>cancelar</button>
  </form>
}
function FormMotivo({ rotulo: r, botao, ocupado, onEnviar, onCancelar }: { rotulo: string; botao: string; ocupado: boolean; onEnviar: (m: string) => void; onCancelar: () => void }) {
  const [m, setM] = useState('')
  return <form className="painel linha-form" onSubmit={(e) => { e.preventDefault(); onEnviar(m) }}>
    <input value={m} onChange={(e) => setM(e.target.value)} placeholder={r} required minLength={3} aria-label={r} />
    <button type="submit" className="perigo" disabled={ocupado}>{botao}</button><button type="button" className="link" onClick={onCancelar}>voltar</button>
  </form>
}
function FormEndereco({ ctx, parceiro, ocupado, onEnviar, onCancelar }: { ctx: Contexto; parceiro: string; ocupado: boolean; onEnviar: (id: string) => void; onCancelar: () => void }) {
  const l = useCarregar<EnderecoParceiro[]>(() => apiParceiros.enderecos(ctx.empresa, parceiro), [ctx.empresa, parceiro])
  return <div className="painel">{l.erro ? <div className="erro">{l.erro}</div> : !l.dados ? <p className="mudo">Carregando…</p>
    : l.dados.length === 0 ? <p className="mudo">A cliente não tem endereço. Cadastre em Cadastros › Parceiros.</p>
    : <ul className="lista-escolha">{l.dados.map((e) => <li key={e.id}><button className="link" disabled={ocupado} onClick={() => onEnviar(e.id)}>{e.logradouro}, {e.numero} · {e.municipio}/{e.uf} · {e.cep}</button>{e.principal && <span className="mudo pequeno"> (principal)</span>}</li>)}</ul>}
    <button className="link" onClick={onCancelar}>voltar</button></div>
}
function Observacao({ ctx, p, onSalvo }: { ctx: Contexto; p: PedidoDetalhe; onSalvo: () => void }) {
  const [t, setT] = useState(p.observacao ?? '')
  const mudou = t !== (p.observacao ?? '')
  return <Campo rotulo="Observação interna">
    <textarea rows={2} value={t} onChange={(e) => setT(e.target.value)} disabled={!podeVender(ctx)} />
    {mudou && <button className="sec" onClick={() => void apiPedidos.salvarObservacao(ctx.empresa, p.id, t).then(onSalvo)}>Salvar observação</button>}
  </Campo>
}
