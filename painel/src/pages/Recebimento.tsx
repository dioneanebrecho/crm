import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Contexto } from '../App'
import { api, brl, type Local } from '../api'
import {
  abrirInventario, apiRecebimento, enviarFotoRecebimento, urlsAssinadas,
  type BuscaInventario, type BuscaSite, type CandidatoSite, type Captura, type Divergencia, type ItemInventario, type SkuSite, type Cenario, type CfgFornecedor, type DadosCaptura, type FontePreco, type FornecedorRec, type Foto,
  type LinhaCatalogo, type OrigemSugestao, type PrecoSugerido, type Recebimento as Rec, type RecebimentoResumo, type Sugestao,
  type DestinoFotos,
} from '../apiRecebimento'
import { abrirJanelaRolo, configRoloSalva, imprimirNaJanela, imprimirRolo, type Etiqueta } from '../etiquetaRolo'
import { acompanhar, DEPOIS, enviarDireto, EscolhaImpressora, ImprimirDireto, NAVEGADOR, useDestino } from '../impressaoDireta'
import type { Impressora } from '../apiImpressao'
import { tamLabel } from '../tamanhos'
import { apiGrupos } from '../apiGrupos'
import { ComboBusca, type OpcaoCombo } from '../ComboBusca'
import { MarcaInput } from '../CampoMarca'
import { bipeErro, bipeOk, FORMATOS_FABRICANTE, lerFotoEtiqueta } from '../LeitorCodigo'
import { lerEtiqueta, mesmaPalavra, resumoEtiqueta, termosDaEtiqueta, type LeituraEtiqueta } from '../ocrEtiqueta'
import LerEtiqueta from '../LerEtiqueta'
import { codigoLido } from '../codigoEtiqueta'
import { useEstadoTela } from '../abas'
import { Campo, Modal, Titulo, useCarregar, Vazio } from '../ui'

// Recebimento físico (pedido do recebimento por captura): a caixa chega, cada peça é bipada pelo coletor (que funciona
// como teclado) ou fotografada pela câmera do celular, o formulário se preenche pela base, por capturas anteriores ou pela
// planilha do fornecedor ou pelo site do fabricante (Edge Function recebimento-site), e "Salvar e imprimir" cria a peça e as
// unidades (em recebimento) e imprime a etiqueta do rolo 110 × 30 (o mesmo desenho e as mesmas medidas da aba Etiquetas da peça).
// Câmera: leitura ao vivo (getUserMedia, só em https) e foto da etiqueta (<input capture>, funciona por http na rede local).
// Inventário (0105a): a mesma sessão com cenário 'inventario' conta as peças já cadastradas. Bipa a etiqueta antiga (ou SKU,
// código de barras, referência, nome), confere a quantidade e "Salvar e imprimir" confere as unidades que já existem e cria só
// as que faltam (já disponíveis); as etiquetas novas saem para todas. Divergências mostra o que o sistema tem e não foi contado.

const CSS = `
.rf .cx { background: var(--card); border: 1px solid var(--borda); border-radius: 12px; padding: .8rem .9rem; margin: 0 0 .8rem; }
.rf .cx > h2 { margin: 0 0 .6rem; font-size: 1rem; display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; }
.rf .barra { display: flex; gap: .5rem; flex-wrap: wrap; align-items: center; margin: 0 0 .7rem; }
.rf .barra .fim { margin-left: auto; }
.rf .cards { display: grid; gap: .5rem; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); }
.rf .card { text-align: left; background: var(--card); border: 1px solid var(--borda); border-radius: 12px; padding: .7rem .8rem; cursor: pointer; color: var(--txt); display: grid; gap: .25rem; }
.rf .card:hover { border-color: var(--marca); }
.rf .card .l1 { display: flex; gap: .5rem; align-items: center; justify-content: space-between; font-weight: 700; }
.rf .mudo { color: var(--mudo); font-size: .84rem; }
.rf .st { padding: .1rem .55rem; border-radius: 999px; font-size: .72rem; font-weight: 700; white-space: nowrap; background: var(--card2); color: var(--mudo); }
.rf .st.ok { background: rgba(92,201,138,.16); color: var(--ok); } .rf .st.pend { background: rgba(232,179,75,.18); color: var(--aviso); }
.rf .st.x { background: var(--erro-bg); color: var(--erro); } .rf .st.i { background: var(--marca-suave); color: var(--txt); }
.rf .cont { display: flex; gap: .4rem; flex-wrap: wrap; }
.rf .cont span { background: var(--card2); border-radius: 8px; padding: .2rem .55rem; font-size: .82rem; } .rf .cont strong { font-variant-numeric: tabular-nums; }
.rf .codigo { display: flex; gap: .4rem; align-items: stretch; }
.rf .codigo input { flex: 1; font-size: 1.15rem; padding: .65rem .75rem; font-family: ui-monospace, monospace; letter-spacing: .03em; }
.rf .cam { display: flex; gap: .4rem; flex-wrap: wrap; margin: .5rem 0 0; }
.rf .cam label.botao-cam { display: inline-flex; align-items: center; gap: .35rem; padding: .5rem .8rem; border-radius: 10px; border: 1px solid var(--borda); background: var(--card2); cursor: pointer; font-weight: 600; font-size: .9rem; }
.rf .cam input[type=file] { display: none; }
.rf .origem { display: inline-flex; align-items: center; gap: .3rem; padding: .15rem .6rem; border-radius: 999px; font-size: .78rem; font-weight: 700; }
.rf .origem.base { background: rgba(92,201,138,.16); color: var(--ok); } .rf .origem.captura_anterior { background: var(--marca-suave); color: var(--txt); }
.rf .origem.planilha { background: rgba(79,182,215,.18); color: var(--txt); } .rf .origem.nenhuma { background: var(--card2); color: var(--mudo); }
.rf .g { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .55rem .7rem; margin: .6rem 0; align-items: start; }
.rf .g > .s2 { grid-column: span 2; }
@media (min-width: 900px) { .rf .g { grid-template-columns: repeat(4, minmax(0, 1fr)); } .rf .g > .s4 { grid-column: span 4; } }
@media (max-width: 899px) { .rf .g > .s4 { grid-column: span 2; } }
.rf .g .campo > span { font-size: .74rem; }
.rf .tams { display: flex; gap: .3rem; flex-wrap: wrap; align-items: center; }
.rf .tams button { min-width: 2.6rem; padding: .45rem .5rem; }
.rf .tams button.sel { border-color: var(--marca); background: var(--marca); color: var(--on-marca); }
.rf .tams input { width: 5.5rem; }
.rf .linha { display: flex; gap: .4rem; align-items: center; flex-wrap: wrap; }
.rf .linha > input, .rf .linha > select { flex: 1 1 6rem; min-width: 0; }
.rf .chk { display: inline-flex; gap: .35rem; align-items: center; font-size: .85rem; }
.rf .sug { display: flex; gap: .35rem; flex-wrap: wrap; margin-top: .3rem; }
.rf .sug button { font-size: .8rem; padding: .25rem .55rem; }
.rf .eco { font-size: .85rem; color: var(--ok); font-weight: 700; }
.rf .acoes-cap { display: flex; gap: .5rem; flex-wrap: wrap; margin-top: .6rem; }
.rf .acoes-cap .prim { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; padding: .75rem 1rem; font-size: 1.02rem; font-weight: 700; }
.rf .falha-imp { display: flex; gap: .6rem; align-items: center; justify-content: space-between; }
.rf .falha-imp span { min-width: 0; overflow-wrap: anywhere; } .rf .falha-imp button { flex: none; }
.rf .fotos { display: flex; gap: .35rem; flex-wrap: wrap; margin-top: .4rem; }
.rf .fotos .ft { position: relative; }
.rf .fotos img, .rf .thumb { width: 64px; height: 64px; object-fit: cover; border-radius: 8px; border: 1px solid var(--borda); background: var(--card2); display: block; }
.rf .fotos .ft small { position: absolute; left: 2px; bottom: 2px; font-size: .62rem; background: rgba(0,0,0,.6); color: #fff; padding: 0 .25rem; border-radius: 4px; }
.rf .fotos .ft button { position: absolute; right: -6px; top: -6px; padding: 0 .35rem; border-radius: 999px; font-size: .75rem; line-height: 1.3; }
.rf .cap { display: grid; grid-template-columns: 64px 1fr; gap: .6rem; padding: .55rem 0; border-top: 1px solid var(--borda); }
.rf .cap:first-of-type { border-top: 0; }
.rf .cap .nm { font-weight: 700; display: flex; gap: .4rem; flex-wrap: wrap; align-items: center; }
.rf .cap .un { display: flex; gap: .25rem; flex-wrap: wrap; margin-top: .2rem; }
.rf .cap .un code { background: var(--card2); border-radius: 6px; padding: 0 .35rem; font-size: .78rem; }
.rf .cap .ac { display: flex; gap: .3rem; flex-wrap: wrap; margin-top: .3rem; }
.rf .cap .ac button { font-size: .8rem; padding: .25rem .6rem; }
.rf .aviso { padding: .5rem .7rem; border-radius: 8px; font-size: .88rem; margin: .4rem 0; background: var(--marca-suave); }
.rf .aviso.ok { background: rgba(92,201,138,.16); }
.rf .resultados { list-style: none; margin: .3rem 0 0; padding: 0; max-height: 260px; overflow-y: auto; border: 1px solid var(--borda); border-radius: 8px; }
.rf .resultados li button, .modal .resultados li button { width: 100%; text-align: left; border: 0; border-radius: 0; background: transparent; padding: .5rem .7rem; color: var(--txt); }
.rf .resultados li button:hover, .modal .resultados li button:hover { background: var(--card2); }
.modal .resultados { list-style: none; margin: .3rem 0 0; padding: 0; max-height: 260px; overflow-y: auto; border: 1px solid var(--borda); border-radius: 8px; }
.modal .mapa { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: .5rem; }
.modal .prev { font-size: .8rem; }
.modal .site-lista { list-style: none; margin: .5rem 0 0; padding: 0; display: grid; gap: .4rem; }
.modal .site-item { display: grid; grid-template-columns: 72px 1fr; gap: .6rem; padding: .5rem; border: 1px solid var(--borda); border-radius: 10px; cursor: pointer; text-align: left; background: var(--card); color: var(--txt); width: 100%; }
.modal .site-item.sel { border-color: var(--marca); background: var(--marca-suave); }
.modal .site-item img, .modal .site-item .sem { width: 72px; height: 96px; object-fit: cover; border-radius: 8px; background: var(--card2); }
.modal .site-fotos { display: flex; gap: .4rem; flex-wrap: wrap; margin: .4rem 0; }
.modal .site-fotos button { padding: 0; border: 2px solid transparent; border-radius: 8px; background: none; }
.modal .site-fotos button.sel { border-color: var(--marca); }
.modal .site-fotos img { width: 64px; height: 84px; object-fit: cover; border-radius: 6px; display: block; }
.modal .confere { color: var(--ok); font-weight: 700; font-size: .85rem; }
.modal .site-item .preco { font-size: 1.05rem; font-weight: 700; }
.modal .site-det { display: grid; gap: .5rem; padding: .5rem .2rem .8rem; }
.modal .site-det .usar { min-height: 52px; font-size: 1.05rem; font-weight: 700; }
.modal .site-det .abrir { font-size: .85rem; justify-self: start; }
@media (max-width: 768px) { .modal .site-item { grid-template-columns: 96px 1fr; min-height: 120px; } .modal .site-item img, .modal .site-item .sem { width: 96px; height: 128px; }
  .modal .site-fotos img { width: 84px; height: 112px; } .modal .site button, .modal .site select, .modal .site input { min-height: 48px; } }
.modal .site-item .origem { font-size: .7rem; padding: .05rem .4rem; border-radius: 999px; border: 1px solid var(--borda); vertical-align: middle; }
.modal .site-item .origem.planilha { background: var(--card2); }
.modal .site-desc summary { cursor: pointer; font-size: .9rem; }
.modal .site-desc p { white-space: pre-line; font-size: .88rem; margin: .4rem 0; max-height: 14rem; overflow: auto; }
.rf .nao-achado { border: 2px solid var(--aviso); border-radius: 12px; padding: .7rem .8rem; margin: .6rem 0; display: grid; gap: .5rem; background: var(--card); scroll-margin-top: .5rem; }
.rf .nao-achado .t { font-weight: 700; }
.rf .nao-achado .lido { text-align: left; background: var(--card2); border: 1px dashed var(--borda); border-radius: 10px; padding: .5rem .6rem; color: var(--txt); font-size: .95rem; }
.rf .nao-achado .prim { min-height: 52px; font-size: 1.05rem; font-weight: 700; }
.rf .nao-achado .corr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .4rem; }
.rf .resumo-sessao { display: flex; gap: .4rem; flex-wrap: wrap; align-items: center; margin: 0 0 .6rem; }
.rf .grade-site { display: flex; gap: .35rem; flex-wrap: wrap; margin-bottom: .35rem; }
.rf .grade-site button { min-width: 3.4rem; min-height: 48px; font-weight: 700; display: grid; line-height: 1.1; }
.rf .grade-site button small { font-weight: 400; font-size: .7rem; opacity: .8; }
.rf .grade-site button.sel { border-color: var(--marca); background: var(--marca); color: var(--on-marca); }
.rf .un code.ok { outline: 1px solid var(--ok); }
.rf .card.inv { border-left: 4px solid var(--marca); }
.rf .tag-inv { background: var(--marca); color: var(--on-marca); border-radius: 999px; padding: .05rem .5rem; font-size: .72rem; font-weight: 700; }
/* inventário: um campo, cartões grandes, quantidade com − e + */
.rf .inv-busca { display: flex; gap: .4rem; }
.rf .inv-busca input { flex: 1; min-width: 0; font-size: 1.2rem; padding: .75rem .8rem; }
.rf .inv-cam { display: flex; gap: .4rem; flex-wrap: wrap; margin-top: .5rem; }
.rf .inv-cam > *, .rf .inv-cam .ler-etiqueta { flex: 1 1 140px; }
.rf .inv-cam label.botao-cam { justify-content: center; }
.rf .inv-cam .leitor, .rf .cam .leitor { flex: 1 0 100%; }
@media (max-width: 768px) { .rf .inv-cam > *, .rf .cam > *, .rf .inv-cam .ler-etiqueta, .rf .cam .ler-etiqueta { flex: 1 1 100%; } .rf .cam label.botao-cam { justify-content: center; } }
.rf .itens { display: grid; gap: .5rem; margin-top: .6rem; }
.rf .item { display: grid; grid-template-columns: 56px 1fr auto; gap: .6rem; align-items: center; text-align: left; width: 100%; padding: .7rem; border-radius: 12px; border: 1px solid var(--borda); background: var(--card2); color: var(--txt); min-height: 64px; }
.rf .item.sel { border-color: var(--marca); background: var(--marca-suave); }
.rf .item .tam { font-size: 1.25rem; font-weight: 800; text-align: center; background: var(--card); border-radius: 10px; padding: .4rem 0; }
.rf .item .qt { text-align: right; font-size: .8rem; color: var(--mudo); }
.rf .item .qt strong { display: block; font-size: 1.15rem; color: var(--txt); }
.rf .qtd { display: flex; align-items: center; gap: .5rem; }
.rf .qtd button { width: 3.2rem; height: 3.2rem; font-size: 1.5rem; font-weight: 800; padding: 0; border-radius: 12px; }
.rf .qtd input { width: 5rem; height: 3.2rem; text-align: center; font-size: 1.5rem; font-weight: 800; }
.rf .resultado { font-size: 1.05rem; font-weight: 700; padding: .6rem .8rem; border-radius: 10px; background: rgba(92,201,138,.16); margin-top: .6rem; }
.rf .div-l { padding: .55rem 0; border-top: 1px solid var(--borda); }
.rf .div-l:first-of-type { border-top: 0; }
.rf .div-l code { background: var(--card2); border-radius: 6px; padding: 0 .35rem; font-size: .8rem; margin: .15rem .2rem 0 0; display: inline-block; }
/* celular: alvos de toque de 44 px, botão principal preso no rodapé, menos colunas */
@media (pointer: coarse), (max-width: 640px) {
  .rf button, .rf select, .rf input:not([type=checkbox]):not([type=radio]), .rf label.botao-cam { min-height: 44px; }
  .rf .chk { min-height: 44px; font-size: .92rem; }
  .rf .chk input { width: 22px; height: 22px; }
  .rf .tams button { min-width: 3rem; font-size: 1rem; }
  .rf .cap .ac button { font-size: .9rem; padding: .45rem .8rem; }
  .rf .acoes-cap { position: sticky; bottom: 0; z-index: 5; background: var(--card); padding: .5rem 0 calc(.5rem + env(safe-area-inset-bottom)); margin-bottom: 0; }
  .rf .acoes-cap .prim { font-size: 1.1rem; min-height: 52px; }
  .rf .cards { grid-template-columns: 1fr; }
  .rf .barra > * { flex: 1 1 auto; }
  .rf .barra .fim { margin-left: 0; }
}
@media (max-width: 480px) { .rf .g { grid-template-columns: 1fr; } .rf .g > .s2, .rf .g > .s4 { grid-column: span 1; } }
`

const CENARIO: Record<Cenario, string> = { xml: 'Com NF-e (XML)', simbolica: 'Nota simbólica', sem_nota: 'Sem nota', inventario: 'Inventário' }
const CENARIO_NOTA = Object.entries(CENARIO).filter(([k]) => k !== 'inventario')
const STATUS_REC: Record<string, [string, string]> = { aberta: ['Em captura', 'pend'], capturada: ['Finalizada', 'i'], conciliada: ['Conciliada', 'ok'], cancelada: ['Cancelada', 'x'] }
const STATUS_CAP: Record<string, [string, string]> = { capturada: ['Pendente', 'pend'], revisada: ['Revisada', 'i'], etiquetada: ['Etiquetada', 'ok'], conciliada: ['Conciliada', 'ok'], descartada: ['Descartada', 'x'] }
const ORIGEM: Record<OrigemSugestao, string> = { base: 'Já cadastrada', captura_anterior: 'Captura anterior', planilha: 'Planilha do fornecedor', nenhuma: 'Sem sugestão' }
const FONTE: Record<FontePreco, string> = { etiqueta: 'Etiqueta', planilha: 'Planilha', site: 'Site', manual: 'Manual' }
// "U" na tela, "UNICO" no banco: é o valor de tamanho único do catálogo (entra no código da variação, só ASCII).
const TAMANHOS: [string, string][] = [['PP', 'PP'], ['P', 'P'], ['M', 'M'], ['G', 'G'], ['GG', 'GG'], ['XG', 'XG'], ['U', 'UNICO']]

const lembrar = (chave: string, valor?: string): string | null => {
  try { if (valor !== undefined) { localStorage.setItem(chave, valor); return valor } return localStorage.getItem(chave) } catch { return null }
}
const num = (v: string): number | null => {
  let t = v.trim().replace(/^R\$\s*/i, '')
  if (t === '') return null
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
const txt = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','))
const dh = (v: string | null | undefined) => (v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const tipoPorCodigo = (c: string): string | null => (/^\d{13}$/.test(c) ? 'ean_13' : /^\d{8}$/.test(c) ? 'ean_8' : /^\d{12}$/.test(c) ? 'upc_a' : c ? 'code_128' : null)
const temPapel = (ctx: Contexto, ...p: string[]) => ctx.papeis.some((x) => x === 'superadmin' || p.includes(x))
const msg = (e: unknown) => (e as Error)?.message ?? String(e)
const ehUrl = (p: string) => /^https?:\/\//.test(p)
export const tamanhoDoSite = (t: string | null | undefined) => {
  const x = (t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, '')
  return x === 'U' || x === 'UNICO' || x === 'TAMANHOUNICO' ? 'UNICO' : x.slice(0, 8)
}

// Etiquetas do rolo: enviadas para a impressora da loja (o banco registra) ou impressas pelo navegador (o banco não registra).
// Este aparelho lembra o que já imprimiu em cada recebimento, para o botão "Imprimir não impressas".
const chaveImpressas = (rec: string) => `rec_impressas_${rec}`
function lerImpressas(rec: string): Set<string> { try { return new Set(JSON.parse(lembrar(chaveImpressas(rec)) ?? '[]') as string[]) } catch { return new Set() } }
function desmarcarImpressas(rec: string, ids: string[]) { const s = lerImpressas(rec); ids.forEach((i) => s.delete(i)); lembrar(chaveImpressas(rec), JSON.stringify([...s])) }
function marcarImpressas(rec: string, ids: string[]) { const s = lerImpressas(rec); ids.forEach((i) => s.add(i)); lembrar(chaveImpressas(rec), JSON.stringify([...s])) }
const etiquetasDe = (c: Captura, so?: Set<string>): (Etiqueta & { id: string })[] => c.unidades.filter((u) => !so || so.has(u.id))
  .map((u) => ({ id: u.id, codigo: u.codigo, titulo: c.nome ?? '', tamanho: tamLabel(c.tamanho ?? ''), preco: c.preco_venda == null ? null : brl(c.preco_venda) }))
/** Imprime as etiquetas que acabaram de nascer. `janela` é a do navegador, aberta no clique. Devolve a frase para o aviso da tela. */
async function imprimirNovas(empresa: string, rec: string, lista: (Etiqueta & { id: string })[], saida: Saida, janela: Window | null, aoFalhar: (m: string) => void): Promise<string> {
  const ids = lista.map((x) => x.id)
  if (saida.impressora) {
    try {
      const { lote, texto } = await enviarDireto(empresa, ids, saida.impressora, 'recebimento', 'etiqueta impressa ao salvar no recebimento')
      marcarImpressas(rec, ids)
      const nome = saida.impressora.nome
      // continua a bipagem; se a impressora falhar, a etiqueta volta para “Imprimir não impressas”
      void acompanhar(empresa, lote).then((s) => { if (s?.status === 'erro') { desmarcarImpressas(rec, ids); aoFalhar(`Não imprimiu em ${nome}: ${s.erro ?? 'erro na impressora'}. Use “Imprimir não impressas”.`) } })
      return texto
    } catch (e) { return `A etiqueta não foi enviada: ${msg(e)} Use “Imprimir não impressas”.` }
  }
  if (saida.destino === DEPOIS) return 'Etiqueta para imprimir depois (“Imprimir não impressas”).'
  if (!janela || janela.closed) return BLOQUEADA
  const { medidas, rodape } = configRoloSalva(empresa)
  imprimirNaJanela(janela, lista, medidas, rodape); marcarImpressas(rec, ids)
  return 'Etiqueta enviada para a impressão.'
}
interface Saida { destino: string; impressora: Impressora | null }
const abrirSeNavegador = (s: Saida) => {
  const w = s.destino === NAVEGADOR ? abrirJanelaRolo() : null
  w?.document.write('<p style="font-family:sans-serif">Gerando as etiquetas…</p>')
  return w
}
/** Texto do botão de salvar: quem bipa vê para onde a etiqueta vai. */
const rotuloSalvar = (s: Saida, depois: string) => s.impressora
  ? `Salvar e imprimir em ${s.impressora.nome}${s.impressora.online === false ? ' (desligada)' : ''}`
  : s.destino === DEPOIS ? depois : 'Salvar e imprimir'
/** Imprime já (chamar no clique). Devolve false se o navegador bloqueou a janela. */
function imprimirAgora(empresa: string, rec: string, lista: (Etiqueta & { id: string })[]): boolean {
  if (!lista.length) return true
  const { medidas, rodape } = configRoloSalva(empresa)
  if (!imprimirRolo(lista, medidas, rodape)) return false
  marcarImpressas(rec, lista.map((e) => e.id))
  return true
}
const BLOQUEADA = 'O navegador bloqueou a janela de impressão. Libere pop-ups para este endereço e use “Imprimir não impressas”.'

export default function Recebimento({ ctx }: { ctx: Contexto }) {
  const [aberto, setAberto] = useEstadoTela<string | null>('recebimento.aberto', null)
  const nivel = ctx.perm === null ? 'editar' : (ctx.perm['recebimento'] ?? ctx.perm['entrada_compra'])
  const pode = nivel === 'editar' && temPapel(ctx, 'admin', 'gestor', 'rentabilidade', 'expedicao')
  // Peças › Inventário abre (ou retoma) a sessão de inventário com esta tela já aberta
  useEffect(() => {
    const h = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id) setAberto(id) }
    window.addEventListener('ane:recebimento-abrir', h)
    return () => window.removeEventListener('ane:recebimento-abrir', h)
  }, [setAberto])
  return (
    <div className="rf">
      <style>{CSS}</style>
      {aberto
        ? <Sessao key={aberto} ctx={ctx} id={aberto} pode={pode} onVoltar={() => setAberto(null)} />
        : <Lista ctx={ctx} pode={pode} onAbrir={setAberto} />}
    </div>
  )
}

/* ───────────── Lista de sessões ───────────── */

function Lista({ ctx, pode, onAbrir }: { ctx: Contexto; pode: boolean; onAbrir: (id: string) => void }) {
  const [status, setStatus] = useEstadoTela<string>('recebimento.status', 'aberta')
  const lista = useCarregar(() => apiRecebimento.listar(ctx.empresa, status || null), [ctx.empresa, status])
  const [novo, setNovo] = useState(false)
  const [cfg, setCfg] = useState<'escolher' | FornecedorRec | null>(null)
  const [abrindoInv, setAbrindoInv] = useState(false)
  const [erroInv, setErroInv] = useState<string | null>(null)
  async function inventario() {
    setErroInv(null); setAbrindoInv(true)
    try { await abrirInventario(ctx.empresa) } catch (e) { setErroInv(msg(e)) } finally { setAbrindoInv(false) }
  }
  return (
    <>
      <Titulo ajuda={<>A caixa chegou e a nota ainda não (ou nem vai chegar)? Abra um recebimento, bipe ou fotografe cada peça e imprima a etiqueta na hora. As unidades ficam “em recebimento” (não vendáveis) até a conciliação com a nota, a menos que um admin ou gestor libere a venda antes.</>}>Recebimento físico</Titulo>
      <div className="barra">
        {pode && <button onClick={() => setNovo(true)}>+ Novo recebimento</button>}
        {pode && <button className="sec" disabled={abrindoInv} onClick={() => void inventario()} title="Retoma o inventário aberto ou abre um novo">📋 {abrindoInv ? 'Abrindo…' : 'Inventário'}</button>}
        <button className="sec" onClick={() => setCfg('escolher')}>Configurar fornecedor</button>
        <select className="fim" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Situação">
          <option value="aberta">Em captura</option><option value="capturada">Finalizados</option><option value="conciliada">Conciliados</option>
          <option value="cancelada">Cancelados</option><option value="">Todos</option>
        </select>
        <button className="sec" onClick={lista.recarregar}>Atualizar</button>
      </div>
      {lista.erro && <div className="erro" role="alert">{lista.erro}</div>}
      {erroInv && <div className="erro" role="alert">{erroInv}</div>}
      {lista.carregando && !lista.dados && <p className="sub">Carregando…</p>}
      {lista.dados && lista.dados.length === 0 && <Vazio titulo="Nenhum recebimento aqui" texto="Abra um recebimento quando a caixa do fornecedor chegar." />}
      {lista.dados && lista.dados.length > 0 && (
        <div className="cards">
          {lista.dados.map((r: RecebimentoResumo) => (
            <button key={r.id} type="button" className={`card${r.cenario === 'inventario' ? ' inv' : ''}`} onClick={() => onAbrir(r.id)}>
              <span className="l1"><span>{r.cenario === 'inventario' ? <><span className="tag-inv">Inventário</span> #{r.numero}{r.fornecedor_nome ? ` · ${r.fornecedor_nome}` : ''}</> : <>#{r.numero} · {r.fornecedor_nome ?? 'Sem fornecedor'}</>}</span><span className={`st ${STATUS_REC[r.status]?.[1] ?? ''}`}>{STATUS_REC[r.status]?.[0] ?? r.status}</span></span>
              <span className="mudo">{CENARIO[r.cenario]} · {dh(r.criado_em)}{r.qtd_caixas ? ` · ${r.qtd_caixas} caixa(s)` : ''}{r.liberar_venda_antes_conciliar ? ' · venda liberada' : ''}</span>
              <span className="cont"><span><strong>{r.pecas}</strong> peças</span><span><strong>{r.etiquetadas}</strong> {r.cenario === 'inventario' ? 'contadas' : 'etiquetadas'}</span><span><strong>{r.pendentes}</strong> pendentes</span></span>
            </button>))}
        </div>)}
      {novo && <ModalNovo ctx={ctx} onFechar={() => setNovo(false)} onAberto={(id) => { setNovo(false); onAbrir(id) }} />}
      {cfg === 'escolher' && (
        <Modal titulo="Configurar fornecedor" onFechar={() => setCfg(null)}>
          <SeletorFornecedor ctx={ctx} valor={null} onEscolher={(f) => f && setCfg(f)} autoFocus />
        </Modal>)}
      {cfg && cfg !== 'escolher' && <ModalFornecedor ctx={ctx} parceiro={cfg.id} nome={cfg.nome} onFechar={() => setCfg(null)} onSalvo={() => { setCfg(null); lista.recarregar() }} />}
    </>
  )
}

function SeletorFornecedor({ ctx, valor, onEscolher, autoFocus }: { ctx: Contexto; valor: FornecedorRec | null; onEscolher: (f: FornecedorRec | null) => void; autoFocus?: boolean }) {
  const [busca, setBusca] = useState('')
  const [atraso, setAtraso] = useState('')
  useEffect(() => { const t = setTimeout(() => setAtraso(busca), 250); return () => clearTimeout(t) }, [busca])
  const r = useCarregar(() => apiRecebimento.fornecedores(ctx.empresa, atraso), [ctx.empresa, atraso])
  if (valor) {
    return <div className="linha"><strong style={{ flex: 1 }}>{valor.nome}</strong><button type="button" className="sec" onClick={() => onEscolher(null)}>Trocar</button></div>
  }
  return (
    <div>
      <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar fornecedor pelo nome…" autoFocus={autoFocus} aria-label="Buscar fornecedor" style={{ width: '100%' }} />
      {r.erro && <div className="erro">{r.erro}</div>}
      <ul className="resultados">
        {(r.dados ?? []).map((f) => (
          <li key={f.id}><button type="button" onClick={() => onEscolher(f)}>
            <strong>{f.nome}</strong>{f.tem_cfg ? <span className="mudo"> · {f.cenario_padrao ? CENARIO[f.cenario_padrao] : ''}{f.marca_padrao ? ` · marca ${f.marca_padrao}` : ''}</span> : <span className="mudo"> · sem configuração</span>}
          </button></li>))}
        {r.dados && r.dados.length === 0 && <li className="mudo" style={{ padding: '.5rem .7rem' }}>Nenhum fornecedor encontrado. Cadastre em Parceiros com o papel Fornecedor.</li>}
      </ul>
    </div>
  )
}

function ModalNovo({ ctx, onFechar, onAberto }: { ctx: Contexto; onFechar: () => void; onAberto: (id: string) => void }) {
  const locais = useCarregar(() => api.locais(ctx.empresa), [ctx.empresa])
  const [forn, setForn] = useState<FornecedorRec | null>(null)
  const [cenario, setCenario] = useState<Cenario>('simbolica')
  const [local, setLocal] = useState('')
  const [caixas, setCaixas] = useState('')
  const [obs, setObs] = useState('')
  const [liberar, setLiberar] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  const gestor = temPapel(ctx, 'admin', 'gestor')
  const ativos = (locais.dados ?? []).filter((l: Local) => l.ativo)
  const localId = local || (ativos.find((l) => l.vendavel) ?? ativos[0])?.id || ''
  const escolher = (f: FornecedorRec | null) => { setForn(f); if (f?.cenario_padrao) setCenario(f.cenario_padrao) }
  async function abrir() {
    setErro(null); setEnviando(true)
    try {
      const r = await apiRecebimento.abrir(ctx.empresa, {
        fornecedor_parceiro_id: forn?.id ?? null, cenario, local_id: localId || null,
        qtd_caixas: caixas.trim() ? Number(caixas) : null, observacao: obs.trim() || null, ...(gestor ? { liberar_venda_antes_conciliar: liberar } : {}),
      })
      onAberto(r.id)
    } catch (e) { setErro(msg(e)) } finally { setEnviando(false) }
  }
  return (
    <Modal titulo="Novo recebimento" onFechar={onFechar}>
      <div className="form">
        <Campo rotulo="Fornecedor"><SeletorFornecedor ctx={ctx} valor={forn} onEscolher={escolher} autoFocus /></Campo>
        <Campo rotulo="Cenário da nota" dica={forn?.cenario_padrao ? 'Veio da configuração do fornecedor.' : 'Com NF-e: a conciliação com o XML fecha o custo depois.'}>
          <select value={cenario} onChange={(e) => setCenario(e.target.value as Cenario)}>{CENARIO_NOTA.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Campo>
        <Campo rotulo="Local do estoque">
          <select value={localId} onChange={(e) => setLocal(e.target.value)}>{ativos.map((l) => <option key={l.id} value={l.id}>{l.nome}{l.vendavel ? '' : ' (não vendável)'}</option>)}</select>
        </Campo>
        <Campo rotulo="Número de caixas"><input type="number" min={0} inputMode="numeric" value={caixas} onChange={(e) => setCaixas(e.target.value)} /></Campo>
        <Campo rotulo="Observação"><input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Opcional" /></Campo>
        {gestor && (
          <label className="chk"><input type="checkbox" checked={liberar} onChange={(e) => setLiberar(e.target.checked)} />
            Liberar venda antes da conciliação (as unidades já nascem disponíveis)</label>)}
        {erro && <div className="erro" role="alert">{erro}</div>}
        <div className="acoes">
          <button type="button" className="sec" onClick={onFechar}>Cancelar</button>
          <button type="button" disabled={enviando || !localId} onClick={() => void abrir()}>{enviando ? 'Abrindo…' : 'Abrir recebimento'}</button>
        </div>
      </div>
    </Modal>
  )
}

/* ───────────── Sessão ───────────── */

interface Form {
  id: string | null; codigo: string; tipo_codigo: string | null; fotos: Foto[]; referencia: string; nome: string; marca: string
  grupo_id: string; tipo_grade_id: string | null; tamanho: string; cor: string; atributos: Record<string, string>; condicao: 'nova' | 'usada'; qtd: string
  preco_original: string; preco_original_fonte: FontePreco | ''; preco_original_url: string; custo: string; custo_provisorio: boolean; preco_venda: string
  exibir: boolean; origem: OrigemSugestao | null; peca_id: string | null; variacao_id: string | null
  descricao: string
  grade: SkuSite[]; ean_site: string   // grade publicada no site do fabricante (tamanho → EAN) e o EAN do site do tamanho escolhido
}
const vazio = (cfg: CfgFornecedor | null): Form => ({
  id: null, codigo: '', tipo_codigo: null, fotos: [], referencia: '', nome: '', marca: cfg?.marca_padrao ?? '', grupo_id: '', tipo_grade_id: null,
  tamanho: '', cor: '', atributos: {}, condicao: 'nova', qtd: '1', preco_original: '', preco_original_fonte: '', preco_original_url: '',
  custo: '', custo_provisorio: true, preco_venda: '', exibir: cfg?.exibir_preco_original ?? true, origem: null, peca_id: null, variacao_id: null,
  grade: [], ean_site: '', descricao: '',
})
const daCaptura = (c: Captura): Form => ({
  id: c.id, codigo: c.codigo_barras ?? '', tipo_codigo: c.tipo_codigo, fotos: c.fotos ?? [], referencia: c.referencia_fabricante ?? '', nome: c.nome ?? '',
  marca: c.marca ?? '', grupo_id: c.grupo_id ?? '', tipo_grade_id: c.tipo_grade_id, tamanho: c.tamanho ?? '', cor: c.cor ?? '', atributos: c.atributos ?? {},
  condicao: c.condicao ?? 'nova', qtd: String(c.qtd ?? 1), preco_original: txt(c.preco_original), preco_original_fonte: c.preco_original_fonte ?? '',
  preco_original_url: c.preco_original_url ?? '', custo: txt(c.custo_unit), custo_provisorio: c.custo_provisorio, preco_venda: txt(c.preco_venda),
  exibir: c.exibir_preco_original, origem: c.origem_sugestao, peca_id: c.peca_id, variacao_id: c.variacao_id,
  grade: [], ean_site: (c.leitura as { ean_site?: string } | null)?.ean_site ?? '', descricao: c.descricao ?? '',
})
const paraDados = (f: Form): DadosCaptura => ({
  codigo_barras: f.codigo.trim() || null, tipo_codigo: f.tipo_codigo ?? tipoPorCodigo(f.codigo.trim()), fotos: f.fotos,
  referencia_fabricante: f.referencia.trim() || null, nome: f.nome.trim() || null, marca: f.marca.trim() || null, grupo_id: f.grupo_id || null,
  tipo_grade_id: f.tipo_grade_id, tamanho: f.tamanho.trim() || null, cor: f.cor.trim() || null, atributos: f.atributos, condicao: f.condicao,
  qtd: Math.max(1, Math.min(200, Number(f.qtd) || 1)), preco_original: num(f.preco_original), preco_original_fonte: f.preco_original_fonte || (num(f.preco_original) ? 'manual' : null),
  preco_original_url: f.preco_original_url.trim() || null, custo_unit: num(f.custo), custo_provisorio: f.custo_provisorio, preco_venda: num(f.preco_venda),
  exibir_preco_original: f.exibir, origem_sugestao: f.origem, peca_id: f.peca_id, variacao_id: f.variacao_id, descricao: f.descricao.trim() || null,
  ...(f.ean_site ? { leitura: { ean_site: f.ean_site } } : {}),
})
/** Tamanho tocado na grade do site: define tamanho e cor; o EAN do site vira o código da peça (sem código bipado) ou fica como código adicional. */
function escolherDaGrade(f: Form, k: SkuSite): Form {
  const cod = f.codigo.trim()
  return {
    ...f, tamanho: tamanhoDoSite(k.tamanho), cor: k.cor ?? f.cor,
    ...(k.ean && !cod ? { codigo: k.ean, tipo_codigo: tipoPorCodigo(k.ean), ean_site: '' } : { ean_site: k.ean && k.ean !== cod ? k.ean : '' }),
  }
}
const rotuloSku = (k: SkuSite, grade: SkuSite[]) => {
  const cores = new Set(grade.map((x) => x.cor).filter(Boolean))
  return { tam: k.tamanho ?? '', cor: cores.size > 1 ? k.cor : null }
}
function GradeSite({ grade, tamanho, cor, onEscolher }: { grade: SkuSite[]; tamanho: string; cor: string; onEscolher: (k: SkuSite) => void }) {
  if (!grade.length) return null
  return (
    <div className="grade-site" role="group" aria-label="Grade do site">
      {grade.map((k) => {
        const r = rotuloSku(k, grade)
        const sel = tamanhoDoSite(k.tamanho) === tamanho && (!r.cor || r.cor === cor)
        return <button key={k.nome || `${k.tamanho}-${k.cor}`} type="button" className={sel ? 'sel' : 'sec'} title={k.ean ? `EAN ${k.ean}` : undefined} onClick={() => onEscolher(k)}>
          {r.tam}{r.cor && <small>{r.cor}</small>}{k.disponivel === false && <small>esgotado</small>}</button>
      })}
    </div>)
}
const faltando = (f: Form, inv = false) => [!f.nome.trim() && 'nome', !f.grupo_id && !f.peca_id && !f.variacao_id && 'grupo', !f.tamanho.trim() && 'tamanho',
  !inv && num(f.custo) == null && 'custo', !num(f.preco_venda) && 'preço de venda'].filter(Boolean) as string[]

function Sessao({ ctx, id, pode, onVoltar }: { ctx: Contexto; id: string; pode: boolean; onVoltar: () => void }) {
  const r = useCarregar(() => apiRecebimento.obter(ctx.empresa, id), [ctx.empresa, id])
  // impressora da loja, este navegador ou depois; a escolha fica lembrada neste aparelho
  const saida = useDestino(ctx.empresa, { depois: true })
  const [direto, setDireto] = useState<(Etiqueta & { id: string })[] | null>(null)
  const [versaoImp, setVersaoImp] = useState(0)
  const [falhaImp, setFalhaImp] = useState<string | null>(null)   // a impressora falhou depois do salvar
  const [editar, setEditar] = useState<Captura | null>(null)
  const [cfgAberta, setCfgAberta] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [versaoDiv, setVersaoDiv] = useState(0)
  const d = r.dados

  if (r.erro && !d) return <><button className="link" onClick={onVoltar}>← Recebimentos</button><div className="erro" role="alert">{r.erro}</div></>
  if (!d) return <p className="sub">Carregando…</p>

  const ativasCap = d.capturas.filter((c) => c.status !== 'descartada')
  const pecas = ativasCap.reduce((s, c) => s + c.qtd, 0)
  const etiquetadas = ativasCap.filter((c) => c.status === 'etiquetada' || c.status === 'conciliada').reduce((s, c) => s + c.qtd, 0)
  const pendentes = ativasCap.filter((c) => c.status === 'capturada' || c.status === 'revisada').length
  const emRecebimento = d.capturas.some((c) => c.unidades.some((u) => u.estado === 'em_recebimento'))
  const capturando = d.status === 'aberta' && pode
  const inv = d.cenario === 'inventario'
  const podeCfg = temPapel(ctx, 'admin', 'gestor', 'rentabilidade')
  const jaImpressas = lerImpressas(d.id)
  void versaoImp
  const naoImpressas = ativasCap.filter((c) => c.status === 'etiquetada').flatMap((c) => etiquetasDe(c).filter((e) => !jaImpressas.has(e.id)))
  const noNavegador = (lista: (Etiqueta & { id: string })[]) => { setErro(null); setFalhaImp(null); if (!imprimirAgora(ctx.empresa, d.id, lista)) setErro(BLOQUEADA); setVersaoImp((v) => v + 1) }
  const imprimir = (lista: (Etiqueta & { id: string })[]) => { if (saida.impressora && lista.length) { setErro(null); setFalhaImp(null); setDireto(lista.slice(0, 200)) } else noNavegador(lista) }
  const falhouImpressao = (m: string) => { setFalhaImp(m); setVersaoImp((v) => v + 1) }

  async function acao(fn: () => Promise<unknown>, ok?: string, pergunta?: string) {
    if (pergunta && !window.confirm(pergunta)) return
    setErro(null); setInfo(null); setOcupado(true)
    try { await fn(); if (ok) setInfo(ok); r.recarregar() } catch (e) { setErro(msg(e)) } finally { setOcupado(false) }
  }

  return (
    <>
      <button className="link" onClick={onVoltar}>← Recebimentos</button>
      {inv
        ? <Titulo ajuda={<>Bipe a etiqueta antiga (ou digite o código, a referência ou o nome), confira a quantidade e toque em “Salvar e imprimir”. As unidades que o sistema já tem são conferidas; as que faltam são criadas, já disponíveis. Em “Divergências” aparece o que o sistema tem e não foi contado.</>}>
            Inventário #{d.numero}{d.fornecedor_nome ? ` · ${d.fornecedor_nome}` : ''}</Titulo>
        : <Titulo ajuda={<>Bipe ou fotografe cada peça. “Salvar e imprimir” grava, cria as unidades e imprime a etiqueta do rolo (mesmo desenho e medidas da aba Etiquetas da peça). Em “Imprimir em”, escolha a impressora que está perto de você: funciona também do celular. Sem impressora por perto, escolha “Imprimir depois” e use “Imprimir não impressas”.</>}>
            Recebimento #{d.numero} · {d.fornecedor_nome ?? 'Sem fornecedor'}</Titulo>}
      <div className="resumo-sessao">
        <span className={`st ${STATUS_REC[d.status]?.[1] ?? ''}`}>{STATUS_REC[d.status]?.[0] ?? d.status}</span>
        <span className="cont"><span><strong>{pecas}</strong> peças</span><span><strong>{etiquetadas}</strong> {inv ? 'contadas' : 'etiquetadas'}</span>{pendentes > 0 && <span><strong>{pendentes}</strong> pendentes</span>}</span>
      </div>
      {d.status === 'capturada' && <div className="aviso">{inv ? 'Inventário finalizado' : 'Recebimento finalizado'}. Para capturar mais peças, use “Reabrir” no fim da tela.</div>}
      {falhaImp && <div className="erro falha-imp" role="alert"><span>{falhaImp}</span><button type="button" className="sec" onClick={() => setFalhaImp(null)}>Fechar</button></div>}
      {capturando && inv && !editar && (
        <FormInventario ctx={ctx} rec={d} saida={saida} aoFalharImpressao={falhouImpressao}
          onSalvo={() => { setVersaoImp((v) => v + 1); setVersaoDiv((v) => v + 1); r.recarregar() }} />)}
      {capturando && (!inv || editar) && (
        <FormCaptura key={editar?.id ?? 'nova'} ctx={ctx} rec={d} saida={saida} aoFalharImpressao={falhouImpressao} editando={editar}
          ultima={d.capturas.find((c) => c.status !== 'descartada' && c.id !== editar?.id) ?? null}
          onSalvo={() => { setEditar(null); setVersaoImp((v) => v + 1); r.recarregar() }} onCancelarEdicao={() => setEditar(null)} />)}
      {inv && <Divergencias ctx={ctx} rec={d} versao={versaoDiv} />}
      <div className="cx">
        <div className="linha" style={{ justifyContent: 'space-between', marginBottom: '.5rem' }}>
          <span className="mudo">{inv ? 'Contagem de peças já cadastradas' : CENARIO[d.cenario]} · {d.local_nome ?? '—'} · aberto em {dh(d.criado_em)}{d.qtd_caixas ? ` · ${d.qtd_caixas} caixa(s)` : ''}</span>
          <span className={`st ${STATUS_REC[d.status]?.[1] ?? ''}`}>{STATUS_REC[d.status]?.[0] ?? d.status}</span>
        </div>
        {d.liberar_venda_antes_conciliar && <div className="cont" style={{ margin: '.5rem 0' }}><span>venda liberada</span></div>}
        <div className="barra" style={{ margin: 0 }}>
          <EscolhaImpressora {...saida} depois />
          {naoImpressas.length > 0 && <button className="sec" onClick={() => imprimir(naoImpressas)}>Imprimir não impressas ({naoImpressas.length})</button>}
          {d.fornecedor_parceiro_id && <button className="sec" onClick={() => setCfgAberta(true)}>Fornecedor</button>}
          {pode && d.status === 'aberta' && <button disabled={ocupado} onClick={() => void acao(() => apiRecebimento.finalizar(ctx.empresa, id), inv ? 'Inventário finalizado.' : 'Recebimento finalizado.', inv ? 'Finalizar este inventário?' : 'Finalizar a captura deste recebimento?')}>Finalizar</button>}
          {pode && d.status === 'capturada' && <button className="sec" disabled={ocupado} onClick={() => void acao(() => apiRecebimento.reabrir(ctx.empresa, id), 'Recebimento reaberto.')}>Reabrir</button>}
          {!inv && d.pode_liberar && d.status !== 'cancelada' && emRecebimento && (
            <button className="sec" disabled={ocupado} onClick={() => void acao(async () => { const x = await apiRecebimento.liberarVenda(ctx.empresa, id); setInfo(`${x.unidades_liberadas} unidade(s) liberada(s) para venda.`) }, undefined,
              'Liberar para venda as unidades deste recebimento antes da conciliação com a nota? O custo pode mudar depois.')}>Liberar venda</button>)}
          {pode && d.status === 'aberta' && etiquetadas === 0 && (
            <button className="sec" disabled={ocupado} onClick={() => void acao(async () => { await apiRecebimento.cancelar(ctx.empresa, id); onVoltar() }, undefined, inv ? 'Cancelar este inventário?' : 'Cancelar este recebimento?')}>Cancelar</button>)}
        </div>
        {erro && <div className="erro" role="alert">{erro}</div>}
        {info && <div className="aviso ok" role="status">{info}</div>}
      </div>
      {direto && saida.impressora && (
        <ImprimirDireto empresa={ctx.empresa} unidades={direto.map((x) => x.id)} impressora={saida.impressora} origem="recebimento"
          onFechar={(enviou) => { if (enviou) marcarImpressas(d.id, direto.map((x) => x.id)); setDireto(null); setVersaoImp((v) => v + 1) }}
          onNavegador={() => { const l = direto; setDireto(null); noNavegador(l) }} />)}
      <ListaCapturas ctx={ctx} rec={d} pode={pode} impressas={jaImpressas} onImprimir={imprimir} onEditar={(c) => { setEditar(c); window.scrollTo({ top: 0, behavior: 'smooth' }) }} onMudou={r.recarregar} />
      {cfgAberta && d.fornecedor_parceiro_id && (
        <ModalFornecedor ctx={ctx} parceiro={d.fornecedor_parceiro_id} nome={d.fornecedor_nome ?? ''} somenteLeitura={!podeCfg}
          onFechar={() => setCfgAberta(false)} onSalvo={() => { setCfgAberta(false); r.recarregar() }} />)}
    </>
  )
}

/* ───────────── Leitura dos textos da etiqueta (OCR no aparelho) ───────────── */

function useEtiqueta() {
  const [etq, setEtq] = useState<LeituraEtiqueta | null>(null)
  const [lendo, setLendo] = useState(false)
  const seq = useRef(0)
  const ler = useCallback(async (img: Blob | null): Promise<LeituraEtiqueta | null> => {
    if (!img) return null
    const id = ++seq.current
    setLendo(true)
    const r = await lerEtiqueta(img)
    if (id !== seq.current) return null
    setLendo(false)
    const util = r && (r.modelo || r.ref || r.cor || r.tamanho || r.preco_etiqueta != null || r.codigo) ? r : null
    setEtq(util)
    return util
  }, [])
  const limpar = useCallback(() => { seq.current++; setEtq(null); setLendo(false) }, [])
  return { etq, setEtq, lendo, ler, limpar }
}

/** Tamanho e cor lidos na etiqueta → item da grade do site (ROSE casa com Rosê). */
function skuDaEtiqueta(grade: SkuSite[], e: LeituraEtiqueta | null): SkuSite | undefined {
  if (!e?.tamanho) return undefined
  const t = tamanhoDoSite(e.tamanho)
  const doTam = grade.filter((k) => tamanhoDoSite(k.tamanho) === t)
  return doTam.find((k) => mesmaPalavra(k.cor, e.cor)) ?? doTam[0]
}
/** Quanto um produto do site combina com a etiqueta: tipo no nome (2), cor na grade (1), tamanho na grade (1). */
function pontosEtiqueta(c: CandidatoSite, e: LeituraEtiqueta | null): number {
  if (!e) return 0
  const sa = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  let p = 0
  if (e.tipo && sa(c.nome).includes(sa(e.tipo))) p += 2
  if (e.cor && c.skus.some((k) => mesmaPalavra(k.cor, e.cor))) p += 1
  if (e.tamanho && c.skus.some((k) => tamanhoDoSite(k.tamanho) === tamanhoDoSite(e.tamanho))) p += 1
  return p
}
const nomeDaEtiqueta = (e: LeituraEtiqueta | null) => [e?.tipo, e?.modelo].filter(Boolean).join(' ')
const termoTitulo = (t: string) => t.replace(/(^|\s)(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())

/** Cartão logo abaixo do campo de leitura quando o código não está no sistema: o que foi lido e o próximo passo. */
function CartaoNaoEncontrado({ codigo, etq, lendo, onCorrigir, onBuscarSite, onCadastrar, rotuloCadastrar = 'Cadastrar nova peça', extra }: {
  codigo: string; etq: LeituraEtiqueta | null; lendo: boolean; onCorrigir: (e: LeituraEtiqueta) => void
  onBuscarSite: () => void; onCadastrar: () => void; rotuloCadastrar?: string; extra?: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [editar, setEditar] = useState(false)
  const [e, setE] = useState<LeituraEtiqueta | null>(etq)
  useEffect(() => { setE(etq) }, [etq])
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [codigo])
  const termo = termosDaEtiqueta(etq)[0]
  const up = (k: keyof LeituraEtiqueta, v: string) => setE((x) => ({ ...(x ?? { tipo: null, modelo: null, ref: null, cor: null, preco_etiqueta: null, tamanho: null, codigo: null, texto_bruto: '' }),
    [k]: k === 'preco_etiqueta' ? num(v) : (v.trim() || null) }))
  return (
    <div className="nao-achado" ref={ref} role="status">
      <div className="t">{codigo ? <>Não encontrado no sistema: <code>{codigo}</code></> : 'Código de barras não lido na foto.'}</div>
      {lendo && <div className="mudo">📖 Lendo a etiqueta…</div>}
      {!lendo && etq && !editar && <button type="button" className="lido" onClick={() => setEditar(true)} title="Toque para corrigir">Lido: {resumoEtiqueta(etq)} <span className="mudo">✎</span></button>}
      {!lendo && !etq && !editar && <button type="button" className="lido" onClick={() => setEditar(true)}>Nenhum texto lido. Toque para digitar o modelo.</button>}
      {editar && (
        <div className="corr">
          <input placeholder="Tipo (ex.: Blusa)" defaultValue={e?.tipo ?? ''} onChange={(x) => up('tipo', x.target.value)} aria-label="Tipo" />
          <input placeholder="Modelo (ex.: Ana Beatriz)" defaultValue={e?.modelo ?? ''} onChange={(x) => up('modelo', x.target.value)} aria-label="Modelo" autoFocus />
          <input placeholder="Ref" defaultValue={e?.ref ?? ''} onChange={(x) => up('ref', x.target.value)} aria-label="Referência" />
          <input placeholder="Cor" defaultValue={e?.cor ?? ''} onChange={(x) => up('cor', x.target.value)} aria-label="Cor" />
          <input placeholder="Tamanho" defaultValue={e?.tamanho ?? ''} onChange={(x) => up('tamanho', x.target.value.toUpperCase())} aria-label="Tamanho" />
          <input placeholder="Preço na etiqueta" inputMode="decimal" defaultValue={e?.preco_etiqueta != null ? txt(e.preco_etiqueta) : ''} onChange={(x) => up('preco_etiqueta', x.target.value)} aria-label="Preço na etiqueta" />
          <button type="button" className="sec" onClick={() => setEditar(false)}>Cancelar</button>
          <button type="button" onClick={() => { if (e) onCorrigir(e); setEditar(false) }}>Usar</button>
        </div>)}
      <button type="button" className="prim" onClick={onBuscarSite}>{termo ? `🔎 Buscar “${termoTitulo(termo)}” no site do fornecedor` : '🔎 Buscar no site do fornecedor'}</button>
      <button type="button" className="sec" onClick={onCadastrar}>{rotuloCadastrar}</button>
      {extra}
    </div>)
}

/* ───────────── Captura ───────────── */

function FormCaptura({ ctx, rec, saida, aoFalharImpressao, editando, ultima, onSalvo, onCancelarEdicao }: {
  ctx: Contexto; rec: Rec; saida: Saida; aoFalharImpressao: (m: string) => void; editando: Captura | null; ultima: Captura | null; onSalvo: () => void; onCancelarEdicao: () => void
}) {
  const cfg = rec.fornecedor_cfg
  const grupos = useCarregar(() => apiGrupos.grupos(ctx.empresa), [ctx.empresa])
  const analiticos = useMemo(() => (grupos.dados ?? []).filter((g) => g.analitico && g.ativo).sort((a, b) => a.caminho_nome.localeCompare(b.caminho_nome, 'pt-BR')), [grupos.dados])
  const opcoesGrupo = useMemo<OpcaoCombo[]>(() => analiticos.map((g) => ({ valor: g.id, rotulo: g.caminho_nome })), [analiticos])
  const [f, setF] = useState<Form>(() => (editando ? daCaptura(editando) : vazio(cfg)))
  const [sug, setSug] = useState<Sugestao | null>(null)
  const [preco, setPreco] = useState<PrecoSugerido | null>(null)
  const [buscando, setBuscando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [enviandoFoto, setEnviandoFoto] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [aviso, setAviso] = useState<string | null>(null)
  const [siteAberto, setSiteAberto] = useState(false)
  const [naoAchado, setNaoAchado] = useState<string | null>(null)   // código lido que não está no sistema ('' = foto sem código)
  const etq = useEtiqueta()
  const siteAuto = useRef<string | null>(null)
  const nomeRef = useRef<HTMLInputElement>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const codigoRef = useRef<HTMLInputElement>(null)
  const raiz = useRef<HTMLDivElement>(null)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const focarCodigo = useCallback(() => { setTimeout(() => { codigoRef.current?.focus(); codigoRef.current?.select() }, 0) }, [])

  useEffect(() => { if (!editando) focarCodigo() }, [editando, focarCodigo])
  // Coletor funciona como teclado: se ninguém está num campo de texto, qualquer tecla digitada vai para o campo de código.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLElement | null
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return
      if (document.querySelector('.overlay')) return
      if (!raiz.current || raiz.current.closest('[hidden]')) return
      codigoRef.current?.focus()
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])
  useEffect(() => {
    const paths = f.fotos.map((x) => x.path).filter((p) => !urls[p] && !ehUrl(p))
    if (paths.length) void urlsAssinadas(paths).then((u) => setUrls((a) => ({ ...a, ...u })))
  }, [f.fotos, urls])

  const grupoDe = (gid: string) => analiticos.find((g) => g.id === gid)
  const escolherGrupo = (gid: string) => setF((x) => ({ ...x, grupo_id: gid, tipo_grade_id: grupoDe(gid)?.tipo_grade_padrao_id ?? x.tipo_grade_id }))

  function aplicarSugestao(s: Sugestao, base: Form): Form {
    const g = s.grupo_id ? grupoDe(s.grupo_id) : undefined
    return {
      ...base,
      nome: s.nome ?? base.nome, marca: s.marca ?? base.marca, grupo_id: s.grupo_id ?? base.grupo_id,
      tipo_grade_id: s.tipo_grade_id ?? g?.tipo_grade_padrao_id ?? base.tipo_grade_id, tamanho: s.tamanho ?? base.tamanho, cor: s.cor ?? base.cor,
      atributos: { ...base.atributos, ...(s.atributos ?? {}) }, condicao: s.condicao ?? base.condicao, referencia: s.referencia_fabricante ?? base.referencia,
      preco_original: s.preco_original != null ? txt(s.preco_original) : base.preco_original,
      preco_original_fonte: s.preco_original_fonte ?? base.preco_original_fonte, preco_original_url: s.preco_original_url ?? base.preco_original_url,
      preco_venda: s.preco_venda != null ? txt(s.preco_venda) : base.preco_venda, custo: s.custo_unit != null ? txt(s.custo_unit) : base.custo,
      exibir: s.exibir_preco_original ?? base.exibir, origem: s.origem, peca_id: s.peca_id ?? null, variacao_id: s.variacao_id ?? null,
    }
  }

  async function buscar(codigo: string | null, referencia: string | null, formato: string | null = null, daCamera = false) {
    if (!daCamera) etq.limpar()
    setErro(null); setAviso(null); setPreco(null); setBuscando(true); setNaoAchado(null)
    try {
      const s = await apiRecebimento.sugerir(ctx.empresa, rec.id, codigo, referencia)
      setSug(s)
      setF((x) => {
        // código novo sobre uma peça ainda não salva: começa um formulário limpo (mantém só as fotos já tiradas sem código)
        const base = codigo && x.codigo.trim() !== codigo && x.id === null && x.nome.trim() ? { ...vazio(cfg), fotos: x.fotos.filter((p) => p.tipo === 'etiqueta').slice(-1) } : x
        return aplicarSugestao(s, { ...base, codigo: codigo ?? base.codigo, tipo_codigo: codigo ? (formato ?? (base.codigo.trim() === codigo ? base.tipo_codigo : null) ?? tipoPorCodigo(codigo)) : base.tipo_codigo })
      })
      bipeOk()
      const dicaSite = cfg?.site_url ? ' Use “Buscar no site do fabricante” pelo nome do modelo.' : ''
      if (!s.encontrado && codigo) setNaoAchado(codigo)
      else if (!s.encontrado) setAviso('Referência não encontrada na planilha do fornecedor.' + dicaSite)
    } catch (e) { bipeErro(); setErro(msg(e)) } finally { setBuscando(false); focarCodigo() }
  }

  async function classificar(nome = f.nome) {
    if (!nome.trim() || f.grupo_id) return
    try {
      const c = await apiRecebimento.classificar(ctx.empresa, nome.trim())
      setF((x) => (x.grupo_id ? x : {
        ...x, grupo_id: c.grupo_id ?? '', tipo_grade_id: (c.grupo_id && grupoDe(c.grupo_id)?.tipo_grade_padrao_id) || x.tipo_grade_id,
        marca: x.marca || c.marca || '', cor: x.cor || c.cor || '', atributos: { ...(c.caracteristicas ?? {}), ...x.atributos },
      }))
    } catch { /* sugestão é ajuda: sem ela a pessoa escolhe o grupo */ }
  }

  // textos lidos da etiqueta preenchem o que está vazio; com fornecedor de site, a busca no site abre sozinha
  useEffect(() => {
    const e = etq.etq
    if (!e || naoAchado === null) return
    const nome = nomeDaEtiqueta(e)
    setF((x) => ({ ...x, nome: x.nome.trim() ? x.nome : nome, referencia: x.referencia.trim() ? x.referencia : (e.ref ?? ''), cor: x.cor.trim() ? x.cor : (e.cor ?? ''),
      tamanho: x.tamanho || (e.tamanho ? tamanhoDoSite(e.tamanho) : '') }))
    if (nome && !f.nome.trim()) void classificar(nome)
    if (e.modelo && (site || !rec.fornecedor_parceiro_id) && siteAuto.current !== naoAchado) { siteAuto.current = naoAchado; setSiteAberto(true) }
  }, [etq.etq, naoAchado]) // eslint-disable-line react-hooks/exhaustive-deps

  async function sugerirPreco() {
    setErro(null)
    try {
      const p = await apiRecebimento.precoSugerido(ctx.empresa, rec.id, num(f.custo), num(f.preco_original), f.grupo_id || null)
      setPreco(p)
      if (p.sugerido != null) set('preco_venda', txt(p.sugerido))
      else setAviso('Sem sugestão: informe o custo (para a margem) ou o preço original com o desconto configurado no fornecedor.')
    } catch (e) { setErro(msg(e)) }
  }

  async function foto(arquivo: File | undefined, tipo: Foto['tipo']) {
    if (!arquivo) return
    setErro(null); setAviso(null); setEnviandoFoto(true)
    try {
      const leitura = tipo === 'etiqueta' ? lerFotoEtiqueta(arquivo).catch(() => null) : Promise.resolve(null)
      const [path, lido] = await Promise.all([enviarFotoRecebimento(ctx.empresa, rec.id, arquivo), leitura])
      setF((x) => ({ ...x, fotos: [...x.fotos, { path, tipo }] }))
      if (tipo === 'etiqueta') {
        etq.limpar()
        const textos = etq.ler(lido?.semCodigo ?? arquivo)   // OCR dos textos em paralelo com a busca pelo código
        if (lido?.codigo) await buscar(lido.codigo.codigo, null, lido.codigo.formato, true)
        else {
          const e = await textos
          if (e?.codigo) await buscar(e.codigo, null, null, true)
          else { bipeErro(); setNaoAchado('') }
        }
      }
    } catch (e) { setErro(msg(e)) } finally { setEnviandoFoto(false); focarCodigo() }
  }

  function repetirUltima() {
    if (!ultima) return
    const base = daCaptura(ultima)
    setF((x) => ({ ...base, id: x.id, codigo: x.codigo, tipo_codigo: x.tipo_codigo, fotos: x.fotos, qtd: x.qtd || '1', origem: 'captura_anterior', peca_id: null, variacao_id: null }))
    setAviso(`Copiei os dados da captura #${ultima.seq}. Confira o tamanho antes de salvar.`)
  }

  function limpar() { setF(vazio(cfg)); setSug(null); setPreco(null); setErro(null); setAviso(null); setNaoAchado(null); etq.limpar(); if (editando) onCancelarEdicao(); focarCodigo() }

  async function salvar(etiquetar: boolean) {
    setErro(null); setAviso(null)
    if (etiquetar) { const fl = faltando(f, rec.cenario === 'inventario'); if (fl.length) { setErro(`Para gerar a etiqueta, preencha: ${fl.join(', ')}.`); return } }
    else if (!f.codigo.trim() && !f.nome.trim() && f.fotos.length === 0) { setErro('Nada para salvar: leia o código, tire uma foto ou digite o nome.'); return }
    // a janela de impressão precisa nascer no clique; as etiquetas são escritas nela quando o banco devolve as unidades
    const janela = etiquetar ? abrirSeNavegador(saida) : null
    setSalvando(true)
    try {
      const dados = paraDados(f)
      if (etq.etq) dados.leitura = { ...(dados.leitura ?? {}), etiqueta: etq.etq }
      const c = await apiRecebimento.salvarCaptura(ctx.empresa, rec.id, f.id, dados)
      setF((x) => ({ ...x, id: c.id }))
      if (!etiquetar) { setF(vazio(cfg)); setSug(null); setPreco(null); setNaoAchado(null); etq.limpar(); setAviso(`Captura #${c.seq} salva como pendente.`); onSalvo(); focarCodigo(); return }
      const et = await apiRecebimento.etiquetar(ctx.empresa, c.id)
      const ids = et.unidade_ids?.length ? et.unidade_ids : et.unidades.map((u) => u.id)
      const curtos = et.unidades.map((u) => u.numero_curto).filter((n) => n != null).join(', ')
      const impresso = await imprimirNovas(ctx.empresa, rec.id, etiquetasDe(et), saida, janela, aoFalharImpressao)
      setF(vazio(cfg)); setSug(null); setPreco(null); setNaoAchado(null); etq.limpar()
      setAviso(`Captura #${c.seq} etiquetada (${ids.length} unidade(s)${curtos ? `, nº ${curtos}` : ''}). ${impresso}`)
      onSalvo()
    } catch (e) { janela?.close(); bipeErro(); setErro(msg(e)) } finally { setSalvando(false); focarCodigo() }
  }

  function usarDoSite({ candidato: c, fotos, aviso: avisoFotos, marca, preco_original, fonte }: EscolhaSite) {
    const orig = preco_original ?? c.preco_de ?? c.preco
    const link = c.url.startsWith('planilha:') ? null : c.url
    const nomeVazio = !f.nome.trim() || f.nome.trim() === nomeDaEtiqueta(etq.etq)
    const grade = c.skus.filter((k) => k.tamanho)
    const confere = (f.codigo.trim() ? grade.find((k) => k.ean === f.codigo.trim()) : undefined) ?? skuDaEtiqueta(grade, etq.etq)
    setF((x) => {
      const y: Form = {
        ...x, nome: nomeVazio ? c.nome : x.nome, referencia: c.referencia || x.referencia.trim() || etq.etq?.ref || '', marca: x.marca || marca || '',
        preco_original: orig != null ? txt(orig) : x.preco_original, preco_original_fonte: orig != null ? fonte : x.preco_original_fonte,
        preco_original_url: link ?? x.preco_original_url, descricao: x.descricao.trim() ? x.descricao : (c.descricao ?? ''), cor: x.cor.trim() ? x.cor : (c.cores.length === 1 ? c.cores[0] : ''), grade,
        fotos: [...x.fotos, ...fotos.filter((p) => !x.fotos.some((q) => q.path === p.path))],
      }
      return confere ? escolherDaGrade(y, confere) : y
    })
    setSiteAberto(false)
    setAviso(`Dados ${c.origem === 'planilha' ? 'da planilha' : 'do site'}: ${c.nome}${orig != null ? `, preço original ${brl(orig)}` : ''}${confere ? `, tamanho ${confere.tamanho}` : grade.length ? '. Toque no tamanho da grade do site' : ''}. Confira antes de salvar.${avisoFotos ? ` ${avisoFotos}` : ''}`)
    if (nomeVazio) void classificar(c.nome)
  }

  const original = num(f.preco_original), venda = num(f.preco_venda)
  const economia = original && venda && original > venda ? { r: original - venda, p: Math.round((1 - venda / original) * 100) } : null
  const site = sug?.site_url ?? cfg?.site_url ?? null
  const termo = (sug?.busca_por ?? cfg?.busca_por) === 'referencia' ? (f.referencia || f.nome) : f.nome
  const tamanhoLivre = f.tamanho && !TAMANHOS.some(([, v]) => v === f.tamanho) ? f.tamanho : ''

  return (
    <div className="cx" ref={raiz} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void salvar(true) } }}>
      <h2>{editando ? `Editando captura #${editando.seq}` : 'Nova captura'}
        {f.origem && <span className={`origem ${f.origem}`}>{ORIGEM[f.origem]}</span>}
        {buscando && <span className="mudo">buscando…</span>}</h2>
      <div className="codigo">
        <input ref={codigoRef} value={f.codigo} inputMode="text" autoComplete="off" autoCapitalize="off" spellCheck={false}
          placeholder="Bipe ou digite o código de barras e Enter" aria-label="Código de barras"
          onChange={(e) => setF((x) => ({ ...x, codigo: e.target.value, tipo_codigo: null }))}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); const c = f.codigo.trim(); if (c) void buscar(c, null) } }} />
        <button type="button" className="sec" disabled={!f.codigo.trim() || buscando} onClick={() => void buscar(f.codigo.trim(), null)}>Buscar</button>
      </div>
      <div className="cam">
        {window.isSecureContext && <LerEtiqueta rotulo="📷 Ler pela câmera" formatos={FORMATOS_FABRICANTE} onQuadro={(q) => { etq.limpar(); void etq.ler(q) }} onLer={(c) => { if (c) void buscar(c, null, null, true) }} />}
        <label className="botao-cam" title="Tira a foto da etiqueta do fabricante, lê o código de barras e guarda a foto">🏷 Foto da etiqueta
          <input type="file" accept="image/*" capture="environment" disabled={enviandoFoto} onChange={(e) => { void foto(e.target.files?.[0], 'etiqueta'); e.target.value = '' }} /></label>
        <label className="botao-cam">👕 Foto da peça
          <input type="file" accept="image/*" capture="environment" disabled={enviandoFoto} onChange={(e) => { void foto(e.target.files?.[0], 'peca'); e.target.value = '' }} /></label>
        {enviandoFoto && <span className="mudo">enviando foto…</span>}
      </div>
      {naoAchado !== null && !editando && (
        <CartaoNaoEncontrado codigo={naoAchado} etq={etq.etq} lendo={etq.lendo} onCorrigir={(e) => { etq.setEtq(e); siteAuto.current = null }}
          onBuscarSite={() => setSiteAberto(true)} rotuloCadastrar="Preencher os dados à mão"
          onCadastrar={() => { setNaoAchado(null); setTimeout(() => { nomeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); nomeRef.current?.focus() }, 50) }} />)}
      {f.fotos.length > 0 && (
        <div className="fotos">{f.fotos.map((p) => (
          <span key={p.path} className="ft">
            {(ehUrl(p.path) ? p.path : urls[p.path]) ? <a href={ehUrl(p.path) ? p.path : urls[p.path]} target="_blank" rel="noreferrer"><img src={ehUrl(p.path) ? p.path : urls[p.path]} alt={`Foto (${p.tipo})`} /></a> : <span className="thumb" />}
            <small>{p.tipo === 'etiqueta' ? 'etiqueta' : p.tipo === 'site' ? 'site' : 'peça'}</small>
            <button type="button" className="sec" aria-label="Tirar foto da captura" onClick={() => set('fotos', f.fotos.filter((x) => x.path !== p.path))}>×</button>
          </span>))}</div>)}
      {aviso && <div className="aviso" role="status">{aviso}</div>}

      <div className="g">
        <label className="campo s2"><span>Nome do modelo</span><input ref={nomeRef} value={f.nome} onChange={(e) => set('nome', e.target.value)} onBlur={() => void classificar()} placeholder="Ex.: Camisa Tarsila linho" /></label>
        <Campo rotulo="Referência do fabricante">
          <div className="linha"><input value={f.referencia} onChange={(e) => set('referencia', e.target.value)} />
            <button type="button" className="sec" disabled={!f.referencia.trim() || buscando} onClick={() => void buscar(null, f.referencia.trim())} title="Buscar pela referência na planilha do fornecedor">Buscar pela referência</button></div>
        </Campo>
        <label className="campo s2"><span>Descrição <small className="mudo">(do site ou da planilha; vai para a peça, se ela ainda não tem)</small></span>
          <textarea rows={f.descricao ? 5 : 2} value={f.descricao} onChange={(e) => set('descricao', e.target.value)} placeholder="Opcional" /></label>
        <div className="campo s2"><span>Grupo de produto</span>
          <ComboBusca opcoes={opcoesGrupo} valor={f.grupo_id} placeholder="Digite para buscar o grupo…" ariaLabel="Grupo de produto" onEscolher={escolherGrupo} /></div>
        <div className="campo"><span>Marca</span><MarcaInput empresa={ctx.empresa} valor={f.marca} onMudar={(t) => set('marca', t)} ariaLabel="Marca" /></div>
        <Campo rotulo="Cor"><input value={f.cor} onChange={(e) => set('cor', e.target.value)} /></Campo>
        <div className="campo s4"><span>Tamanho{f.grade.length > 0 && ' (grade do site)'}</span>
          <GradeSite grade={f.grade} tamanho={f.tamanho} cor={f.cor} onEscolher={(k) => setF((x) => escolherDaGrade(x, k))} />
          {f.ean_site && <small className="mudo">EAN do site {f.ean_site} fica como código adicional deste tamanho.</small>}
          <div className="tams">
            {TAMANHOS.map(([rot, v]) => <button key={v} type="button" className={f.tamanho === v ? 'sel' : 'sec'} onClick={() => set('tamanho', v)}>{rot}</button>)}
            <input value={tamanhoLivre} onChange={(e) => set('tamanho', e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="Outro" aria-label="Outro tamanho" maxLength={8} />
          </div></div>
        <Campo rotulo="Condição"><select value={f.condicao} onChange={(e) => set('condicao', e.target.value as Form['condicao'])}><option value="nova">Nova</option><option value="usada">Usada</option></select></Campo>
        <div className="campo"><span>Quantidade</span>
          <div className="linha"><input type="number" min={1} max={200} inputMode="numeric" value={f.qtd} onChange={(e) => set('qtd', e.target.value)} />
            {ultima && !editando && <button type="button" className="sec" onClick={repetirUltima} title={`Copia os dados da captura #${ultima.seq}`}>Repetir última × {Math.max(1, Number(f.qtd) || 1)}</button>}</div></div>
        <div className="campo"><span>Preço original (de fábrica)</span>
          <div className="linha"><input inputMode="decimal" value={f.preco_original} onChange={(e) => setF((x) => ({ ...x, preco_original: e.target.value, preco_original_fonte: x.preco_original_fonte || 'manual' }))} placeholder="0,00" />
            <select value={f.preco_original_fonte} onChange={(e) => set('preco_original_fonte', e.target.value as FontePreco | '')} aria-label="Fonte do preço original">
              <option value="">Fonte…</option>{Object.entries(FONTE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
          {(site || !rec.fornecedor_parceiro_id) && <button type="button" className="link" style={{ alignSelf: 'flex-start', padding: 0, minHeight: 44 }} onClick={() => setSiteAberto(true)}>🔎 Buscar no site do fabricante</button>}
          {f.preco_original_url && <small><a href={f.preco_original_url} target="_blank" rel="noreferrer">Abrir a página usada ↗</a></small>}
          {etq.etq?.preco_etiqueta != null && txt(etq.etq.preco_etiqueta) !== f.preco_original && <button type="button" className="link" style={{ padding: 0, alignSelf: 'flex-start' }} onClick={() => setF((x) => ({ ...x, preco_original: txt(etq.etq!.preco_etiqueta), preco_original_fonte: 'etiqueta' }))}>Usar {brl(etq.etq.preco_etiqueta)} da etiqueta?</button>}
        </div>
        <div className="campo"><span>Custo unitário</span>
          <input inputMode="decimal" value={f.custo} onChange={(e) => set('custo', e.target.value)} placeholder="0,00" />
          <label className="chk"><input type="checkbox" checked={f.custo_provisorio} onChange={(e) => set('custo_provisorio', e.target.checked)} /> provisório (fecha com a nota)</label></div>
        <div className="campo"><span>Preço de venda</span>
          <div className="linha"><input inputMode="decimal" value={f.preco_venda} onChange={(e) => set('preco_venda', e.target.value)} placeholder="0,00" />
            <button type="button" className="sec" onClick={() => void sugerirPreco()}>Sugerir</button></div>
          {preco && (
            <div className="sug">
              {preco.pela_margem != null && <button type="button" className={preco.regra === 'margem' ? '' : 'sec'} onClick={() => set('preco_venda', txt(preco.pela_margem))}>Margem{preco.margem_pct != null ? ` ${preco.margem_pct}%` : ''}: {brl(preco.pela_margem)}</button>}
              {preco.pelo_original != null && <button type="button" className={preco.regra === 'desconto_original' ? '' : 'sec'} onClick={() => set('preco_venda', txt(preco.pelo_original))}>Original −{preco.pct_desconto_original}%: {brl(preco.pelo_original)}</button>}
            </div>)}
        </div>
        <div className="campo"><span>Etiqueta</span>
          <label className="chk"><input type="checkbox" checked={f.exibir} onChange={(e) => set('exibir', e.target.checked)} /> Mostrar “de/por”</label>
          {economia && <span className="eco">Economia de {brl(economia.r)} ({economia.p}%)</span>}</div>
      </div>
      {erro && <div className="erro" role="alert">{erro}</div>}
      <div className="acoes-cap">
        <button type="button" className="prim" disabled={salvando} onClick={() => void salvar(true)}>{salvando ? 'Salvando…' : rotuloSalvar(saida, 'Salvar e imprimir depois')}</button>
        <button type="button" className="sec" disabled={salvando} onClick={() => void salvar(false)}>Salvar pendente</button>
        <button type="button" className="sec" disabled={salvando} onClick={limpar}>{editando ? 'Cancelar edição' : 'Limpar'}</button>
      </div>
      {siteAberto && (
        <ModalSite ctx={ctx} destino={{ recebimento: rec.id }} parceiro={rec.fornecedor_parceiro_id} termoInicial={termo} codigo={f.codigo.trim()} termos={termosDaEtiqueta(etq.etq)} etiqueta={etq.etq}
          onEscolher={usarDoSite} onFechar={() => { setSiteAberto(false); focarCodigo() }} />)}
    </div>
  )
}

/* ───────────── Inventário: uma peça por vez, pensado para o celular ───────────── */

interface NovaPeca {
  nome: string; marca: string; grupo_id: string; tipo_grade_id: string | null; cor: string; condicao: 'nova' | 'usada'
  preco_original: string; preco_original_fonte: FontePreco | ''; preco_original_url: string; referencia: string; fotos: Foto[]; grade: SkuSite[]; ean_site: string; descricao: string
}
const novaVazia = (nome = '', marca = ''): NovaPeca => ({ nome, marca, grupo_id: '', tipo_grade_id: null, cor: '', condicao: 'usada', preco_original: '', preco_original_fonte: '', preco_original_url: '', referencia: '', fotos: [], grade: [], ean_site: '', descricao: '' })
const pareceCodigo = (t: string) => /\d/.test(t) && !/\s/.test(t.trim())
const ehEan = (t: string) => /^\d{8,14}$/.test(t)
const mesmoTam = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').toUpperCase() === (b ?? '').toUpperCase()

function FormInventario({ ctx, rec, saida, aoFalharImpressao, onSalvo }: { ctx: Contexto; rec: Rec; saida: Saida; aoFalharImpressao: (m: string) => void; onSalvo: () => void }) {
  const grupos = useCarregar(() => apiGrupos.grupos(ctx.empresa), [ctx.empresa])
  const analiticos = useMemo(() => (grupos.dados ?? []).filter((g) => g.analitico && g.ativo).sort((a, b) => a.caminho_nome.localeCompare(b.caminho_nome, 'pt-BR')), [grupos.dados])
  const opcoesGrupo = useMemo<OpcaoCombo[]>(() => analiticos.map((g) => ({ valor: g.id, rotulo: g.caminho_nome })), [analiticos])
  const [texto, setTexto] = useState('')
  const [res, setRes] = useState<(BuscaInventario & { termo: string }) | null>(null)
  const [item, setItem] = useState<ItemInventario | null>(null)
  const [nova, setNova] = useState<NovaPeca | null>(null)
  const [qtd, setQtd] = useState('1')
  const [tamanho, setTamanho] = useState('')
  const [preco, setPreco] = useState('')
  const [outroTam, setOutroTam] = useState(false)
  const [ean, setEan] = useState<string | null>(null)        // código de barras lido que ainda não está no sistema: fica ligado à peça escolhida
  const [buscando, setBuscando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [lendoFoto, setLendoFoto] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [resultado, setResultado] = useState<string | null>(null)
  const [siteAberto, setSiteAberto] = useState(false)
  const [naoAchado, setNaoAchado] = useState<string | null>(null)
  const [porNome, setPorNome] = useState(false)
  const etq = useEtiqueta()
  const auto = useRef<string | null>(null)
  const codigoRef = useRef<HTMLInputElement>(null)
  const qtdRef = useRef<HTMLInputElement>(null)
  const raiz = useRef<HTMLDivElement>(null)
  const focarCodigo = useCallback(() => { setTimeout(() => { codigoRef.current?.focus(); codigoRef.current?.select() }, 0) }, [])
  const focarQtd = () => setTimeout(() => { qtdRef.current?.focus(); qtdRef.current?.select() }, 0)

  useEffect(() => { focarCodigo() }, [focarCodigo])
  // coletor (teclado): fora de um campo, o que for digitado vai para o campo de código
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLElement | null
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return
      if (document.querySelector('.overlay')) return
      if (!raiz.current || raiz.current.closest('[hidden]')) return
      codigoRef.current?.focus()
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])

  function limpar(manterResultado = false) {
    setNaoAchado(null); setPorNome(false); etq.limpar()
    setTexto(''); setRes(null); setItem(null); setNova(null); setQtd('1'); setTamanho(''); setPreco(''); setOutroTam(false); setEan(null); setErro(null)
    if (!manterResultado) setResultado(null)
    focarCodigo()
  }

  function selecionar(i: ItemInventario) {
    setItem(i); setNova(null); setTamanho(i.tamanho); setPreco(txt(i.preco_venda)); setQtd('1'); setOutroTam(false); setErro(null)
    focarQtd()
  }

  async function buscar(bruto: string, daCamera = false) {
    const t = codigoLido(bruto).trim()
    if (t.length < 2) return
    if (!daCamera) etq.limpar()
    setErro(null); setResultado(null); setItem(null); setNova(null); setBuscando(true); setTexto(t); setNaoAchado(null); setPorNome(false)
    try {
      const r = await apiRecebimento.inventarioBuscar(ctx.empresa, t, rec.id)
      setRes({ ...r, termo: t })
      const porCodigo = r.modo !== 'nome'
      if (ehEan(t)) setEan(r.itens.length === 0 || r.modo === 'codigo_barras' ? t : null)
      else if (porCodigo) setEan(null)      // busca pelo nome mantém o código de barras lido antes, para ligar à peça escolhida
      if (r.itens.length === 1) { bipeOk(); selecionar(r.itens[0]); return }
      if (r.itens.length === 0) { bipeErro(); setNaoAchado(t) } else bipeOk()
      focarCodigo()
    } catch (e) { bipeErro(); setErro(msg(e)); focarCodigo() } finally { setBuscando(false) }
  }

  async function fotoCodigo(arquivo: File | undefined) {
    if (!arquivo) return
    setErro(null); setLendoFoto(true)
    try {
      const lido = await lerFotoEtiqueta(arquivo).catch(() => null)
      etq.limpar()
      const textos = etq.ler(lido?.semCodigo ?? arquivo)
      if (lido?.codigo) { await buscar(lido.codigo.codigo, true); return }
      const e = await textos
      if (e?.codigo) await buscar(e.codigo, true)
      else if (e?.modelo) await buscar(nomeDaEtiqueta(e) || e.modelo, true)
      else { bipeErro(); setErro('Não encontrei código nem textos na foto. Tente mais de perto, com a etiqueta reta e bem iluminada.') }
    } finally { setLendoFoto(false) }
  }

  // código não achado + textos lidos: procura pelo nome lido no sistema; se não houver, abre a busca no site do fornecedor
  useEffect(() => {
    const e = etq.etq
    if (!e?.modelo || naoAchado === null || item || nova || auto.current === `${naoAchado}|${e.modelo}`) return
    auto.current = `${naoAchado}|${e.modelo}`
    void (async () => {
      try {
        const r = await apiRecebimento.inventarioBuscar(ctx.empresa, e.modelo!, rec.id)
        if (r.itens.length) { setRes({ ...r, termo: e.modelo! }); setPorNome(true); return }
      } catch { /* segue para o site */ }
      setSiteAberto(true)
    })()
  }, [etq.etq, naoAchado]) // eslint-disable-line react-hooks/exhaustive-deps

  async function classificarNova(nome: string) {
    if (!nome.trim()) return
    try {
      const c = await apiRecebimento.classificar(ctx.empresa, nome.trim())
      setNova((x) => (x && !x.grupo_id ? {
        ...x, grupo_id: c.grupo_id ?? '', tipo_grade_id: (c.grupo_id && analiticos.find((g) => g.id === c.grupo_id)?.tipo_grade_padrao_id) || x.tipo_grade_id,
        marca: x.marca || c.marca || '', cor: x.cor || c.cor || '',
      } : x))
    } catch { /* sem sugestão a pessoa escolhe o grupo */ }
  }

  function cadastrarNova(base?: Partial<NovaPeca>) {
    const nome = base?.nome ?? (res && !pareceCodigo(res.termo) ? res.termo : '')
    setItem(null); setOutroTam(false); setQtd('1'); setPreco(''); setTamanho('')
    const e = etq.etq
    const n = { ...novaVazia(nome || nomeDaEtiqueta(e), rec.fornecedor_cfg?.marca_padrao ?? ''), cor: e?.cor ?? '', referencia: e?.ref ?? '', ...base }
    if (e?.tamanho && !base?.grade?.length) setTimeout(() => setTamanho(tamanhoDoSite(e.tamanho)), 0)
    setNova(n)
    if (n.nome && !n.grupo_id) void classificarNova(n.nome)
  }

  function abrirSite() { setErro(null); setSiteAberto(true) }

  function usarDoSite({ candidato: c, fotos, aviso, marca, preco_original, fonte }: EscolhaSite) {
    setSiteAberto(false)
    const orig = preco_original ?? c.preco_de ?? c.preco
    const grade = c.skus.filter((k) => k.tamanho)
    const confere = (ean ? grade.find((k) => k.ean === ean) : undefined) ?? skuDaEtiqueta(grade, etq.etq)
    cadastrarNova({
      nome: c.nome, referencia: c.referencia || etq.etq?.ref || '', cor: confere?.cor ?? (c.cores.length === 1 ? c.cores[0] : etq.etq?.cor ?? ''), fotos, grade, ...(marca ? { marca } : {}),
      preco_original: orig != null ? txt(orig) : '', preco_original_fonte: orig != null ? fonte : '', preco_original_url: c.url.startsWith('planilha:') ? '' : c.url,
      descricao: c.descricao ?? '',
    })
    if (confere) escolherSku(confere)
    else if (etq.etq?.tamanho) setTamanho(tamanhoDoSite(etq.etq.tamanho))
    setNaoAchado(null)
    setResultado(null)
    if (aviso) setErro(aviso)
  }

  /** Tamanho tocado na grade do site: o EAN do site liga à peça (ou fica como código adicional se já houver código lido). */
  function escolherSku(k: SkuSite) {
    setTamanho(tamanhoDoSite(k.tamanho))
    setNova((x) => (x ? { ...x, cor: k.cor ?? x.cor, ean_site: k.ean && ean && k.ean !== ean ? k.ean : '' } : x))
    if (k.ean && !ean) setEan(k.ean)
  }

  async function salvar() {
    setErro(null); setResultado(null)
    const q = Math.floor(Number(qtd))
    const pv = num(preco)
    const tam = tamanho.trim().toUpperCase().replace(/\s+/g, '')
    if (!item && !nova) { setErro('Bipe ou busque a peça primeiro.'); return }
    if (!q || q < 1 || q > 200) { setErro('Quantidade entre 1 e 200.'); focarQtd(); return }
    if (!tam) { setErro('Escolha o tamanho.'); return }
    if (!pv) { setErro('Informe o preço de venda.'); return }
    if (nova && !nova.nome.trim()) { setErro('Informe o nome da peça.'); return }
    if (nova && !nova.grupo_id) { setErro('Escolha o grupo da peça.'); return }
    const dados: DadosCaptura = item ? {
      nome: item.nome, marca: item.marca, grupo_id: item.grupo_id, tipo_grade_id: item.tipo_grade_id, tamanho: tam, cor: item.cor,
      condicao: item.condicao, qtd: q, preco_venda: pv, custo_unit: item.custo_unit, custo_provisorio: false,
      exibir_preco_original: item.exibir_preco_original ?? false, referencia_fabricante: item.referencia_fabricante,
      peca_id: item.peca_id, variacao_id: mesmoTam(tam, item.tamanho) ? item.variacao_id : null, origem_sugestao: 'base',
      codigo_barras: ean, tipo_codigo: ean ? tipoPorCodigo(ean) : null,
    } : {
      nome: nova!.nome.trim(), marca: nova!.marca.trim() || null, grupo_id: nova!.grupo_id, tipo_grade_id: nova!.tipo_grade_id, tamanho: tam,
      cor: nova!.cor.trim() || null, condicao: nova!.condicao, qtd: q, preco_venda: pv, custo_provisorio: false,
      preco_original: num(nova!.preco_original), preco_original_fonte: num(nova!.preco_original) ? (nova!.preco_original_fonte || 'manual') : null,
      preco_original_url: nova!.preco_original_url || null, exibir_preco_original: !!num(nova!.preco_original),
      referencia_fabricante: nova!.referencia.trim() || null, origem_sugestao: 'nenhuma',
      codigo_barras: ean, tipo_codigo: ean ? tipoPorCodigo(ean) : null, fotos: nova!.fotos, descricao: nova!.descricao.trim() || null,
      ...(nova!.ean_site ? { leitura: { ean_site: nova!.ean_site } } : {}),
    }
    if (etq.etq) dados.leitura = { ...(dados.leitura ?? {}), etiqueta: etq.etq }
    const janela = abrirSeNavegador(saida)
    setSalvando(true)
    let salva: Captura | null = null
    try {
      salva = await apiRecebimento.salvarCaptura(ctx.empresa, rec.id, null, dados)
      const et = await apiRecebimento.etiquetar(ctx.empresa, salva.id)
      const adot = et.adotadas ?? 0, cri = et.criadas ?? (et.unidades.length - adot)
      const imp = ' · ' + await imprimirNovas(ctx.empresa, rec.id, etiquetasDe(et), saida, janela, aoFalharImpressao)
      bipeOk()
      setResultado(`${et.nome ?? ''} ${tamLabel(et.tamanho ?? '')}: ${adot} conferida${adot === 1 ? '' : 's'}, ${cri} nova${cri === 1 ? '' : 's'}${imp}`)
      limpar(true)
      onSalvo()
    } catch (e) {
      janela?.close(); bipeErro()
      setErro(msg(e) + (salva ? ` A captura #${salva.seq} ficou pendente na lista abaixo (Editar para completar).` : ''))
      if (salva) onSalvo()
    } finally { setSalvando(false) }
  }

  const termoSite = nova?.nome || (res && !pareceCodigo(res.termo) ? res.termo : '') || ''
  const tamLivre = tamanho && !TAMANHOS.some(([, v]) => v === tamanho) ? tamanho : ''
  const criaTamanho = item && tamanho && !mesmoTam(tamanho, item.tamanho)
  const escolhido = item || nova
  const setN = <K extends keyof NovaPeca>(k: K, v: NovaPeca[K]) => setNova((x) => (x ? { ...x, [k]: v } : x))

  return (
    <div className="cx" ref={raiz}>
      <h2>Contar peça {buscando && <span className="mudo">buscando…</span>}</h2>
      <div className="inv-busca">
        <input ref={codigoRef} value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search"
          placeholder="Código da etiqueta ou nome" aria-label="Código ou nome da peça"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void buscar(texto) } }} />
        <button type="button" disabled={buscando || texto.trim().length < 2} onClick={() => void buscar(texto)}>Buscar</button>
      </div>
      <div className="inv-cam">
        {window.isSecureContext && <LerEtiqueta rotulo="📷 Câmera" formatos={FORMATOS_FABRICANTE} onQuadro={(q) => { etq.limpar(); void etq.ler(q) }} onLer={(c) => { if (c) void buscar(c, true) }} />}
        <label className="botao-cam" title="Tira uma foto da etiqueta e lê o QR ou o código de barras">🏷 {lendoFoto ? 'Lendo…' : window.isSecureContext ? 'Foto do código' : '📷 Foto do código'}
          <input type="file" accept="image/*" capture="environment" disabled={lendoFoto} onChange={(e) => { void fotoCodigo(e.target.files?.[0]); e.target.value = '' }} /></label>
      </div>
      {resultado && <div className="resultado" role="status">✓ {resultado}</div>}
      {erro && <div className="erro" role="alert">{erro}</div>}
      {naoAchado !== null && !escolhido && (
        <CartaoNaoEncontrado codigo={naoAchado} etq={etq.etq} lendo={etq.lendo} onCorrigir={(e) => { etq.setEtq(e); auto.current = null }}
          onBuscarSite={abrirSite} onCadastrar={() => cadastrarNova()}
          extra={ean ? <small className="mudo">Se achar a peça pelo nome, o código {ean} fica ligado a ela.</small> : undefined} />)}

      {res && !escolhido && (res.itens.length > 1 || (porNome && res.itens.length > 0)) && (
        <div className="itens">
          <span className="mudo">{porNome ? `Peças do sistema com o nome lido “${res.termo}”` : `${res.itens.length} resultados`}{res.itens.length >= 40 ? ' (os 40 primeiros; refine o nome)' : ''}. Toque na peça:</span>
          {res.itens.map((i) => (
            <button key={i.variacao_id} type="button" className="item" onClick={() => selecionar(i)}>
              <span className="tam">{tamLabel(i.tamanho)}</span>
              <span><strong>{i.nome}</strong><div className="mudo">{i.variacao_codigo}{i.cor ? ` · ${i.cor}` : ''} · {i.preco_venda != null ? brl(i.preco_venda) : 'sem preço'}</div></span>
              <span className="qt">no sistema<strong>{i.unidades_disponiveis}</strong>{i.conferidas_nesta > 0 && <>contadas {i.conferidas_nesta}</>}</span>
            </button>))}
        </div>)}
      {item && (
        <div className="itens">
          <div className="item sel" style={{ cursor: 'default' }}>
            <span className="tam">{tamLabel(item.tamanho)}</span>
            <span><strong>{item.nome}</strong><div className="mudo">{item.variacao_codigo}{item.cor ? ` · ${item.cor}` : ''}{item.grupo_nome ? ` · ${item.grupo_nome}` : ''}</div></span>
            <span className="qt">no sistema<strong>{item.unidades_disponiveis}</strong>{item.conferidas_nesta > 0 && <>já contadas {item.conferidas_nesta}</>}</span>
          </div>
        </div>)}

      {nova && (
        <div className="g">
          <label className="campo s2"><span>Nome da peça</span><input value={nova.nome} onChange={(e) => setN('nome', e.target.value)} onBlur={() => void classificarNova(nova.nome)} placeholder="Ex.: Vestido midi floral" autoFocus={!nova.nome} /></label>
          <div className="campo s2"><span>Grupo de produto</span>
            <ComboBusca opcoes={opcoesGrupo} valor={nova.grupo_id} placeholder="Digite para buscar o grupo…" ariaLabel="Grupo de produto"
              onEscolher={(gid) => setNova((x) => (x ? { ...x, grupo_id: gid, tipo_grade_id: analiticos.find((g) => g.id === gid)?.tipo_grade_padrao_id ?? x.tipo_grade_id } : x))} /></div>
          <div className="campo"><span>Marca</span><MarcaInput empresa={ctx.empresa} valor={nova.marca} onMudar={(t) => setN('marca', t)} ariaLabel="Marca" /></div>
          <Campo rotulo="Cor"><input value={nova.cor} onChange={(e) => setN('cor', e.target.value)} /></Campo>
          <Campo rotulo="Condição"><select value={nova.condicao} onChange={(e) => setN('condicao', e.target.value as NovaPeca['condicao'])}><option value="usada">Usada</option><option value="nova">Nova</option></select></Campo>
          <div className="campo"><span>Preço original (opcional)</span><input inputMode="decimal" value={nova.preco_original} onChange={(e) => setNova((x) => (x ? { ...x, preco_original: e.target.value, preco_original_fonte: x.preco_original_fonte || 'manual' } : x))} placeholder="0,00" />
            {nova.preco_original_url && <small><a href={nova.preco_original_url} target="_blank" rel="noreferrer">Página do site ↗</a></small>}
            {etq.etq?.preco_etiqueta != null && txt(etq.etq.preco_etiqueta) !== nova.preco_original && <button type="button" className="link" style={{ padding: 0, alignSelf: 'flex-start' }} onClick={() => setNova((x) => (x ? { ...x, preco_original: txt(etq.etq!.preco_etiqueta), preco_original_fonte: 'etiqueta' } : x))}>Usar {brl(etq.etq.preco_etiqueta)} da etiqueta?</button>}</div>
          <label className="campo s2"><span>Descrição <small className="mudo">(opcional; vem do site ou da planilha)</small></span>
            <textarea rows={nova.descricao ? 5 : 2} value={nova.descricao} onChange={(e) => setN('descricao', e.target.value)} /></label>
          {nova.fotos.length > 0 && <div className="campo s2"><span>Fotos do site</span><FotosMini fotos={nova.fotos} onTirar={(p) => setN('fotos', nova.fotos.filter((x) => x.path !== p))} /></div>}
          <div className="campo s2"><button type="button" className="link" style={{ padding: 0, alignSelf: 'flex-start' }} onClick={abrirSite}>🔎 Buscar no fornecedor (site e planilha)</button></div>
        </div>)}

      {escolhido && (
        <>
          {(nova || outroTam) ? (
            <div className="campo" style={{ marginTop: '.6rem' }}><span>Tamanho{nova && nova.grade.length > 0 && ' (grade do site)'}</span>
              {nova && <GradeSite grade={nova.grade} tamanho={tamanho} cor={nova.cor} onEscolher={escolherSku} />}
              {nova?.ean_site && <small className="mudo">EAN do site {nova.ean_site} fica como código adicional deste tamanho.</small>}
              <div className="tams">
                {TAMANHOS.map(([rot, v]) => <button key={v} type="button" className={mesmoTam(tamanho, v) ? 'sel' : 'sec'} onClick={() => setTamanho(v)}>{rot}</button>)}
                <input value={tamLivre} onChange={(e) => setTamanho(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="Outro" aria-label="Outro tamanho" maxLength={8} />
              </div>
              {criaTamanho && <small className="mudo">O tamanho {tamLabel(tamanho)} será criado nesta peça.</small>}
            </div>
          ) : (
            <button type="button" className="link" style={{ padding: 0, marginTop: '.4rem' }} onClick={() => setOutroTam(true)}>A peça está em outro tamanho?</button>
          )}
          <div className="g" style={{ alignItems: 'end' }}>
            <div className="campo s2"><span>Quantidade contada</span>
              <div className="qtd">
                <button type="button" className="sec" aria-label="Menos um" onClick={() => setQtd((v) => String(Math.max(1, (Number(v) || 1) - 1)))}>−</button>
                <input ref={qtdRef} value={qtd} inputMode="numeric" aria-label="Quantidade" enterKeyHint="done"
                  onChange={(e) => {
                    const v = e.target.value
                    // o coletor bipou outra etiqueta com o foco aqui: manda para o campo de código
                    if (/[^0-9]/.test(v) || v.length > 3) { setTexto(v); codigoRef.current?.focus(); return }
                    setQtd(v)
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void salvar() } }} />
                <button type="button" className="sec" aria-label="Mais um" onClick={() => setQtd((v) => String(Math.min(200, (Number(v) || 0) + 1)))}>+</button>
                {item && item.unidades_disponiveis - item.conferidas_nesta > 1 && mesmoTam(tamanho, item.tamanho) && (
                  <button type="button" className="sec" style={{ width: 'auto', fontSize: '.9rem', padding: '0 .7rem' }} onClick={() => setQtd(String(Math.min(200, item.unidades_disponiveis - item.conferidas_nesta)))}>= {item.unidades_disponiveis - item.conferidas_nesta}</button>)}
              </div></div>
            <label className="campo s2"><span>Preço de venda</span><input inputMode="decimal" value={preco} onChange={(e) => setPreco(e.target.value)} placeholder="0,00" style={{ fontSize: '1.15rem' }} /></label>
          </div>
          {ean && <div className="mudo">O código de barras <code>{ean}</code> fica ligado a esta peça.</div>}
          <div className="acoes-cap">
            <button type="button" className="prim" disabled={salvando} onClick={() => void salvar()}>{salvando ? 'Salvando…' : rotuloSalvar(saida, 'Salvar contagem')}</button>
            <button type="button" className="sec" disabled={salvando} onClick={() => limpar()}>Cancelar</button>
          </div>
        </>)}

      {siteAberto && (
        <ModalSite ctx={ctx} destino={{ recebimento: rec.id }} parceiro={rec.fornecedor_parceiro_id} termoInicial={termoSite} codigo={ean ?? ''} termos={termosDaEtiqueta(etq.etq)} etiqueta={etq.etq}
          onEscolher={usarDoSite} onFechar={() => { setSiteAberto(false); focarCodigo() }} />)}
    </div>
  )
}

/** Miniaturas de fotos da captura (caminho no armazenamento privado ou link do site), com botão para tirar. */
function FotosMini({ fotos, onTirar }: { fotos: Foto[]; onTirar: (path: string) => void }) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  useEffect(() => {
    const paths = fotos.map((x) => x.path).filter((p) => !ehUrl(p) && !urls[p])
    if (paths.length) void urlsAssinadas(paths).then((u) => setUrls((a) => ({ ...a, ...u })))
  }, [fotos, urls])
  return (
    <div className="fotos">{fotos.map((p) => {
      const src = ehUrl(p.path) ? p.path : urls[p.path]
      return <span key={p.path} className="ft">{src ? <img src={src} alt="" referrerPolicy="no-referrer" /> : <span className="thumb" />}
        <button type="button" className="sec" aria-label="Tirar a foto" onClick={() => onTirar(p.path)}>×</button></span>
    })}</div>)
}

function Divergencias({ ctx, rec, versao }: { ctx: Contexto; rec: Rec; versao: number }) {
  const [aberto, setAberto] = useState(false)
  const r = useCarregar(() => apiRecebimento.inventarioDivergencias(ctx.empresa, rec.id), [ctx.empresa, rec.id, versao])
  const lista: Divergencia[] = r.dados ?? []
  const faltam = lista.reduce((s, x) => s + x.nao_encontradas, 0)
  return (
    <div className="cx">
      <h2 style={{ margin: 0 }}>
        <button type="button" className="link" style={{ padding: 0, fontSize: '1rem', fontWeight: 700 }} onClick={() => setAberto((v) => !v)} aria-expanded={aberto}>
          {aberto ? '▾' : '▸'} Divergências</button>
        {r.dados && <span className={`st ${faltam ? 'pend' : 'ok'}`}>{faltam ? `${faltam} não encontrada(s)` : 'nada faltando'}</span>}
        <button type="button" className="sec" style={{ marginLeft: 'auto' }} onClick={r.recarregar}>Atualizar</button>
      </h2>
      {aberto && (
        <div style={{ marginTop: '.6rem' }}>
          <p className="mudo" style={{ marginTop: 0 }}>Das peças e tamanhos já contados neste inventário, as unidades que o sistema tem como disponíveis e não foram contadas.</p>
          {r.erro && <div className="erro" role="alert">{r.erro}</div>}
          {r.dados && lista.length === 0 && <p className="sub">Nenhuma divergência nos tamanhos contados.</p>}
          {lista.map((x) => (
            <div key={x.variacao_id} className="div-l">
              <div><strong>{x.nome}</strong> · {tamLabel(x.tamanho)} <span className="mudo">({x.variacao_codigo})</span></div>
              <div className="mudo">contadas {x.contadas} · não encontradas <strong>{x.nao_encontradas}</strong></div>
              <div>{x.codigos_nao_encontrados.map((c) => <code key={c}>{c}</code>)}</div>
            </div>))}
        </div>)}
    </div>
  )
}

/* ───────────── Capturas da sessão ───────────── */

function ListaCapturas({ ctx, rec, pode, impressas, onImprimir, onEditar, onMudou }: {
  ctx: Contexto; rec: Rec; pode: boolean; impressas: Set<string>; onImprimir: (lista: (Etiqueta & { id: string })[]) => void; onEditar: (c: Captura) => void; onMudou: () => void
}) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [estornar, setEstornar] = useState<Captura | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [verDescartadas, setVerDescartadas] = useState(false)
  const gestor = temPapel(ctx, 'admin', 'gestor')
  const editavel = rec.status === 'aberta' || rec.status === 'capturada'
  const lista = rec.capturas.filter((c) => verDescartadas || c.status !== 'descartada')
  const capa = (c: Captura) => (c.fotos.find((x) => x.tipo === 'peca') ?? c.fotos[0])?.path
  useEffect(() => {
    const paths = rec.capturas.map(capa).filter((p): p is string => !!p && !ehUrl(p))
    if (paths.length) void urlsAssinadas(paths).then(setUrls)
  }, [rec.capturas])
  async function descartar(c: Captura) {
    if (!window.confirm(`Descartar a captura #${c.seq}${c.nome ? ` (${c.nome})` : ''}?`)) return
    setErro(null)
    try { await apiRecebimento.descartar(ctx.empresa, c.id); onMudou() } catch (e) { setErro(msg(e)) }
  }
  const descartadas = rec.capturas.length - rec.capturas.filter((c) => c.status !== 'descartada').length
  return (
    <div className="cx">
      <h2>Capturas <span className="mudo">({lista.length})</span>
        {descartadas > 0 && <label className="chk" style={{ marginLeft: 'auto' }}><input type="checkbox" checked={verDescartadas} onChange={(e) => setVerDescartadas(e.target.checked)} /> ver {descartadas} descartada(s)</label>}</h2>
      {erro && <div className="erro" role="alert">{erro}</div>}
      {lista.length === 0 && <p className="sub">Nenhuma peça capturada ainda.</p>}
      {lista.map((c) => {
        const p = capa(c)
        const [rot, cls] = STATUS_CAP[c.status] ?? [c.status, '']
        const pendente = c.status === 'capturada' || c.status === 'revisada'
        return (
          <div key={c.id} className="cap">
            {p && (ehUrl(p) ? p : urls[p]) ? <a href={ehUrl(p) ? p : urls[p]} target="_blank" rel="noreferrer"><img className="thumb" src={ehUrl(p) ? p : urls[p]} alt="" /></a> : <span className="thumb" />}
            <div>
              <div className="nm">#{c.seq} {c.nome ?? <span className="mudo">sem nome</span>} <span className={`st ${cls}`}>{rot}</span></div>
              <div className="mudo">
                {[c.tamanho === 'UNICO' ? 'U' : c.tamanho, `${c.qtd} un.`, c.grupo_nome, c.marca, c.cor, c.codigo_barras].filter(Boolean).join(' · ')}
              </div>
              <div className="mudo">
                {c.preco_venda != null ? <>Venda <strong>{brl(c.preco_venda)}</strong></> : 'Sem preço'}
                {c.preco_original != null && <> · de {brl(c.preco_original)}{c.exibir_preco_original ? '' : ' (oculto)'}</>}
                {c.custo_unit != null && <> · custo {brl(c.custo_unit)}{c.custo_provisorio ? ' provisório' : ''}</>}
                {c.peca_codigo && <> · <code>{c.peca_codigo}</code></>}
              </div>
              {c.unidades.length > 0 && <div className="un">{c.unidades.map((u) => <code key={u.id} className={impressas.has(u.id) ? 'ok' : undefined} title={`${u.codigo} · ${u.estado}${impressas.has(u.id) ? ' · impressa neste aparelho' : ' · etiqueta ainda não impressa neste aparelho'}`}>{u.numero_curto ?? u.codigo}</code>)}</div>}
              {pode && editavel && (
                <div className="ac">
                  {pendente && rec.status === 'aberta' && <button className="sec" onClick={() => onEditar(c)}>Editar</button>}
                  {pendente && <button className="sec" onClick={() => void descartar(c)}>Descartar</button>}
                  {c.unidades.length > 0 && <button className="sec" onClick={() => onImprimir(etiquetasDe(c))}>{c.unidades.every((u) => impressas.has(u.id)) ? 'Reimprimir' : 'Imprimir'}</button>}
                  {c.status === 'etiquetada' && gestor && <button className="sec" onClick={() => setEstornar(c)}>Estornar</button>}
                </div>)}
            </div>
          </div>)
      })}
      {estornar && <ModalEstorno ctx={ctx} c={estornar} onFechar={() => setEstornar(null)} inventario={rec.cenario === 'inventario'} onFeito={() => { setEstornar(null); onMudou() }} />}
    </div>
  )
}

/* ───────────── Busca no site do fabricante ───────────── */

/** Escolha feita no site: as fotos já vêm gravadas no armazenamento do CRM (ou, se não deu, como link). */
export interface EscolhaSite { candidato: CandidatoSite; fotos: Foto[]; aviso: string | null; marca: string | null; preco_original: number | null
  fonte: 'site' | 'planilha' | 'etiqueta'; parceiro: string | null }

export function ModalSite({ ctx, destino, parceiro, termoInicial, codigo, termos = [], etiqueta = null, titulo = 'Buscar no fornecedor', onEscolher, onFechar }: {
  ctx: Contexto
  /** onde as fotos escolhidas são gravadas (bucket do catálogo): pasta do recebimento ou da peça */
  destino: DestinoFotos; parceiro: string | null; termoInicial: string; codigo: string; titulo?: string
  /** termos lidos da etiqueta, do mais específico ao mais amplo: tentados em ordem até achar */
  termos?: string[]; etiqueta?: LeituraEtiqueta | null
  onEscolher: (e: EscolhaSite) => void; onFechar: () => void
}) {
  const [fontePreco, setFontePreco] = useState<'site' | 'etiqueta'>('site')
  // sem fornecedor na sessão (inventário): escolhe entre os fornecedores configurados; com um só, já vem escolhido
  const forns = useCarregar(() => (parceiro ? Promise.resolve([] as FornecedorRec[]) : apiRecebimento.fornecedores(ctx.empresa, '')), [ctx.empresa, parceiro])
  const configurados = (forns.dados ?? []).filter((f) => f.tem_cfg)
  const [forn, setForn] = useState<string | null>(parceiro)
  useEffect(() => { if (!parceiro && !forn && configurados.length === 1) setForn(configurados[0].id) }, [parceiro, forn, configurados])
  const [termo, setTermo] = useState((termos[0] ?? termoInicial).trim())
  const [res, setRes] = useState<BuscaSite | null>(null)
  const [semCodigo, setSemCodigo] = useState<string | null>(null)
  const [carregando, setCarregando] = useState(false)
  const [gravando, setGravando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [sel, setSel] = useState<number | null>(null)
  const [fotos, setFotos] = useState<string[]>([])
  const nomeRef = useRef<HTMLInputElement>(null)
  const iniciou = useRef(false)

  async function buscar(t: string, p = forn) {
    if (!p) { setErro('Escolha o fornecedor.'); return null }
    if (t.trim().length < 2) { setErro('Digite o nome do modelo (ex.: Irene, Tarsila).'); nomeRef.current?.focus(); return null }
    setErro(null); setCarregando(true); setSel(null)
    try {
      // site e planilha do fornecedor ao mesmo tempo; a planilha vem primeiro (dados do próprio fornecedor)
      const [site, plan] = await Promise.allSettled([apiRecebimento.buscarSite(ctx.empresa, p, t.trim()), apiRecebimento.buscarPlanilha(ctx.empresa, p, t.trim())])
      const daPlanilha = plan.status === 'fulfilled' ? plan.value.candidatos.map((c) => ({ ...c, origem: 'planilha' as const })) : []
      if (site.status === 'rejected' && !daPlanilha.length) throw site.reason
      const bruto: BuscaSite = site.status === 'fulfilled' ? site.value
        : { termo: t.trim(), plataforma: null, link_busca: '', candidatos: [], aviso: null }
      // o que mais combina com a etiqueta (tipo, cor, tamanho) vem primeiro
      const r = { ...bruto, aviso: daPlanilha.length ? null : bruto.aviso,
        candidatos: [...daPlanilha, ...bruto.candidatos].sort((a, b) => pontosEtiqueta(b, etiqueta) - pontosEtiqueta(a, etiqueta)) }
      setRes(r)
      const i = codigo ? r.candidatos.findIndex((c) => c.skus.some((x) => x.ean === codigo)) : -1
      const top = r.candidatos.filter((c) => pontosEtiqueta(c, etiqueta) >= 4)
      if (i >= 0) escolher(i, r); else if (r.candidatos.length === 1) escolher(0, r)
      else if (top.length === 1) escolher(r.candidatos.indexOf(top[0]), r)
      return r
    } catch (e) { setErro(msg(e)); return null } finally { setCarregando(false) }
  }
  // primeiro tenta o código de barras bipado; se o site não conhece (código interno da etiqueta), vai pelo nome do modelo
  async function inicio(p: string) {
    setSemCodigo(null)
    if (/^\d{8,14}$/.test(codigo)) {
      const r = await buscar(codigo, p)
      if (r && r.candidatos.length > 0) return
      if (r && !r.aviso) setSemCodigo(codigo)
      if (!r || r.aviso) return
    }
    // textos da etiqueta: "ana beatriz", depois "blusa ana beatriz", depois "ana"
    for (const t of termos) {
      setTermo(t)
      const r = await buscar(t, p)
      if (!r || r.aviso || r.candidatos.length > 0) return
    }
    if (termos.length) return
    if (termoInicial.trim().length >= 2) await buscar(termoInicial, p)
    else setTimeout(() => nomeRef.current?.focus(), 50)
  }
  useEffect(() => { if (forn && !iniciou.current) { iniciou.current = true; void inicio(forn) } }, [forn]) // eslint-disable-line react-hooks/exhaustive-deps

  function escolher(i: number, r = res) {
    const c = r?.candidatos[i]; if (!c) return
    setSel(i); setFotos(c.fotos.slice(0, 4))
  }
  async function usar() {
    const c = sel != null ? res?.candidatos[sel] : null
    if (!c || !forn) return
    setGravando(true); setErro(null)
    let lista: Foto[] = []; let aviso: string | null = null
    if (fotos.length) {
      try {
        const r = await apiRecebimento.fotosDoSite(ctx.empresa, forn, destino, fotos)
        lista = r.fotos.map((f) => (f.publico && f.path ? { path: f.publico, tipo: 'site' as const, catalogo: f.path } : { path: f.url, tipo: 'site' as const }))
        if (r.fotos.some((f) => !f.publico)) aviso = 'Algumas fotos não puderam ser copiadas e ficaram só como link do site.'
      } catch {
        lista = fotos.map((u) => ({ path: u, tipo: 'site' as const }))
        aviso = 'As fotos ficaram como link do site (a cópia para o CRM ainda não está disponível).'
      }
    }
    setGravando(false)
    const pe = etiqueta?.preco_etiqueta ?? null
    const daEtiqueta = fontePreco === 'etiqueta' && pe != null
    onEscolher({ candidato: c, fotos: lista, aviso, marca: configurados.find((f) => f.id === forn)?.marca_padrao ?? null, parceiro: forn,
      preco_original: daEtiqueta ? pe : (c.preco_de ?? c.preco), fonte: daEtiqueta ? 'etiqueta' : c.origem === 'planilha' ? 'planilha' : 'site' })
  }
  const c = sel != null ? res?.candidatos[sel] : null
  return (
    <Modal titulo={titulo} larga onFechar={onFechar}>
      <style>{CSS}</style>
      <div className="form site">
        {!parceiro && (
          <Campo rotulo="Fornecedor">
            {forns.carregando && !forns.dados ? <span className="mudo">Carregando…</span>
              : configurados.length === 0 ? <span className="mudo">Nenhum fornecedor com site configurado. Configure em Recebimento › Configurar fornecedor.</span>
              : <select value={forn ?? ''} onChange={(e) => { setForn(e.target.value || null); setRes(null); setSemCodigo(null); iniciou.current = false }}>
                  <option value="">Escolha…</option>{configurados.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>}
          </Campo>)}
        {semCodigo && <div className="aviso">O código {semCodigo} não está no site. Busque pelo nome do modelo.</div>}
        <Campo rotulo="Nome do modelo">
          <div className="linha">
            <input ref={nomeRef} value={termo} onChange={(e) => setTermo(e.target.value)} enterKeyHint="search"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void buscar(termo) } }} placeholder="Ex.: Irene, Tarsila" aria-label="Nome do modelo" />
            <button type="button" disabled={carregando || !forn} onClick={() => void buscar(termo)}>{carregando ? 'Buscando…' : 'Buscar'}</button>
          </div>
        </Campo>
        {erro && <div className="erro" role="alert">{erro}</div>}
        {res?.aviso && <div className="aviso">{res.aviso}</div>}
        {res && !res.aviso && res.candidatos.length === 0 && !semCodigo && <div className="aviso">Nada encontrado para “{res.termo}”. Tente só o nome do modelo, ou feche e digite os dados.</div>}
        {res && res.candidatos.length > 0 && (
          <ul className="site-lista">
            {res.candidatos.map((x, i) => {
              const confere = codigo && x.skus.find((k) => k.ean === codigo)
              const combina = pontosEtiqueta(x, etiqueta)
              return (
                <li key={`${x.origem ?? 'site'}|${x.url}|${i}`}>
                  <button type="button" className={`site-item${sel === i ? ' sel' : ''}`} onClick={() => escolher(i)}>
                    {x.fotos[0] ? <img src={x.fotos[0]} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="sem" />}
                    <span>
                      <strong>{x.nome}</strong> <small className={`origem ${x.origem === 'planilha' ? 'planilha' : 'site'}`}>{x.origem === 'planilha' ? 'planilha' : 'site'}</small>
                      {combina >= 2 && <small className="mudo">{combina >= 4 ? '✓ combina com a etiqueta (tipo, cor e tamanho)' : '≈ parecido com a etiqueta'}</small>}
                      <div className="preco">{x.preco != null ? brl(x.preco) : 'sem preço'}{x.preco_de != null && <span className="mudo"> · de {brl(x.preco_de)}</span>}</div>
                      <div className="mudo">{[x.referencia && `ref. ${x.referencia}`, x.cores.join('/'), x.tamanhos.join(' ')].filter(Boolean).join(' · ')}</div>
                      {x.disponivel === false && <div className="mudo">esgotado no site</div>}
                      {confere && <div className="confere">Código de barras confere: {[confere.cor, confere.tamanho].filter(Boolean).join(' · ')}</div>}
                    </span>
                  </button>
                  {sel === i && (
                    <div className="site-det">
                      {etiqueta && (etiqueta.cor || etiqueta.tamanho) && <div className="mudo">Da etiqueta: {[etiqueta.cor, etiqueta.tamanho].filter(Boolean).join(' · ')} (vai marcado na grade, se o site tiver)</div>}
                      {etiqueta?.preco_etiqueta != null && (
                        <div className="linha" role="group" aria-label="Preço original">
                          <span className="mudo">Preço original:</span>
                          <button type="button" className={fontePreco === 'site' ? '' : 'sec'} onClick={() => setFontePreco('site')}>Site {brl(x.preco_de ?? x.preco)}</button>
                          <button type="button" className={fontePreco === 'etiqueta' ? '' : 'sec'} onClick={() => setFontePreco('etiqueta')}>Etiqueta {brl(etiqueta.preco_etiqueta)}?</button>
                        </div>)}
                      {x.descricao && (
                        <details className="site-desc"><summary>Descrição{x.caracteristicas?.length ? ` e ${x.caracteristicas.length} característica(s)` : ''} (vai para o cadastro)</summary>
                          <p>{x.descricao}</p></details>)}
                      {x.fotos.length > 0 && (
                        <>
                          <div className="mudo">Fotos para a peça (toque para tirar ou pôr):</div>
                          <div className="site-fotos">{x.fotos.map((u) => (
                            <button key={u} type="button" className={fotos.includes(u) ? 'sel' : ''} aria-pressed={fotos.includes(u)}
                              onClick={() => setFotos((l) => (l.includes(u) ? l.filter((y) => y !== u) : [...l, u]))}><img src={u} alt="" loading="lazy" referrerPolicy="no-referrer" /></button>))}</div>
                        </>)}
                      <button type="button" className="usar" disabled={gravando} onClick={() => void usar()}>{gravando ? 'Copiando as fotos…' : `Usar este produto${fotos.length ? ` e ${fotos.length} foto(s)` : ''}`}</button>
                      {!x.url.startsWith('planilha:') && <a className="abrir" href={x.url} target="_blank" rel="noreferrer">Abrir no site ↗</a>}
                    </div>)}
                </li>)
            })}
          </ul>)}
        {res?.link_busca && <small><a href={res.link_busca} target="_blank" rel="noreferrer">Abrir a busca no site ↗</a></small>}
        {!c && <div className="acoes"><button type="button" className="sec" onClick={onFechar}>Fechar</button></div>}
      </div>
    </Modal>
  )
}

function ModalEstorno({ ctx, c, inventario = false, onFechar, onFeito }: { ctx: Contexto; c: Captura; inventario?: boolean; onFechar: () => void; onFeito: () => void }) {
  const [motivo, setMotivo] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  async function ir() {
    if (motivo.trim().length < 3) { setErro('Informe o motivo do estorno.'); return }
    setEnviando(true); setErro(null)
    try { await apiRecebimento.estornar(ctx.empresa, c.id, motivo.trim()); onFeito() } catch (e) { setErro(msg(e)) } finally { setEnviando(false) }
  }
  return (
    <Modal titulo={`Estornar captura #${c.seq}`} onFechar={onFechar}>
      <div className="form">
        {inventario
          ? <p className="sub">As unidades que já existiam perdem só a marca de conferidas neste inventário; as {c.unidades.length > 0 ? 'que esta contagem criou' : 'criadas'} são baixadas do estoque. A captura fica como descartada. Não é possível estornar se alguma unidade já foi reservada ou vendida.</p>
          : <p className="sub">As {c.unidades.length} unidade(s) desta captura são baixadas do estoque e a captura fica como descartada (para refazer, capture a peça de novo). Não é possível estornar se alguma unidade já foi reservada ou vendida.</p>}
        <Campo rotulo="Motivo"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: tamanho errado na etiqueta" autoFocus /></Campo>
        {erro && <div className="erro" role="alert">{erro}</div>}
        <div className="acoes"><button type="button" className="sec" onClick={onFechar}>Voltar</button>
          <button type="button" disabled={enviando} onClick={() => void ir()}>{enviando ? 'Estornando…' : 'Estornar'}</button></div>
      </div>
    </Modal>
  )
}

/* ───────────── Configuração do fornecedor e planilha ───────────── */

const CAMPOS_PLANILHA: { k: keyof LinhaCatalogo; rot: string; palavras: string[] }[] = [
  { k: 'referencia', rot: 'Referência', palavras: ['referencia', 'ref', 'modelo', 'sku', 'cod ref', 'codigo referencia'] },
  { k: 'codigo_barras', rot: 'Código de barras', palavras: ['ean', 'gtin', 'codigo de barras', 'cod barras', 'barras', 'cod_barras', 'codigo_barras'] },
  { k: 'nome', rot: 'Nome', palavras: ['nome', 'descricao', 'produto', 'descricao produto'] },
  { k: 'cor', rot: 'Cor', palavras: ['cor', 'color'] },
  { k: 'tamanho', rot: 'Tamanho', palavras: ['tamanho', 'tam', 'size', 'grade'] },
  { k: 'preco', rot: 'Preço original', palavras: ['preco', 'valor', 'preco venda', 'pvp', 'preco sugerido', 'price'] },
  { k: 'url', rot: 'Link (URL)', palavras: ['url', 'link', 'site'] },
  { k: 'descricao', rot: 'Descrição longa', palavras: ['descricao longa', 'descricao completa', 'detalhes', 'caracteristicas', 'composicao'] },
  { k: 'fotos', rot: 'Fotos (links)', palavras: ['fotos', 'foto', 'imagens', 'imagem', 'image', 'images'] },
]
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[_\s]+/g, ' ').trim()

/** CSV com ; ou , (detecta pela primeira linha), aspas e BOM. */
function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, '')
  const primeira = t.split(/\r?\n/, 1)[0] ?? ''
  const sep = (primeira.match(/;/g)?.length ?? 0) >= (primeira.match(/,/g)?.length ?? 0) ? ';' : (primeira.includes('\t') ? '\t' : ',')
  const linhas: string[][] = []; let lin: string[] = []; let cel = ''; let aspas = false
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]
    if (aspas) {
      if (ch === '"') { if (t[i + 1] === '"') { cel += '"'; i++ } else aspas = false } else cel += ch
    } else if (ch === '"') aspas = true
    else if (ch === sep) { lin.push(cel); cel = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; lin.push(cel); cel = ''; if (lin.some((x) => x.trim())) linhas.push(lin); lin = [] }
    else cel += ch
  }
  lin.push(cel); if (lin.some((x) => x.trim())) linhas.push(lin)
  return linhas
}

function ModalFornecedor({ ctx, parceiro, nome, somenteLeitura = false, onFechar, onSalvo }: {
  ctx: Contexto; parceiro: string; nome: string; somenteLeitura?: boolean; onFechar: () => void; onSalvo: () => void
}) {
  const cfg = useCarregar(() => apiRecebimento.cfgObter(ctx.empresa, parceiro), [ctx.empresa, parceiro])
  const [d, setD] = useState<CfgFornecedor | null>(null)
  const [pct, setPct] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [csv, setCsv] = useState<{ nome: string; cab: string[]; linhas: string[][] } | null>(null)
  const [mapa, setMapa] = useState<Partial<Record<keyof LinhaCatalogo, string>>>({})
  const [substituir, setSubstituir] = useState(true)
  useEffect(() => { if (cfg.dados && !d) { setD(cfg.dados); setPct(txt(cfg.dados.pct_desconto_original)) } }, [cfg.dados, d])
  const podeEditar = !somenteLeitura && temPapel(ctx, 'admin', 'gestor', 'rentabilidade')
  if (!d) return <Modal titulo={`Fornecedor · ${nome}`} onFechar={onFechar}>{cfg.erro ? <div className="erro">{cfg.erro}</div> : <p className="sub">Carregando…</p>}</Modal>
  const up = <K extends keyof CfgFornecedor>(k: K, v: CfgFornecedor[K]) => setD({ ...d, [k]: v })
  const dados = (): Partial<CfgFornecedor> => ({
    marca_padrao: d.marca_padrao ?? null, site_url: d.site_url ?? null, plataforma: d.plataforma ?? null, busca_por: d.busca_por, padrao_etiqueta: d.padrao_etiqueta ?? null,
    regra_preco: d.regra_preco, pct_desconto_original: num(pct), exibir_preco_original: d.exibir_preco_original, cenario_padrao: d.cenario_padrao,
    ...(csv ? { planilha_colunas: mapa as Record<string, string> } : {}),
  })
  async function salvar() {
    setErro(null); setEnviando(true)
    try { await apiRecebimento.cfgSalvar(ctx.empresa, parceiro, dados()); onSalvo() } catch (e) { setErro(msg(e)) } finally { setEnviando(false) }
  }
  async function abrirCsv(arq: File | undefined) {
    if (!arq) return
    setErro(null); setInfo(null)
    if (!/\.(csv|txt)$/i.test(arq.name)) { setErro('Envie a planilha em CSV (no Excel: Arquivo › Salvar como › CSV).'); return }
    const linhas = lerCsv(await arq.text())
    if (linhas.length < 2) { setErro('A planilha precisa de uma linha de cabeçalho e ao menos uma linha de dados.'); return }
    const cab = linhas[0].map((c) => c.trim())
    const salvo = d?.planilha_colunas ?? {}
    const m: Partial<Record<keyof LinhaCatalogo, string>> = {}
    for (const c of CAMPOS_PLANILHA) {
      const s = salvo[c.k]
      if (s && cab.includes(s)) { m[c.k] = s; continue }
      const achou = cab.find((h) => c.palavras.includes(norm(h))) ?? cab.find((h) => c.palavras.some((p) => norm(h).includes(p)))
      if (achou && !Object.values(m).includes(achou)) m[c.k] = achou
    }
    setMapa(m); setCsv({ nome: arq.name, cab, linhas: linhas.slice(1) })
  }
  const linhasMapeadas = (): LinhaCatalogo[] => {
    if (!csv) return []
    const idx = Object.fromEntries(Object.entries(mapa).map(([k, h]) => [k, csv.cab.indexOf(h as string)])) as Record<string, number>
    return csv.linhas.map((l) => {
      const o: LinhaCatalogo = {}
      for (const c of CAMPOS_PLANILHA) { const i = idx[c.k]; if (i != null && i >= 0) { let v = (l[i] ?? '').trim(); if (c.k === 'preco') v = String(num(v) ?? ''); if (v) o[c.k] = v } }
      return o
    }).filter((o) => o.referencia || o.codigo_barras)
  }
  async function importar() {
    const ls = linhasMapeadas()
    if (!ls.length) { setErro('Nenhuma linha com referência ou código de barras. Confira o mapeamento das colunas.'); return }
    if (ls.length > 20000) { setErro('Máximo de 20.000 linhas por importação.'); return }
    setErro(null); setEnviando(true)
    try {
      await apiRecebimento.cfgSalvar(ctx.empresa, parceiro, dados())
      const r = await apiRecebimento.catalogoImportar(ctx.empresa, parceiro, ls, substituir)
      setInfo(`${r.importadas} linha(s) importada(s) da planilha ${csv?.nome}.`); setCsv(null)
      const novo = await apiRecebimento.cfgObter(ctx.empresa, parceiro); setD(novo)
    } catch (e) { setErro(msg(e)) } finally { setEnviando(false) }
  }
  const previa = csv ? linhasMapeadas().slice(0, 5) : []
  return (
    <Modal titulo={`Fornecedor · ${nome}`} larga onFechar={onFechar}>
      <div className="form">
        <fieldset disabled={!podeEditar} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: '.6rem' }}>
          <Campo rotulo="Marca padrão" dica="Vai para a marca da peça quando a etiqueta não disser outra."><MarcaInput empresa={ctx.empresa} valor={d.marca_padrao ?? ''} onMudar={(t) => up('marca_padrao', t)} /></Campo>
          <Campo rotulo="Cenário padrão da nota"><select value={d.cenario_padrao} onChange={(e) => up('cenario_padrao', e.target.value as Cenario)}>{CENARIO_NOTA.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Campo>
          <Campo rotulo="Site do fabricante" dica="Para conferir o preço original. Na plataforma Tray o painel já abre a busca do modelo."><input value={d.site_url ?? ''} onChange={(e) => up('site_url', e.target.value)} placeholder="https://www.marca.com.br" inputMode="url" /></Campo>
          <Campo rotulo="Plataforma da loja"><select value={d.plataforma ?? ''} onChange={(e) => up('plataforma', (e.target.value || null) as CfgFornecedor['plataforma'])}>
            <option value="">—</option><option value="tray">Tray</option><option value="vtex">VTEX</option><option value="shopify">Shopify</option><option value="nuvemshop">Nuvemshop</option><option value="outra">Outra</option></select></Campo>
          <Campo rotulo="Buscar no site por"><select value={d.busca_por} onChange={(e) => up('busca_por', e.target.value as CfgFornecedor['busca_por'])}><option value="modelo">Nome do modelo</option><option value="referencia">Referência</option></select></Campo>
          <Campo rotulo="Padrão da etiqueta do fabricante" dica="Anotação livre: onde fica o preço, a referência, o código."><input value={d.padrao_etiqueta ?? ''} onChange={(e) => up('padrao_etiqueta', e.target.value)} /></Campo>
          <Campo rotulo="Regra do preço de venda"><select value={d.regra_preco} onChange={(e) => up('regra_preco', e.target.value as CfgFornecedor['regra_preco'])}><option value="margem">Margem sobre o custo</option><option value="desconto_original">Desconto sobre o preço original</option></select></Campo>
          <Campo rotulo="Desconto sobre o original (%)"><input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="Ex.: 40" /></Campo>
          <label className="chk"><input type="checkbox" checked={d.exibir_preco_original} onChange={(e) => up('exibir_preco_original', e.target.checked)} /> Mostrar “de/por” na etiqueta por padrão</label>
        </fieldset>

        <div className="cx" style={{ marginTop: '.4rem' }}>
          <h2>Planilha do fornecedor <span className="mudo">{d.planilha_linhas ? `${d.planilha_linhas} linha(s) · importada em ${dh(d.planilha_importada_em)}` : 'nenhuma importada'}</span></h2>
          <p className="sub">Referência, código de barras, nome, cor, tamanho e preço de cada produto. Na leitura do código, o painel procura aqui quando a peça ainda não está na base. Envie em CSV (no Excel: Salvar como › CSV).</p>
          {podeEditar && <input type="file" accept=".csv,text/csv,.txt" onChange={(e) => { void abrirCsv(e.target.files?.[0]); e.target.value = '' }} />}
          {csv && (
            <>
              <p className="sub">{csv.nome}: {csv.linhas.length} linha(s). Indique a coluna de cada campo:</p>
              <div className="mapa">
                {CAMPOS_PLANILHA.map((c) => (
                  <Campo key={c.k} rotulo={c.rot}>
                    <select value={mapa[c.k] ?? ''} onChange={(e) => setMapa({ ...mapa, [c.k]: e.target.value || undefined })}>
                      <option value="">— não tem —</option>{csv.cab.map((h, i) => <option key={`${h}-${i}`} value={h}>{h || `(coluna ${i + 1})`}</option>)}
                    </select>
                  </Campo>))}
              </div>
              {previa.length > 0 && (
                <div className="tabela-rolavel prev"><table>
                  <thead><tr>{CAMPOS_PLANILHA.map((c) => <th key={c.k}>{c.rot}</th>)}</tr></thead>
                  <tbody>{previa.map((l, i) => <tr key={i}>{CAMPOS_PLANILHA.map((c) => <td key={c.k}>{l[c.k] ?? ''}</td>)}</tr>)}</tbody>
                </table></div>)}
              <label className="chk"><input type="checkbox" checked={substituir} onChange={(e) => setSubstituir(e.target.checked)} /> Substituir a planilha anterior deste fornecedor</label>
              <div className="acoes"><button type="button" className="sec" onClick={() => setCsv(null)}>Descartar arquivo</button>
                <button type="button" disabled={enviando} onClick={() => void importar()}>{enviando ? 'Importando…' : `Importar ${linhasMapeadas().length} linha(s)`}</button></div>
            </>)}
        </div>
        {info && <div className="aviso ok" role="status">{info}</div>}
        {erro && <div className="erro" role="alert">{erro}</div>}
        <div className="acoes">
          <button type="button" className="sec" onClick={onFechar}>Fechar</button>
          {podeEditar && <button type="button" disabled={enviando} onClick={() => void salvar()}>Salvar configuração</button>}
        </div>
      </div>
    </Modal>
  )
}

