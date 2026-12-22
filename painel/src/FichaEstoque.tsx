import { useState } from 'react'
import { brl, data } from './api'
import { normalizarFotos } from './apiCatalogo'
import type { EstoqueConsultado } from './apiConsulta'
import { ESTADO_EXP } from './apiExpedicao'
import { useTiposGrade } from './apiGrades'
import { FINANCEIRO, rotuloCanal, STATUS } from './apiPedidos'
import { Selo } from './ui'
import { tamLabel } from './tamanhos'

// Ficha da peça lida pela etiqueta: primeiro o que responde à cliente (preço, situação, reserva e envio), depois os detalhes.
export default function FichaEstoque({ empresa, d }: { empresa: string; d: EstoqueConsultado }) {
  const tg = useTiposGrade(empresa)
  const [atual, setAtual] = useState(0)
  const p = d.peca
  const fotos = normalizarFotos(p.fotos)
  const defs = tg.tipos?.find((t) => t.id === p.tipo_grade_id)?.atributos ?? []
  const caracteristicas = Object.entries({ ...p.atributos, ...d.atributos_tamanho }).filter(([, v]) => v !== null && v !== '').map(([k, v]) => {
    const def = defs.find((a) => a.codigo === k)
    return { k, rotulo: def?.rotulo ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' '), valor: `${v}${def?.unidade ? ` ${def.unidade}` : ''}`, ordem: def?.ordem ?? 999 }
  }).sort((a, b) => a.ordem - b.ordem)
  return (
    <article className="consulta-corpo">
      {fotos.length > 0
        ? <div className="consulta-fotos">
            <img className="consulta-foto" src={(fotos[atual] ?? fotos[0]).url} alt={p.nome} />
            {fotos.length > 1 && <div className="consulta-minis">{fotos.map((f, i) => (
              <button key={f.url} type="button" className={i === atual ? 'ativa' : ''} aria-label={`Ver foto ${i + 1}`} aria-pressed={i === atual} onClick={() => setAtual(i)}><img src={f.url} alt="" loading="lazy" /></button>))}</div>}
          </div>
        : <p className="consulta-semfoto">Sem foto cadastrada</p>}
      <div>
        <h1>{p.nome}</h1>
        <p className="consulta-preco">{brl(d.preco)} {d.unidade && <Selo estado={d.unidade.estado} />}</p>
        <Situacao d={d} />
        <dl className="ficha">
          <div><dt>Marca</dt><dd>{p.marca ?? '—'}</dd></div>
          {d.tamanho && <div><dt>Tamanho</dt><dd>{tamLabel(d.tamanho)}</dd></div>}
          <div><dt>Condição</dt><dd>{p.condicao === 'nova' ? 'Nova' : 'Usada'}</dd></div>
          {p.categoria && <div><dt>Categoria</dt><dd>{p.categoria}</dd></div>}
          {d.unidade && <div><dt>Local</dt><dd>{d.unidade.local}</dd></div>}
        </dl>
        {d.grade.length > 0 && <><h3>Estoque por tamanho</h3>
          <ul className="consulta-grade">{d.grade.map((g) => (
            <li key={g.tamanho} className={g.tamanho === d.tamanho ? 'lida' : ''}>
              <strong>{tamLabel(g.tamanho)}</strong>
              <span>{g.disponiveis ? `${g.disponiveis} ${g.disponiveis > 1 ? 'disponíveis' : 'disponível'}` : 'sem estoque'}{g.reservadas > 0 && ` · ${g.reservadas} reservada${g.reservadas > 1 ? 's' : ''}`}</span>
            </li>))}</ul></>}
        {caracteristicas.length > 0 && <><h3>Características</h3>
          <dl className="ficha">{caracteristicas.map((c) => <div key={c.k}><dt>{c.rotulo}</dt><dd>{c.valor}</dd></div>)}</dl></>}
        {p.descricao && <><h3>Descrição</h3><p className="consulta-desc">{p.descricao}</p></>}
        <p className="sub">{d.unidade ? <>Unidade <code>{d.unidade.codigo}</code></> : <>Peça <code>{p.codigo}</code></>}</p>
      </div>
    </article>
  )
}

function Situacao({ d }: { d: EstoqueConsultado }) {
  const { unidade, reserva, pedido, envio, fila } = d
  return (
    <div className="consulta-situacao" role="status">
      {!unidade && <p>Este código não identifica uma unidade. Veja abaixo o estoque de cada tamanho.</p>}
      {unidade && !reserva && !pedido && !envio && <p>{unidade.estado === 'disponivel' ? 'Livre para venda: sem reserva, pedido ou envio.' : 'Sem reserva, pedido ou envio ligado a esta unidade.'}</p>}
      {reserva && <p><strong>Reservada</strong> para {reserva.cliente ?? 'cliente sem nome'}{reserva.expira_em && !reserva.vip && <> até {data(reserva.expira_em)}</>}{reserva.vip && ' (VIP)'}{reserva.canal && <> · {rotuloCanal(reserva.canal)}</>}</p>}
      {pedido && <p><strong>Pedido {pedido.numero ?? ''}</strong> · {STATUS[pedido.status]?.rotulo ?? pedido.status} · {FINANCEIRO[pedido.situacao_financeira]?.rotulo ?? pedido.situacao_financeira}{!reserva && pedido.cliente && <> · {pedido.cliente}</>}</p>}
      {envio && <p><strong>Envio {envio.numero ?? ''}</strong> · {ESTADO_EXP[envio.estado] ?? envio.estado}{envio.entregue_em ? ` em ${data(envio.entregue_em)}` : envio.enviada_em ? ` em ${data(envio.enviada_em)}` : ''}
        {envio.rastreio && <> · {envio.transportadora ?? 'Rastreio'} <code>{envio.rastreio}</code></>}</p>}
      {fila > 0 && <p><strong>{fila}</strong> {fila > 1 ? 'clientes na fila' : 'cliente na fila'} de espera por este tamanho</p>}
    </div>
  )
}
