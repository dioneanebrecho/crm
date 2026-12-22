import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// Leitura de código de barras e QR pela câmera do celular, direto no navegador — não precisa de aplicativo.
// No Chrome do Android usa a BarcodeDetector nativa (sem baixar nada). Onde ela não existe (iPhone, por exemplo),
// baixa sob demanda um leitor em WebAssembly, servido pelo próprio painel: nenhuma imagem sai do aparelho.
const FORMATOS = ['qr_code', 'code_128', 'code_39', 'ean_13']

interface Detectado { rawValue: string; format?: string; boundingBox?: DOMRectReadOnly }
interface Detector { detect: (origem: CanvasImageSource) => Promise<Detectado[]> }
type ConstrutorNativo = new (o: { formats: string[] }) => Detector
interface JanelaComDetector extends Window { BarcodeDetector?: ConstrutorNativo & { getSupportedFormats?: () => Promise<string[]> } }

export async function criarDetector(formatos: string[] = FORMATOS): Promise<{ detector: Detector; nativo: boolean }> {
  const Nativo = (window as JanelaComDetector).BarcodeDetector
  if (Nativo?.getSupportedFormats) {
    try {
      const suportados = await Nativo.getSupportedFormats()
      const formats = formatos.filter((f) => suportados.includes(f))
      if (formats.length > 0) return { detector: new Nativo({ formats }), nativo: true }
    } catch { /* cai no leitor em WebAssembly */ }
  }
  const [mod, wasm] = await Promise.all([
    import('barcode-detector/pure'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ])
  mod.setZXingModuleOverrides({ locateFile: (caminho: string, prefixo: string) => (caminho.endsWith('.wasm') ? wasm.default : prefixo + caminho) })
  return { detector: new mod.BarcodeDetector({ formats: formatos as never }) as Detector, nativo: false }
}

// aviso sonoro curto: confirma a leitura sem a pessoa precisar olhar para a tela
let audio: AudioContext | null = null
function bipe(hz: number, ms: number) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio = audio ?? new Ctx()
    if (audio.state === 'suspended') void audio.resume()
    const osc = audio.createOscillator(); const vol = audio.createGain()
    osc.type = 'square'; osc.frequency.value = hz; vol.gain.value = 0.05
    osc.connect(vol); vol.connect(audio.destination)
    osc.start(); osc.stop(audio.currentTime + ms / 1000)
  } catch { /* som é um extra: nunca atrapalha a bipagem */ }
}
export function bipeOk() { bipe(1320, 90); navigator.vibrate?.(80) }
export function bipeErro() { bipe(220, 260); navigator.vibrate?.([80, 60, 80]) }

/** Copia a imagem (até 1600 px) e cobre de branco o código de barras já lido: as barras confundem a leitura dos textos. */
export function imagemSemCodigo(fonte: CanvasImageSource, largura: number, altura: number, caixa?: DOMRectReadOnly | null): Promise<Blob | null> {
  const k = Math.min(1, 1600 / Math.max(largura, altura, 1))
  const c = document.createElement('canvas')
  c.width = Math.round(largura * k); c.height = Math.round(altura * k)
  const g = c.getContext('2d')
  if (!g) return Promise.resolve(null)
  g.drawImage(fonte, 0, 0, c.width, c.height)
  if (caixa && caixa.width > 0) {
    // um pouco para os lados e para baixo, para cobrir também os números impressos sob as barras
    const x = (caixa.x - caixa.width * 0.06) * k, y = (caixa.y - caixa.height * 0.1) * k
    g.fillStyle = '#fff'; g.fillRect(x, y, caixa.width * 1.12 * k, caixa.height * 1.55 * k)
  }
  return new Promise((ok) => c.toBlob((b) => ok(b), 'image/jpeg', 0.85))
}

export function LeitorCodigo({ onLer, onFechar, ocupado, formatos, onQuadro }: {
  onLer: (codigo: string) => void; onFechar: () => void; ocupado: boolean; formatos?: string[]
  /** Recebe o quadro da câmera no momento da leitura (sem as barras), para ler os textos da etiqueta. */
  onQuadro?: (quadro: Blob) => void
}) {
  const quadroRef = useRef(onQuadro)
  quadroRef.current = onQuadro
  const video = useRef<HTMLVideoElement>(null)
  const ultimo = useRef<{ codigo: string; em: number }>({ codigo: '', em: 0 })
  const ocupadoRef = useRef(ocupado)
  const [erro, setErro] = useState<string | null>(null)
  const [pronto, setPronto] = useState(false)
  const [nativo, setNativo] = useState<boolean | null>(null)
  const [lanterna, setLanterna] = useState<{ ligada: boolean; ligar: (v: boolean) => Promise<void> } | null>(null)
  // celular (até 768 px): a câmera ocupa a tela toda, por cima do painel; no computador fica no lugar
  const [cheia, setCheia] = useState(() => window.matchMedia?.(TELA_CHEIA).matches ?? false)
  useEffect(() => { ocupadoRef.current = ocupado }, [ocupado])
  useEffect(() => {
    const mq = window.matchMedia?.(TELA_CHEIA)
    if (!mq) return
    const h = () => setCheia(mq.matches)
    mq.addEventListener?.('change', h)
    return () => mq.removeEventListener?.('change', h)
  }, [])
  useEffect(() => {
    if (!cheia) return
    const antes = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onFechar() }
    window.addEventListener('keydown', esc)
    return () => { document.body.style.overflow = antes; window.removeEventListener('keydown', esc) }
  }, [cheia, onFechar])

  useEffect(() => {
    let vivo = true
    let stream: MediaStream | null = null
    let timer: number | undefined

    async function abrir() {
      if (!window.isSecureContext) {
        setErro('A câmera só funciona em endereço seguro (https). Abra o painel publicado no celular, não o endereço de teste do computador.')
        return
      }
      if (!navigator.mediaDevices?.getUserMedia) { setErro('Este navegador não dá acesso à câmera.'); return }
      try {
        // câmera traseira em boa resolução: código de barras fino precisa de detalhe
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
        if (!vivo) { stream.getTracks().forEach((t) => t.stop()); return }
        const trilha = stream.getVideoTracks()[0]
        const caps = (trilha?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean }
        if (caps.torch) {
          const ligar = async (v: boolean) => {
            await trilha.applyConstraints({ advanced: [{ torch: v } as MediaTrackConstraintSet] }).catch(() => undefined)
            setLanterna((l) => (l ? { ...l, ligada: v } : l))
          }
          setLanterna({ ligada: false, ligar })
        }
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => undefined) }
        const { detector, nativo: nat } = await criarDetector(formatos)
        if (!vivo) return
        setNativo(nat); setPronto(true)
        timer = window.setInterval(async () => {
          const v = video.current
          if (!v || v.readyState < 2 || ocupadoRef.current) return
          try {
            const achados = await detector.detect(v)
            const codigo = achados[0]?.rawValue?.trim()
            const caixa = achados[0]?.boundingBox ?? null
            if (!codigo) return
            const agora = Date.now()
            // a câmera lê o mesmo código muitas vezes por segundo: só vale de novo depois de 2,5 s
            if (ultimo.current.codigo === codigo && agora - ultimo.current.em < 2500) return
            ultimo.current = { codigo, em: agora }
            // o quadro é copiado antes de avisar a leitura (quem usa pode fechar a câmera em seguida)
            if (quadroRef.current) { const q = quadroRef.current; void imagemSemCodigo(v, v.videoWidth, v.videoHeight, caixa).then((b) => { if (b) q(b) }) }
            onLer(codigo)
          } catch { /* quadro ruim: tenta no próximo */ }
        }, 250)
      } catch (e) {
        const nome = (e as DOMException)?.name
        setErro(nome === 'NotAllowedError' ? 'Permissão da câmera negada. Libere a câmera para este site nas configurações do navegador e abra de novo.'
          : nome === 'NotFoundError' ? 'Nenhuma câmera encontrada neste aparelho.'
          : `Não foi possível abrir a câmera: ${(e as Error).message}`)
      }
    }
    void abrir()
    return () => {
      vivo = false
      if (timer) window.clearInterval(timer)
      stream?.getTracks().forEach((t) => t.stop())
      if (video.current) video.current.srcObject = null
    }
  }, [onLer, formatos])

  const ajuda = !pronto ? 'Abrindo a câmera…'
    : `Aponte para ${formatos ? 'o código de barras' : 'o QR da etiqueta'}. A leitura é automática${nativo === false ? ' (leitor baixado para este navegador)' : ''}.`
  const corpo = (
    <div className={cheia ? 'leitor leitor-cheia' : 'leitor'} role={cheia ? 'dialog' : undefined} aria-modal={cheia || undefined} aria-label="Câmera">
      <div className="leitor-topo">
        {cheia ? <span /> : <strong>Câmera</strong>}
        <span className="leitor-botoes">
          {lanterna && <button type="button" className={lanterna.ligada ? '' : 'sec'} aria-pressed={lanterna.ligada} onClick={() => void lanterna.ligar(!lanterna.ligada)}>🔦 {lanterna.ligada ? 'Apagar' : 'Lanterna'}</button>}
          <button type="button" className="sec" onClick={onFechar}>{cheia ? '✕ Fechar' : 'Fechar câmera'}</button>
        </span>
      </div>
      {erro
        ? <div className="erro" role="alert">{erro}</div>
        : <>
            <div className="leitor-video">
              <video ref={video} playsInline muted aria-label="Imagem da câmera para leitura do código" />
              <span className={`leitor-mira${formatos ? ' barras' : ''}`} aria-hidden />
            </div>
            <p className="mudo pequeno leitor-ajuda">{ajuda}</p>
          </>}
    </div>
  )
  return cheia ? createPortal(corpo, document.body) : corpo
}

const TELA_CHEIA = '(max-width: 768px)'

// Formatos das etiquetas de fabricante (EAN/UPC no varejo de moda) além do QR e do Code 128 das nossas.
export const FORMATOS_FABRICANTE = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix']

/** Lê o código de barras de uma foto (tirada pelo input de arquivo com a câmera traseira; funciona em http, sem getUserMedia). */
export async function lerCodigoDaFoto(arquivo: Blob): Promise<{ codigo: string; formato: string | null } | null> {
  return (await lerFotoEtiqueta(arquivo)).codigo
}

/** Foto da etiqueta: lê o código de barras e devolve também a imagem sem as barras, para a leitura dos textos. */
export async function lerFotoEtiqueta(arquivo: Blob): Promise<{ codigo: { codigo: string; formato: string | null } | null; semCodigo: Blob | null }> {
  const bmp = await createImageBitmap(arquivo)
  try {
    let a: Detectado | undefined
    try { const { detector } = await criarDetector(FORMATOS_FABRICANTE); a = (await detector.detect(bmp)).find((x) => x.rawValue?.trim()) } catch { /* sem leitor: segue só com os textos */ }
    const semCodigo = await imagemSemCodigo(bmp, bmp.width, bmp.height, a?.boundingBox ?? null)
    return { codigo: a ? { codigo: a.rawValue.trim(), formato: a.format ?? null } : null, semCodigo }
  } finally { bmp.close() }
}
