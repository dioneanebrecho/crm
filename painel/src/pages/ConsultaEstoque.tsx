import { useCallback, useContext, useEffect, useRef, useState, type FormEvent } from 'react'
import type { Contexto } from '../App'
import { AbaContexto } from '../abas'
import { consultarEstoque } from '../apiConsulta'
import { codigoLido } from '../codigoEtiqueta'
import FichaEstoque from '../FichaEstoque'
import LerEtiqueta from '../LerEtiqueta'
import { Titulo, useCarregar, Vazio } from '../ui'

// no computador o cursor já fica no campo, pronto para o leitor USB; no celular isso abriria o teclado à toa
const comTeclado = () => window.matchMedia('(pointer: fine)').matches

export default function ConsultaEstoque({ ctx, camera = false }: { ctx: Contexto; camera?: boolean }) {
  const { ativa } = useContext(AbaContexto)
  const [texto, setTexto] = useState('')
  const [codigo, setCodigo] = useState('')
  const campo = useRef<HTMLInputElement>(null)
  const buscar = useCallback(async () => (codigo ? { codigo, dados: await consultarEstoque(ctx.empresa, codigo) } : null), [ctx.empresa, codigo])
  const { dados, erro, carregando, recarregar } = useCarregar(buscar, [ctx.empresa, codigo])
  useEffect(() => { if (ativa && comTeclado()) campo.current?.focus() }, [ativa])

  function consultar(bruto: string) {
    const c = codigoLido(bruto).trim()
    if (!c) return
    setTexto('')
    // a mesma etiqueta lida de novo atualiza a situação
    if (c === codigo) recarregar(); else setCodigo(c)
    if (comTeclado()) campo.current?.focus()
  }
  const atual = dados?.codigo === codigo ? dados : null

  return (
    <section className="consulta-tela">
      <div className="topo"><Titulo ajuda={<>Leia o QR da etiqueta e veja a peça na hora: preço, tamanhos em estoque, fotos e se a unidade está reservada, em pedido ou em envio. Funciona com a câmera do celular, com leitor USB ou digitando o código.</>}>Consulta de estoque</Titulo></div>
      <LerEtiqueta onLer={consultar} abrirJa={camera} rotulo={codigo ? 'Ler outra etiqueta' : 'Ler etiqueta com a câmera'} classe="" />
      <form className="consulta-campo" onSubmit={(e: FormEvent) => { e.preventDefault(); consultar(texto) }}>
        <input ref={campo} value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" autoCapitalize="characters" placeholder="Ou digite o código da etiqueta" aria-label="Código da etiqueta" />
        <button type="submit" className="sec" disabled={!texto.trim()}>Consultar</button>
      </form>
      {erro && <div className="erro" role="alert">{erro} <button type="button" className="link" onClick={recarregar}>Tentar de novo</button></div>}
      {carregando && codigo && !atual && <p className="sub">Buscando {codigo}…</p>}
      {!erro && atual && !atual.dados && <Vazio titulo="Peça não encontrada" texto={`Nenhuma peça com o código ${codigo}.`} />}
      {!erro && atual?.dados && <FichaEstoque key={codigo} empresa={ctx.empresa} d={atual.dados} />}
    </section>
  )
}
