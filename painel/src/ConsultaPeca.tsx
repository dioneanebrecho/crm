import { useCallback, useState } from 'react'
import { api, brl } from './api'
import { normalizarFotos } from './apiCatalogo'
import { consultarPeca, type PecaConsultada } from './apiConsulta'
import { useTiposGrade } from './apiGrades'
import { Selo, useCarregar } from './ui'
import { tamLabel } from './tamanhos'

// Consulta aberta pelo QR da etiqueta (#p=<código da unidade>). Exige login, como o resto do painel, e não mostra custo.
export default function ConsultaPeca({ codigo, onFechar }: { codigo: string; onFechar: () => void }) {
  const buscar = useCallback(async () => {
    const me = await api.me()
    // começa pela empresa em uso no painel; a etiqueta pode ser de outra a que a pessoa tenha acesso
    let usada: string | null = null
    try { usada = localStorage.getItem('ane.empresa') } catch { /* sem armazenamento */ }
    const empresas = [...me.empresas].sort((a, b) => Number(b.id === usada) - Number(a.id === usada))
    if (empresas.length === 0) throw new Error('Seu usuário ainda não tem acesso a nenhuma empresa.')
    for (const e of empresas) {
      const dados = await consultarPeca(e.id, codigo)
      if (dados) return { empresa: e.id, dados }
    }
    return { empresa: empresas[0].id, dados: null }
  }, [codigo])
  const { dados, erro, carregando, recarregar } = useCarregar(buscar, [codigo])

  return (
    <div className="consulta">
      <header className="consulta-topo">
        <span className="consulta-marca"><img src="/logo-anebrecho.jpg" alt="" width={32} height={32} /><strong>Ane Brechó</strong></span>
        <button type="button" className="sec" onClick={onFechar}>Ir para o painel</button>
      </header>
      {carregando && !dados && <p className="sub">Buscando a peça {codigo}…</p>}
      {erro && <div className="erro" role="alert">{erro} <button type="button" className="link" onClick={recarregar}>Tentar de novo</button></div>}
      {!erro && dados && !dados.dados && <div className="vazio"><strong>Peça não encontrada</strong><p>Nenhuma unidade com o código {codigo}.</p></div>}
      {dados?.dados && <Ficha empresa={dados.empresa} d={dados.dados} />}
    </div>
  )
}

function Ficha({ empresa, d }: { empresa: string; d: PecaConsultada }) {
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
        <p className="consulta-preco">{brl(d.preco)}</p>
        <dl className="ficha">
          <div><dt>Marca</dt><dd>{p.marca ?? '—'}</dd></div>
          <div><dt>Tamanho</dt><dd>{tamLabel(d.tamanho)}</dd></div>
          <div><dt>Condição</dt><dd>{p.condicao === 'nova' ? 'Nova' : 'Usada'}</dd></div>
          {p.categoria && <div><dt>Categoria</dt><dd>{p.categoria}</dd></div>}
          <div><dt>Situação</dt><dd><Selo estado={d.unidade.estado} /></dd></div>
          <div><dt>Local</dt><dd>{d.unidade.local}</dd></div>
        </dl>
        {caracteristicas.length > 0 && <><h3>Características</h3>
          <dl className="ficha">{caracteristicas.map((c) => <div key={c.k}><dt>{c.rotulo}</dt><dd>{c.valor}</dd></div>)}</dl></>}
        {p.descricao && <><h3>Descrição</h3><p className="consulta-desc">{p.descricao}</p></>}
        {d.grade.length > 1 && <><h3>Outros tamanhos</h3>
          <p>{d.grade.filter((g) => g.tamanho !== d.tamanho).map((g) => `${tamLabel(g.tamanho)}: ${g.disponiveis ? `${g.disponiveis} em estoque` : 'sem estoque'}`).join(' · ')}</p></>}
        <p className="sub">Unidade <code>{d.unidade.codigo}</code></p>
      </div>
    </article>
  )
}
