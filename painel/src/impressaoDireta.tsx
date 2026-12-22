import { useEffect, useRef, useState } from 'react'
import { apiImpressao, type Impressora, type SituacaoImpressao } from './apiImpressao'
import { normalizarMedidas, RODAPE_PADRAO, type MedidasRolo } from './etiquetaRolo'
import { Campo, Formulario, Modal } from './ui'

// Impressão direta nas impressoras da loja (Argox e outras com driver do Windows), pelo agente instalado no computador de cada uma.
// Para onde imprimir é escolhido na hora e fica lembrado no aparelho. A impressão pelo navegador continua como alternativa.
export type Destino = string                       // id da impressora, NAVEGADOR ou DEPOIS
export const NAVEGADOR = 'navegador'
export const DEPOIS = 'depois'
const chave = (empresa: string) => `etq_destino_${empresa}`
const ler = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const gravar = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* sem armazenamento */ } }
const celular = () => !!window.matchMedia?.('(pointer: coarse)')?.matches

/** Medidas e aviso do rolo cadastrados na impressora. */
export function roloDaImpressora(i: Pick<Impressora, 'rolo' | 'ajuste_x_mm' | 'ajuste_y_mm'>): { medidas: MedidasRolo; rodape: string } {
  return { medidas: normalizarMedidas({ ...i.rolo, ajusteX: i.ajuste_x_mm, ajusteY: i.ajuste_y_mm }), rodape: i.rolo?.rodape ?? RODAPE_PADRAO }
}
export const nomeDaImpressora = (i: Impressora) =>
  `${i.nome}${i.setor && i.setor !== i.nome ? ` · ${i.setor}` : ''}${i.online === false ? ' (desligada)' : ''}`

/** Impressoras diretas e o destino escolhido neste aparelho. Sem impressora cadastrada, vale o navegador, como sempre foi. */
export function useDestino(empresa: string, { depois = false }: { depois?: boolean } = {}) {
  const [impressoras, setImpressoras] = useState<Impressora[]>([])
  const [escolha, setEscolha] = useState<string | null>(() => ler(chave(empresa)))
  useEffect(() => {
    let vivo = true
    const buscar = () => apiImpressao.impressoras(empresa).then((l) => { if (vivo) setImpressoras(l.filter((i) => i.ativa && i.tipo_conexao === 'windows')) }).catch(() => undefined)
    void buscar()
    const t = window.setInterval(() => { if (!document.hidden) void buscar() }, 60_000)   // o computador pode ligar ou desligar com a tela aberta
    return () => { vivo = false; window.clearInterval(t) }
  }, [empresa])
  const valida = escolha === NAVEGADOR || (depois && escolha === DEPOIS) || impressoras.some((i) => i.id === escolha)
  const padrao = (impressoras.find((i) => i.online) ?? impressoras[0])?.id ?? (depois && celular() ? DEPOIS : NAVEGADOR)
  const destino = valida && escolha ? escolha : padrao
  return {
    impressoras, destino, impressora: impressoras.find((i) => i.id === destino) ?? null,
    escolher: (d: Destino) => { setEscolha(d); gravar(chave(empresa), d) },
  }
}

export function EscolhaImpressora({ impressoras, destino, escolher, depois = false }: {
  impressoras: Impressora[]; destino: Destino; escolher: (d: Destino) => void; depois?: boolean
}) {
  return (
    <label className="etq-destino" title="Fica lembrado neste aparelho">
      <span>Imprimir em</span>
      <select value={destino} onChange={(e) => escolher(e.target.value)}>
        {impressoras.map((i) => <option key={i.id} value={i.id}>{nomeDaImpressora(i)}</option>)}
        <option value={NAVEGADOR}>Este navegador</option>
        {depois && <option value={DEPOIS}>Imprimir depois</option>}
      </select>
    </label>
  )
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Acompanha o pedido até sair, falhar ou passar o tempo. */
export async function acompanhar(empresa: string, lote: string, aoMudar?: (s: SituacaoImpressao) => void, limiteMs = 60_000, vivo: () => boolean = () => true): Promise<SituacaoImpressao | null> {
  const fim = Date.now() + limiteMs
  let s: SituacaoImpressao | null = null
  while (vivo()) {
    s = await apiImpressao.situacao(empresa, lote).catch(() => s)
    if (s) aoMudar?.(s)
    if ((s && ['enviado', 'erro', 'cancelado'].includes(s.status)) || Date.now() > fim) return s
    await espera(1500)
  }
  return s
}

/** Envio sem perguntas, para o fluxo de bipagem: devolve o lote e a frase para mostrar na tela. */
export async function enviarDireto(empresa: string, unidades: string[], imp: Impressora, origem: string, motivo: string): Promise<{ lote: string; texto: string }> {
  const r = await apiImpressao.imprimirRolo(empresa, unidades, imp.id, 1, motivo, true, origem)
  if (!r.ok) throw new Error('A impressão não foi confirmada.')
  return {
    lote: r.lote_id,
    texto: imp.online === false ? `Etiqueta na fila de ${imp.nome}: o computador está desligado e ela sai quando ele ligar.` : `Etiqueta enviada para ${imp.nome}.`,
  }
}

/** Janela que envia para a impressora, pede confirmação quando é reimpressão e mostra se saiu. */
export function ImprimirDireto({ empresa, unidades, impressora, origem, onFechar, onNavegador }: {
  empresa: string; unidades: string[]; impressora: Impressora; origem: string; onFechar: (enviou: boolean) => void; onNavegador?: () => void
}) {
  const [passo, setPasso] = useState<'desligada' | 'enviando' | 'reimprimir' | 'acompanhando' | 'falhou'>(impressora.online === false ? 'desligada' : 'enviando')
  const [ja, setJa] = useState(0)
  const [motivo, setMotivo] = useState('')
  const [lote, setLote] = useState<string | null>(null)
  const [sit, setSit] = useState<SituacaoImpressao | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const qtd = `${unidades.length} etiqueta${unidades.length === 1 ? '' : 's'}`

  async function enviar(confirmar: boolean) {
    const r = await apiImpressao.imprimirRolo(empresa, unidades, impressora.id, 1, confirmar ? motivo : null, confirmar, origem)
    if (r.ok) { setLote(r.lote_id); setPasso('acompanhando') } else { setJa(r.ja_impressas.length); setPasso('reimprimir') }
  }
  const enviou = useRef(false)
  useEffect(() => {
    if (passo !== 'enviando' || enviou.current) return
    enviou.current = true
    enviar(false).catch((e: Error) => { setErro(e.message); setPasso('falhou') })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passo])
  useEffect(() => {
    if (!lote) return
    let vivo = true
    void acompanhar(empresa, lote, (s) => { if (vivo) setSit(s) }, 120_000, () => vivo)
    return () => { vivo = false }
  }, [empresa, lote])

  const saiu = !!lote && sit?.status !== 'erro' && sit?.status !== 'cancelado'
  const alternativa = onNavegador && <button type="button" className="sec" onClick={onNavegador}>Imprimir por este navegador</button>
  return (
    <Modal titulo={`Imprimir ${qtd} em ${impressora.nome}`} onFechar={() => onFechar(saiu)}>
      {passo === 'desligada' && <>
        <div className="aviso-caixa" role="alert">O computador {impressora.computador ? <strong>{impressora.computador}</strong> : 'dessa impressora'} está desligado ou sem internet. As etiquetas podem ficar na fila e saem quando ele ligar.</div>
        <div className="acoes">{alternativa}<button onClick={() => setPasso('enviando')}>Deixar na fila</button></div>
      </>}
      {passo === 'enviando' && <p className="sub">Enviando…</p>}
      {passo === 'reimprimir' && (
        <Formulario enviarRotulo="Reimprimir" onCancelar={() => onFechar(false)} onEnviar={async () => { if (motivo.trim().length < 3) throw new Error('Informe o motivo da reimpressão.'); await enviar(true) }}>
          <p>{ja === 1 ? '1 etiqueta já foi impressa' : `${ja} etiquetas já foram impressas`} antes. A reimpressão fica registrada com seu nome.</p>
          <Campo rotulo="Motivo da reimpressão"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: etiqueta danificada, papel travou" required autoFocus /></Campo>
        </Formulario>
      )}
      {passo === 'acompanhando' && <SituacaoDoEnvio sit={sit} nome={impressora.nome} />}
      {passo === 'falhou' && <div className="erro" role="alert">{erro}</div>}
      {(passo === 'acompanhando' || passo === 'falhou') && (
        <div className="acoes">{(passo === 'falhou' || sit?.status === 'erro') && alternativa}<button onClick={() => onFechar(saiu)}>Fechar</button></div>)}
    </Modal>
  )
}

export function SituacaoDoEnvio({ sit, nome }: { sit: SituacaoImpressao | null; nome: string }) {
  if (sit?.status === 'enviado') return <div className="info" role="status">Pronto: enviado para {nome}.</div>
  if (sit?.status === 'erro') return <div className="erro" role="alert">Não imprimiu em {nome}: {sit.erro ?? 'erro na impressora'}</div>
  if (sit?.status === 'cancelado') return <div className="aviso-caixa">O envio foi cancelado na fila.</div>
  if (sit && !sit.online) return <div className="aviso-caixa" role="status">Na fila de {nome}. O computador {sit.computador ?? ''} está desligado: as etiquetas saem quando ele ligar.</div>
  if (sit?.erro) return <div className="aviso-caixa" role="status">Tentando de novo: {sit.erro}</div>
  return <p className="sub" role="status">Imprimindo em {nome}…</p>
}
