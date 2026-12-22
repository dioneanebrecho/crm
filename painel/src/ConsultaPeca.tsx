import { useCallback } from 'react'
import { api } from './api'
import { consultarEstoque } from './apiConsulta'
import FichaEstoque from './FichaEstoque'
import { useCarregar } from './ui'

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
      const dados = await consultarEstoque(e.id, codigo)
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
      {dados?.dados && <FichaEstoque empresa={dados.empresa} d={dados.dados} />}
    </div>
  )
}
