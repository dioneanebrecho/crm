import qrcode from 'qrcode-generator'

// ---------------------------------------------------------------- QR code
// Desenho usado no editor e na prévia dos modelos. A etiqueta impressa pelo navegador fica em etiquetaRolo.ts.
export function qrSvg(texto: string): string {
  const q = qrcode(0, 'M')
  q.addData(texto, 'Byte')
  q.make()
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
}

// ---------------------------------------------------------------- Código de barras Code 128 (subconjunto B: ASCII 32 a 126)
const PADROES = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132',
  '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212',
  '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311',
  '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212',
  '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113',
  '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]
const START_B = 104
const STOP = 106

export function code128Modulos(texto: string): string {
  const limpo = [...texto].map((c) => (c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126 ? c : '-')).join('')
  const valores = [START_B, ...[...limpo].map((c) => c.charCodeAt(0) - 32)]
  const soma = valores.reduce((s, v, i) => s + v * (i === 0 ? 1 : i), 0)
  valores.push(soma % 103, STOP)
  return valores.map((v) => PADROES[v]).join('')
}

export function code128Svg(texto: string): string {
  const larguras = code128Modulos(texto)
  const quieta = 10
  let x = quieta
  let barras = ''
  for (let i = 0; i < larguras.length; i++) {
    const w = Number(larguras[i])
    if (i % 2 === 0) barras += `<rect x="${x}" y="0" width="${w}" height="50"/>`
    x += w
  }
  const total = x + quieta
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 50" preserveAspectRatio="none" fill="#000" shape-rendering="crispEdges"><rect width="${total}" height="50" fill="#fff"/>${barras}</svg>`
}
