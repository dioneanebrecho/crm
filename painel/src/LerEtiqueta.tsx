import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AbaContexto } from './abas'
import { codigoLido } from './codigoEtiqueta'
import { bipeOk, LeitorCodigo } from './LeitorCodigo'

/** Botão que abre a câmera, lê uma etiqueta, entrega o código e fecha a câmera. Também desliga ao trocar de aba do painel. */
export default function LerEtiqueta({ onLer, abrirJa = false, rotulo = 'Ler etiqueta', classe = 'sec', formatos, onQuadro }: { onLer: (codigo: string) => void; abrirJa?: boolean; rotulo?: string; classe?: string; formatos?: string[]; onQuadro?: (quadro: Blob) => void }) {
  const { ativa } = useContext(AbaContexto)
  const [camera, setCamera] = useState(abrirJa)
  useEffect(() => { if (!ativa) setCamera(false) }, [ativa])
  // a câmera lê em laço: o callback precisa ser estável, senão a câmera reabre a cada leitura
  const avisar = useRef(onLer)
  avisar.current = onLer
  const aoLer = useCallback((lido: string) => { bipeOk(); setCamera(false); avisar.current(codigoLido(lido).trim()) }, [])
  return camera
    ? <LeitorCodigo onLer={aoLer} onFechar={() => setCamera(false)} ocupado={false} formatos={formatos} onQuadro={onQuadro} />
    : <button type="button" className={`ler-etiqueta ${classe}`} onClick={() => setCamera(true)}>{rotulo}</button>
}
