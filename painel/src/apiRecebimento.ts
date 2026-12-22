import { funcao, rpc } from './api'
import { supabase } from './supabase'
import { reduzirFoto } from './fotos'
import { gravarEstadoTela } from './abas'

// Recebimento físico: a peça chega na mão, é bipada (código de barras da etiqueta do fabricante) ou fotografada,
// ganha cadastro, preço e etiqueta na hora. Funções api.recebimento_* e api.fornecedor_* das migrations 0099a e 0099b.

export type Cenario = 'xml' | 'simbolica' | 'sem_nota' | 'inventario'
export type StatusRecebimento = 'aberta' | 'capturada' | 'conciliada' | 'cancelada'
export type StatusCaptura = 'capturada' | 'revisada' | 'etiquetada' | 'conciliada' | 'descartada'
export type FontePreco = 'etiqueta' | 'planilha' | 'site' | 'manual'
export type OrigemSugestao = 'base' | 'captura_anterior' | 'planilha' | 'nenhuma'
export type Plataforma = 'tray' | 'vtex' | 'shopify' | 'nuvemshop' | 'outra'

export interface FornecedorRec { id: string; nome: string; tem_cfg: boolean; marca_padrao: string | null; cenario_padrao: Cenario | null }
export interface CfgFornecedor {
  parceiro_id: string; marca_padrao?: string | null; site_url?: string | null; plataforma?: Plataforma | null
  busca_por: 'modelo' | 'referencia'; padrao_etiqueta?: string | null; planilha_colunas?: Record<string, string> | null
  planilha_importada_em?: string | null; planilha_linhas?: number | null
  regra_preco: 'margem' | 'desconto_original'; pct_desconto_original?: number | null; exibir_preco_original: boolean
  cenario_padrao: Cenario; novo?: boolean
}
export interface RecebimentoResumo {
  id: string; numero: number; fornecedor_nome: string | null; cenario: Cenario; status: StatusRecebimento; criado_em: string
  qtd_caixas: number | null; pecas: number; etiquetadas: number; pendentes: number; liberar_venda_antes_conciliar: boolean
}
/** path: caminho no bucket privado; para tipo 'site' é a URL da foto no site do fabricante. */
/** Foto da captura. Etiqueta e peça: caminho no bucket privado recebimento-fotos. Site: URL pública no bucket do catálogo
 *  (pecas-fotos) com o caminho em `catalogo`, ou só o link do site quando a cópia falhou. */
export interface Foto { path: string; tipo: 'etiqueta' | 'peca' | 'site'; catalogo?: string }
export interface UnidadeCaptura { id: string; codigo: string; estado: string; numero_curto: number | null; etiqueta_estado: string | null; qtd_impressoes: number | null }
export interface DadosCaptura {
  codigo_barras?: string | null; tipo_codigo?: string | null; fotos?: Foto[]; referencia_fabricante?: string | null
  nome?: string | null; marca?: string | null; grupo_id?: string | null; tipo_grade_id?: string | null; tamanho?: string | null; cor?: string | null
  atributos?: Record<string, string>; condicao?: 'nova' | 'usada'; qtd?: number
  preco_original?: number | null; preco_original_fonte?: FontePreco | null; preco_original_url?: string | null
  custo_unit?: number | null; custo_provisorio?: boolean; preco_venda?: number | null; exibir_preco_original?: boolean
  origem_sugestao?: OrigemSugestao | null; peca_id?: string | null; variacao_id?: string | null
  /** Descrição do produto (site ou planilha do fornecedor); vai para a peça ao etiquetar, se ela ainda não tem (0107a). */
  descricao?: string | null
  /** leitura.ean_site: EAN do tamanho no site do fabricante quando difere do código bipado (código adicional). */
  leitura?: Record<string, unknown>
}
export interface Captura extends Required<Pick<DadosCaptura, 'fotos'>> {
  id: string; seq: number; status: StatusCaptura; recebimento_id: string
  codigo_barras: string | null; tipo_codigo: string | null; referencia_fabricante: string | null
  nome: string | null; marca: string | null; grupo_id: string | null; grupo_nome: string | null; tipo_grade_id: string | null
  tamanho: string | null; cor: string | null; atributos: Record<string, string>; condicao: 'nova' | 'usada'; qtd: number
  preco_original: number | null; preco_original_fonte: FontePreco | null; preco_original_url: string | null
  custo_unit: number | null; custo_provisorio: boolean; preco_venda: number | null; exibir_preco_original: boolean
  origem_sugestao: OrigemSugestao | null; peca_id: string | null; variacao_id: string | null; peca_codigo: string | null
  leitura: Record<string, unknown> | null; descricao?: string | null
  unidades: UnidadeCaptura[]; criado_em: string
}
export interface Recebimento {
  id: string; numero: number; fornecedor_parceiro_id: string | null; fornecedor_nome: string | null; cenario: Cenario; status: StatusRecebimento
  local_id: string; local_nome: string | null; qtd_caixas: number | null; observacao: string | null; liberar_venda_antes_conciliar: boolean
  liberado_em: string | null; criado_em: string; entrada_id: string | null
  fornecedor_cfg: CfgFornecedor | null; pode_liberar: boolean; capturas: Captura[]
}
export interface Sugestao {
  origem: OrigemSugestao; encontrado: boolean; nome?: string | null; marca?: string | null; grupo_id?: string | null; tipo_grade_id?: string | null
  tamanho?: string | null; cor?: string | null; atributos?: Record<string, string> | null; condicao?: 'nova' | 'usada' | null
  referencia_fabricante?: string | null; preco_original?: number | null; preco_original_fonte?: FontePreco | null; preco_original_url?: string | null
  preco_venda?: number | null; custo_unit?: number | null; peca_id?: string | null; variacao_id?: string | null
  exibir_preco_original: boolean; site_url: string | null; busca_por: 'modelo' | 'referencia' | null
}
export interface Classificacao { grupo_id: string | null; grupo_nome: string | null; marca: string | null; cor: string | null; caracteristicas: Record<string, string> }
export interface PrecoSugerido { pela_margem: number | null; pelo_original: number | null; sugerido: number | null; regra: 'margem' | 'desconto_original'; margem_pct?: number | null; pct_desconto_original?: number | null }
export interface SkuSite { nome: string; cor: string | null; tamanho: string | null; ean: string | null; preco: number | null; disponivel: boolean | null }
export interface CandidatoSite {
  nome: string; url: string; preco: number | null; preco_de: number | null; referencia: string | null; modelo: string | null
  cores: string[]; tamanhos: string[]; skus: SkuSite[]; fotos: string[]; disponivel: boolean | null
  descricao?: string | null; caracteristicas?: string[]; composicao?: string | null
  /** 'planilha' = veio da planilha importada do fornecedor (0107a); sem valor = site */
  origem?: 'site' | 'planilha'
}
export type DestinoFotos = { recebimento: string } | { peca: string }
export interface DadosPecaFornecedor {
  id: string; codigo: string; nome: string; marca: string | null; descricao: string | null; referencia_fabricante: string | null; url_fabricante: string | null
  fotos: { url: string; path?: string }[]; fornecedores: { id: string; nome: string }[]
  variacoes: { id: string; tamanho: string; preco_original: number | null; preco_original_fonte: FontePreco | null; eans: string[] }[]
}
export interface EnriquecerPeca {
  descricao?: string; referencia_fabricante?: string; url_fabricante?: string; fotos?: { url: string; path?: string }[]
  preco_original_fonte?: FontePreco; variacoes?: { tamanho: string; preco_original?: number | null; ean?: string | null }[]; fornecedor_parceiro_id?: string | null
}
export interface BuscaSite { termo: string; plataforma: string | null; link_busca: string; candidatos: CandidatoSite[]; aviso: string | null; do_cache?: boolean }
/** Inventário (0105a): peça já cadastrada achada pelo código da etiqueta antiga, SKU, código de barras, referência ou nome. */
export interface ItemInventario {
  peca_id: string; variacao_id: string; peca_codigo: string; variacao_codigo: string; nome: string; marca: string | null
  grupo_id: string | null; grupo_nome: string | null; tipo_grade_id: string | null; tamanho: string; cor: string | null; condicao: 'nova' | 'usada'
  referencia_fabricante: string | null; preco_venda: number | null; preco_original: number | null; custo_unit: number | null
  exibir_preco_original: boolean | null; fotos: unknown[]; unidades_disponiveis: number; conferidas_nesta: number
}
export interface BuscaInventario { modo: 'unidade' | 'variacao' | 'codigo_barras' | 'peca' | 'nome' | 'vazio'; itens: ItemInventario[] }
export interface Divergencia { variacao_id: string; variacao_codigo: string; nome: string; tamanho: string; contadas: number; nao_encontradas: number; codigos_nao_encontrados: string[] }
export interface LinhaCatalogo { referencia?: string; codigo_barras?: string; nome?: string; cor?: string; tamanho?: string; preco?: string; url?: string
  /** 0107a: descrição do produto e links das fotos (separados por vírgula, ponto e vírgula ou espaço) */
  descricao?: string; fotos?: string }

const e = (empresa: string) => ({ p_empresa: empresa })

export const apiRecebimento = {
  fornecedores: (empresa: string, busca: string) => rpc<FornecedorRec[]>('recebimento_fornecedores', { ...e(empresa), p_busca: busca.trim() || null }),
  cfgObter: (empresa: string, parceiro: string) => rpc<CfgFornecedor>('fornecedor_recebimento_obter', { ...e(empresa), p_parceiro: parceiro }),
  cfgSalvar: (empresa: string, parceiro: string, dados: Partial<CfgFornecedor>) =>
    rpc<CfgFornecedor>('fornecedor_recebimento_salvar', { ...e(empresa), p_parceiro: parceiro, p_dados: dados }),
  catalogoImportar: (empresa: string, parceiro: string, linhas: LinhaCatalogo[], substituir: boolean) =>
    rpc<{ importadas: number }>('fornecedor_catalogo_importar', { ...e(empresa), p_parceiro: parceiro, p_linhas: linhas, p_substituir: substituir }),

  abrir: (empresa: string, dados: { fornecedor_parceiro_id: string | null; fornecedor_nome?: string | null; cenario: Cenario; local_id?: string | null; qtd_caixas?: number | null; observacao?: string | null; liberar_venda_antes_conciliar?: boolean }) =>
    rpc<Recebimento>('recebimento_abrir', { ...e(empresa), p_dados: dados }),
  atualizar: (empresa: string, id: string, dados: Record<string, unknown>) => rpc<Recebimento>('recebimento_atualizar', { ...e(empresa), p_recebimento: id, p_dados: dados }),
  listar: (empresa: string, status: string | null) => rpc<RecebimentoResumo[]>('recebimento_listar', { ...e(empresa), p_status: status || null }),
  obter: (empresa: string, id: string) => rpc<Recebimento>('recebimento_obter', { ...e(empresa), p_recebimento: id }),

  sugerir: (empresa: string, id: string, codigo: string | null, referencia: string | null) =>
    rpc<Sugestao>('recebimento_sugerir', { ...e(empresa), p_recebimento: id, p_codigo: codigo || null, p_referencia: referencia || null }),
  classificar: (empresa: string, texto: string) => rpc<Classificacao>('recebimento_classificar_texto', { ...e(empresa), p_texto: texto }),
  precoSugerido: (empresa: string, id: string, custo: number | null, original: number | null, grupo: string | null) =>
    rpc<PrecoSugerido>('recebimento_preco_sugerido', { ...e(empresa), p_recebimento: id, p_custo: custo, p_preco_original: original, p_grupo: grupo }),

  salvarCaptura: (empresa: string, id: string, captura: string | null, dados: DadosCaptura) =>
    rpc<Captura>('recebimento_salvar_captura', { ...e(empresa), p_recebimento: id, p_captura: captura, p_dados: dados }),
  etiquetar: (empresa: string, captura: string) => rpc<Captura & { unidade_ids?: string[]; ja_etiquetada?: boolean; adotadas?: number; criadas?: number }>('recebimento_etiquetar', { ...e(empresa), p_captura: captura }),
  descartar: (empresa: string, captura: string) => rpc<Captura>('recebimento_descartar_captura', { ...e(empresa), p_captura: captura }),
  estornar: (empresa: string, captura: string, motivo: string) => rpc<Captura>('recebimento_estornar_captura', { ...e(empresa), p_captura: captura, p_motivo: motivo }),
  liberarVenda: (empresa: string, id: string) => rpc<{ unidades_liberadas: number }>('recebimento_liberar_venda', { ...e(empresa), p_recebimento: id }),
  finalizar: (empresa: string, id: string) => rpc<unknown>('recebimento_finalizar', { ...e(empresa), p_recebimento: id }),
  reabrir: (empresa: string, id: string) => rpc<unknown>('recebimento_reabrir', { ...e(empresa), p_recebimento: id }),
  cancelar: (empresa: string, id: string) => rpc<unknown>('recebimento_cancelar', { ...e(empresa), p_recebimento: id }),
  inventarioBuscar: (empresa: string, texto: string, recebimento: string | null) =>
    rpc<BuscaInventario>('inventario_buscar', { ...e(empresa), p_texto: texto, p_recebimento: recebimento }),
  inventarioDivergencias: (empresa: string, recebimento: string) => rpc<Divergencia[]>('inventario_divergencias', { ...e(empresa), p_recebimento: recebimento }),
  /** Edge Function recebimento-site: procura o modelo no site do fabricante configurado no fornecedor. */
  buscarSite: (empresa: string, parceiro: string, termo: string) => funcao<BuscaSite>('recebimento-site', { empresa, parceiro, termo }),
  /** Copia as fotos de produto escolhidas para o bucket do catálogo (pecas-fotos): na pasta do recebimento (vão para a peça ao
   *  etiquetar) ou direto na pasta da peça. path/publico null = não deu para copiar aquela. */
  fotosDoSite: (empresa: string, parceiro: string, destino: DestinoFotos, urls: string[]) =>
    funcao<{ fotos: { url: string; path: string | null; publico?: string | null }[] }>('recebimento-site', { acao: 'fotos', empresa, parceiro, ...destino, urls }),
  /** Planilha importada do fornecedor, no mesmo formato dos resultados do site (0107a). */
  buscarPlanilha: (empresa: string, parceiro: string, texto: string) =>
    rpc<{ termo: string; candidatos: CandidatoSite[] }>('fornecedor_catalogo_buscar', { ...e(empresa), p_parceiro: parceiro, p_texto: texto }),
  /** Ficha da peça para enriquecer: descrição, referência, link, fotos, fornecedores ligados e preço original/EANs por tamanho. */
  pecaDadosFornecedor: (empresa: string, peca: string) => rpc<DadosPecaFornecedor>('peca_dados_fornecedor', { ...e(empresa), p_peca: peca }),
  /** Aplica na peça; sobrescrever = false só preenche o vazio. Fotos são sempre acrescentadas. */
  pecaEnriquecer: (empresa: string, peca: string, dados: EnriquecerPeca, sobrescrever: boolean) =>
    rpc<{ alterados: string[]; variacoes_atualizadas: number; codigos_ligados: number }>('peca_enriquecer', { ...e(empresa), p_peca: peca, p_dados: dados, p_sobrescrever: sobrescrever }),
}

// Fotos: bucket PRIVADO (a foto da etiqueta mostra o preço de fábrica). Caminho empresa/recebimento/uuid.jpg; exibição por URL assinada.
const BUCKET = 'recebimento-fotos'
export async function enviarFotoRecebimento(empresa: string, recebimento: string, arquivo: File): Promise<string> {
  const blob = await reduzirFoto(arquivo, 1600, 0.8)
  const path = `${empresa}/${recebimento}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (error) throw new Error(`Não foi possível enviar a foto: ${error.message}`)
  return path
}
const cacheUrl = new Map<string, { url: string; ate: number }>()
export async function urlsAssinadas(paths: string[]): Promise<Record<string, string>> {
  const agora = Date.now(); const saida: Record<string, string> = {}
  paths = paths.filter((p) => !/^https?:\/\//.test(p))   // foto do site do fabricante: já é uma URL pública
  const faltam = paths.filter((p) => { const c = cacheUrl.get(p); if (c && c.ate > agora) { saida[p] = c.url; return false } return true })
  if (faltam.length) {
    const { data } = await supabase.storage.from(BUCKET).createSignedUrls(faltam, 3600)
    for (const d of data ?? []) if (d.path && d.signedUrl) { saida[d.path] = d.signedUrl; cacheUrl.set(d.path, { url: d.signedUrl, ate: agora + 50 * 60 * 1000 }) }
  }
  return saida
}

/** Link para conferir o preço no site do fabricante. Tray tem busca por URL; nas outras plataformas abre o site. */
export function linkFabricante(site: string | null | undefined, plataforma: Plataforma | null | undefined, termo: string): string | null {
  if (!site) return null
  const base = /^https?:\/\//i.test(site) ? site.replace(/\/+$/, '') : `https://${site.replace(/\/+$/, '')}`
  if (plataforma === 'tray' && termo.trim()) return `${base}/loja/busca.php?palavra_busca=${encodeURIComponent(termo.trim())}`
  return base
}

/** Botão "Inventário" (tela Peças): retoma o inventário aberto mais recente ou abre um novo, e mostra a sessão na tela Recebimento. */
export async function abrirInventario(empresa: string): Promise<void> {
  const abertos = await apiRecebimento.listar(empresa, 'aberta')
  const id = abertos.find((r) => r.cenario === 'inventario')?.id
    ?? (await apiRecebimento.abrir(empresa, { fornecedor_parceiro_id: null, cenario: 'inventario' })).id
  gravarEstadoTela('recebimento.aberto', id)
  window.dispatchEvent(new CustomEvent('ane:recebimento-abrir', { detail: id }))
  window.dispatchEvent(new CustomEvent('ane:abrir-aba', { detail: 'recebimento' }))
}
