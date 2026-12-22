// O QR da etiqueta leva um link curto com o código da unidade: a câmera do celular abre a consulta da peça,
// e os campos de bipagem do painel usam só o código. Etiquetas antigas (QR só com o código) continuam valendo.
// O link usa # de propósito: funciona em qualquer hospedagem e o código não vai para o servidor web.
export const LINK_CONSULTA = 'https://crm.evoconecta.io/#p='

export const linkDaUnidade = (codigo: string) => LINK_CONSULTA + encodeURIComponent(codigo)

// Leitor USB configurado com teclado diferente do Windows troca "/", ":" e "=", então só o fim do link é exigido.
const LINK_LIDO = /^http.*evoconecta.{1,3}io.{1,2}#p.([a-z0-9._%-]+)$/i

/** Texto bipado ou digitado → código da unidade. O que não é link da etiqueta volta como veio. */
export function codigoLido(texto: string): string {
  const m = texto.trim().match(LINK_LIDO)
  if (!m) return texto
  try { return decodeURIComponent(m[1]) } catch { return m[1] }
}

/** Código da unidade no # do endereço (#p=305672-42-001), ou null se o endereço não é de consulta. */
export function codigoDoEndereco(hash: string): string | null {
  const m = hash.match(/^#p=([A-Za-z0-9._%-]{1,60})$/)
  if (!m) return null
  try { return decodeURIComponent(m[1]) } catch { return null }
}
