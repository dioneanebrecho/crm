import { rpc } from './api'
import type { Atributos } from './apiGrades'
import type { EstadoExpedicao } from './apiExpedicao'
import type { SituacaoFinanceira, StatusPedido } from './apiPedidos'

// Peça a partir do código da unidade ou do número curto (migration 0103a). Nulo = código não encontrado. Não traz custo.
export interface PecaConsultada {
  unidade: { codigo: string; estado: string; local: string }
  tamanho: string; atributos_tamanho: Atributos; preco: number | null
  peca: { id: string; codigo: string; nome: string; descricao: string | null; categoria: string | null; marca: string | null
          condicao: 'nova' | 'usada'; tipo_grade_id: string | null; atributos: Atributos; fotos: unknown }
  grade: { tamanho: string; disponiveis: number }[]
}

export const consultarPeca = (empresa: string, codigo: string) =>
  rpc<PecaConsultada | null>('consultar_peca_por_codigo', { p_empresa: empresa, p_codigo: codigo })

// Consulta de estoque pela etiqueta (migration 0104a): a peça e o que está acontecendo com a unidade.
// `unidade` nula = o código é de uma etiqueta antiga (tamanho ou peça), sem unidade definida. `tamanho` nulo = código da peça.
export interface EstoqueConsultado extends Omit<PecaConsultada, 'unidade' | 'tamanho' | 'grade'> {
  unidade: PecaConsultada['unidade'] | null
  tamanho: string | null
  grade: { tamanho: string; disponiveis: number; reservadas: number }[]
  reserva: { cliente: string | null; expira_em: string | null; canal: string | null; vip: boolean } | null
  fila: number
  pedido: { numero: string | null; status: StatusPedido; situacao_financeira: SituacaoFinanceira; cliente: string | null } | null
  envio: { numero: number | null; estado: EstadoExpedicao; transportadora: string | null; rastreio: string | null; enviada_em: string | null; entregue_em: string | null } | null
}

export const consultarEstoque = (empresa: string, codigo: string) =>
  rpc<EstoqueConsultado | null>('consultar_estoque', { p_empresa: empresa, p_codigo: codigo })
