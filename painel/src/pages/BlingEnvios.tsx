import { useState } from 'react'
import type { Contexto } from '../App'
import { brl, hora } from '../apiVendas'
import { apiBlingEnvio, apiPedidos, ESTADO_BLING_ENVIO, type CfgBlingPedido } from '../apiPedidos'
import { Campo, Modal, useCarregar, Vazio } from '../ui'

// Fase 2 (0101a): cada envio com a conferência concluída vira UM pedido no Bling (1 envio = 1 frete = 1 NF).
// A prévia aparece aqui; nada vai ao Bling sem a chave ligada e sem aprovação de admin/gestor.
const ROTULO_SIT: Record<string, string> = { aguardando_frete: 'Aguardando frete', pronto_envio: 'Pronto para envio', enviado: 'Enviado', entregue: 'Entregue', cancelado: 'Cancelado' }

export default function BlingEnvios({ ctx }: { ctx: Contexto }) {
  const lista = useCarregar(() => apiBlingEnvio.listar(ctx.empresa), [ctx.empresa])
  const cfg = useCarregar(() => apiBlingEnvio.cfg(ctx.empresa), [ctx.empresa])
  const [msg, setMsg] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [prefs, setPrefs] = useState(false)
  const gestor = ctx.papeis.some((p) => ['superadmin', 'admin', 'gestor'].includes(p))
  const rodar = async (fn: () => Promise<unknown>, ok: string | ((r: any) => string)) => {
    setOcupado(true); setErro(null); setMsg(null)
    try { const r = await fn(); setMsg(typeof ok === 'string' ? ok : ok(r)); lista.recarregar() } catch (e) { setErro((e as Error).message) } finally { setOcupado(false) }
  }
  const aprovados = (lista.dados ?? []).filter((b) => b.estado === 'aprovado').length
  const ativo = cfg.dados?.ativo ?? false
  return (
    <div>
      <div className={ativo ? 'aviso-caixa' : 'at-demo'} role="status">
        {ativo ? <>Envio de pedidos ao Bling <strong>ligado</strong>. Cada envio aprovado vira um pedido no Bling (o POST não mexe no estoque do Bling).</>
          : <>Envio de pedidos ao Bling <strong>desligado</strong>. As prévias ficam aqui para conferência; nada é gravado no Bling.</>}
        {gestor && <> <button className="link" onClick={() => setPrefs(true)}>Preferências</button></>}
      </div>
      {gestor && ativo && <div className="acoes"><button disabled={ocupado || aprovados === 0} onClick={() => void rodar(() => apiBlingEnvio.processar(ctx.empresa),
        (r) => `${r.criados} pedido(s) criados e ${r.situacoes} situação(ões) atualizadas no Bling.${r.erros.length ? ' Erros: ' + r.erros.join(' | ') : ''}`)}>
        {ocupado ? 'Enviando…' : `Enviar ${aprovados} aprovado(s) ao Bling e atualizar situações`}</button></div>}
      {msg && <div className="ok" role="status">{msg}</div>}
      {erro && <div className="erro" role="alert">{erro}</div>}
      {lista.erro ? <div className="erro">{lista.erro}</div> : !lista.dados ? <p className="mudo">Carregando…</p>
        : lista.dados.length === 0 ? <Vazio titulo="Nenhum envio conferido" texto="Quando a conferência de um envio termina, a prévia do pedido do Bling aparece aqui." />
        : <div className="lista-envios">{lista.dados.map((b) => (
            <article key={b.expedicao_id} className="painel envio">
              <div className="envio-topo">
                <strong>Envio {b.envio ?? '—'} · {b.cliente ?? '—'}</strong>
                <span className={`selo selo-${ESTADO_BLING_ENVIO[b.estado].selo}`}>{ESTADO_BLING_ENVIO[b.estado].rotulo}</span>
              </div>
              <div className="pequeno">{b.corpo.numeroLoja} · {(b.corpo.itens ?? []).length} peça(s) · frete {brl(b.corpo.transporte?.frete ?? 0)} · total {brl(b.total)}
                {b.situacao_desejada && <> · situação no Bling: <strong>{ROTULO_SIT[b.situacao_desejada] ?? b.situacao_desejada}</strong>{b.situacao_aplicada && b.situacao_aplicada !== b.situacao_desejada ? ` (aplicada: ${ROTULO_SIT[b.situacao_aplicada] ?? b.situacao_aplicada})` : ''}</>}</div>
              <ul className="envio-pedidos">{(b.corpo.itens ?? []).map((i, k) => <li key={k}><code>{i.codigo}</code> {i.descricao} · {brl(i.valor)}{!i.produto && <span className="aviso-texto"> (sem produto do Bling)</span>}</li>)}</ul>
              {b.bling_pedido_id && <div className="pequeno">Pedido no Bling nº <strong>{b.bling_numero ?? '—'}</strong> (id {b.bling_pedido_id}) · {hora(b.enviado_em)}</div>}
              {b.alertas.length > 0 && b.estado !== 'criado' && <div className="aviso-caixa">{b.alertas.map((a, k) => <div key={k}>• {a}</div>)}</div>}
              {b.erro && <div className="erro pequeno">{b.erro}</div>}
              {gestor && <div className="acoes">
                {['aguardando_aprovacao', 'erro', 'cancelado'].includes(b.estado) && <button className="sec" disabled={ocupado} onClick={() => void rodar(() => apiBlingEnvio.atualizarPrevia(ctx.empresa, b.expedicao_id), 'Prévia atualizada.')}>Atualizar prévia</button>}
                {['aguardando_aprovacao', 'erro'].includes(b.estado) && <button disabled={ocupado || !ativo} title={ativo ? '' : 'Ligue o envio nas Preferências'} onClick={() => void rodar(() => apiBlingEnvio.aprovar(ctx.empresa, b.expedicao_id), 'Aprovado: entra no próximo envio ao Bling.')}>Aprovar pedido no Bling</button>}
                {['aguardando_aprovacao', 'aprovado', 'erro'].includes(b.estado) && <button className="link" disabled={ocupado} onClick={() => void rodar(() => apiBlingEnvio.descartar(ctx.empresa, b.expedicao_id), 'Prévia descartada.')}>Descartar</button>}
              </div>}
            </article>))}</div>}
      {prefs && cfg.dados && <Preferencias ctx={ctx} cfg={cfg.dados} onFechar={() => { setPrefs(false); cfg.recarregar() }} />}
    </div>
  )
}

function Preferencias({ ctx, cfg, onFechar }: { ctx: Contexto; cfg: CfgBlingPedido; onFechar: () => void }) {
  const [ativo, setAtivo] = useState(cfg.ativo)
  const [loja, setLoja] = useState(cfg.loja_id?.toString() ?? '')
  const [vend, setVend] = useState(cfg.vendedor_id?.toString() ?? '')
  const [obs, setObs] = useState(cfg.observacao ?? '')
  const [sits, setSits] = useState(Object.fromEntries(cfg.situacoes.map((s) => [s.chave, { id: s.situacao_bling_id?.toString() ?? '', rotulo: s.rotulo ?? '' }])))
  const [erro, setErro] = useState<string | null>(null)
  const salvar = async () => {
    setErro(null)
    try {
      await apiBlingEnvio.salvarCfg(ctx.empresa, { ativo, loja_id: loja ? Number(loja) : null, vendedor_id: vend ? Number(vend) : null, observacao: obs })
      for (const [chave, v] of Object.entries(sits)) await apiPedidos.salvarCfgSituacaoBling(ctx.empresa, chave, v.id ? Number(v.id) : null, v.rotulo)
      onFechar()
    } catch (e) { setErro((e as Error).message) }
  }
  return (
    <Modal titulo="Preferências do pedido no Bling" onFechar={onFechar}>
      <label className="linha-form"><input type="checkbox" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} /> Ligar envio de pedidos ao Bling (cada envio ainda precisa ser aprovado)</label>
      <Campo rotulo="Loja do Bling (id)" dica="Vazio = sem loja"><input value={loja} onChange={(e) => setLoja(e.target.value.replace(/\D/g, ''))} /></Campo>
      <Campo rotulo="Vendedor do Bling (id)" dica="Vazio = sem vendedor"><input value={vend} onChange={(e) => setVend(e.target.value.replace(/\D/g, ''))} /></Campo>
      <Campo rotulo="Observação padrão no pedido"><input value={obs} onChange={(e) => setObs(e.target.value)} /></Campo>
      <strong>Situação do Bling por etapa do envio</strong>
      <p className="mudo pequeno">Id da situação no Bling. As transições entre elas precisam existir no Gerenciador de Transições do Bling, sem ações de estoque ou contas.</p>
      {Object.entries(sits).map(([chave, v]) => (
        <div key={chave} className="linha-form"><span style={{ minWidth: 140 }}>{ROTULO_SIT[chave] ?? chave}</span>
          <input style={{ maxWidth: 120 }} value={v.id} placeholder="id" onChange={(e) => setSits({ ...sits, [chave]: { ...v, id: e.target.value.replace(/\D/g, '') } })} />
          <input value={v.rotulo} placeholder="nome no Bling" onChange={(e) => setSits({ ...sits, [chave]: { ...v, rotulo: e.target.value } })} /></div>))}
      {erro && <div className="erro">{erro}</div>}
      <div className="acoes"><button onClick={() => void salvar()}>Salvar</button><button className="sec" onClick={onFechar}>Cancelar</button></div>
    </Modal>
  )
}
