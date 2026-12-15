import { funcao, rpc } from './api'

// Pedido único por cliente no Bling (0099a). A separação e a etiqueta do Bling são por pedido;
// aqui os pedidos do mesmo cliente aguardando despacho viram UM pedido consolidado, e os originais
// vão para a situação "Agrupado" (sem cancelar). Simular e conferir não gravam nada no Bling.
export interface PedidoBling {
  bling_id: number; numero: number; data: string; total: number; itens: number | null
  situacao_id: number; vendedor_id: number | null; loja_id: number | null
}
export interface ClienteFila {
  contato_bling_id: number; contato: string | null; pedidos: number; itens: number; total: number
  primeiro: string; ultimo: string; vendedores: number; lojas: number; lista: PedidoBling[]
}
export type EstadoConsolidacao = 'simulado' | 'conferido' | 'aprovado' | 'criado' | 'concluido' | 'erro' | 'descartado'
export interface Origem extends PedidoBling { estado: 'pendente' | 'agrupado' | 'erro' | 'descartado'; erro: string | null; estornado?: boolean }
export interface Consolidacao {
  id: string; contato_bling_id: number; contato: string | null; vendedor_id: number | null; loja_id: number | null
  estado: EstadoConsolidacao; erro: string | null; diferencas: { alertas?: string[]; problemas?: string[] } | null
  total_origem: number; itens_origem: number; total_novo: number | null; itens_novo: number | null
  itens_previstos: { codigo: string; descricao: string; quantidade: number; valor: number; desconto: number }[] | null
  pedido_novo_id: number | null; pedido_novo_numero: number | null
  conferido_em: string | null; aprovado_em: string | null; gravado_em: string | null
  retomar?: boolean // erro no meio da gravação (estoque estornado/agrupado/consolidado criado): aprovar de novo retoma
  origens: Origem[] | null
}
export interface ItemPedido { codigo: string | null; descricao: string | null; tamanho: string | null; quantidade: number; valor_unit: number; desconto: number; valor_total: number }
export interface PedidoDetalhe extends Omit<PedidoBling, 'itens'> { tem_nota: boolean; origem_estado: string | null; problema: string | null; observacoes: string | null; observacoes_internas: string | null; itens: ItemPedido[] | null }
export interface Lote { lote: string; criado_em: string; clientes: number; pedidos: number; total: number; por_estado: Record<string, number> }
export interface CfgConsolidacao { situacoes_origem: number[]; dias: number; situacao_agrupado_id: number | null; situacao_consolidado_id: number | null }
export interface SituacaoBling { id: number; nome: string; herdada: number | null }
// período de pesquisa dos pedidos (datas AAAA-MM-DD); null = padrão da configuração
export interface Periodo { de: string | null; ate: string | null }
export interface ProgressoItem {
  id: string; contato: string; estado: EstadoConsolidacao; erro: string | null; origens: number
  etapa: 'conferir' | 'gravar' | null; feito: number | null; total: number | null; inicio: string | null; em: string | null
}
export interface Progresso { agora: string; itens: ProgressoItem[] }

export const ESTADO_CONS: Record<EstadoConsolidacao, string> = {
  simulado: 'Simulado', conferido: 'Conferido no Bling', aprovado: 'Aprovado', criado: 'Criando…',
  concluido: 'Consolidado', erro: 'Com problema', descartado: 'Descartado',
}

export const apiBlingConsolidar = {
  fila: (empresa: string, per: Periodo) => rpc<ClienteFila[]>('bling_agrupar_fila', { p_empresa: empresa, p_dias: null, p_de: per.de, p_ate: per.ate }),
  simular: (empresa: string, contatos: number[] | null, per: Periodo) =>
    rpc<{ lote: string | null; clientes: number; pedidos: number }>('bling_consolidar_simular', { p_empresa: empresa, p_contatos: contatos, p_dias: null, p_de: per.de, p_ate: per.ate }),
  pedidosCliente: (empresa: string, contato: number, consolidacao: string | null, per: Periodo = { de: null, ate: null }) =>
    rpc<PedidoDetalhe[]>('bling_agrupar_pedidos_cliente', { p_empresa: empresa, p_contato: contato, p_consolidacao: consolidacao, p_de: per.de, p_ate: per.ate }),
  // andamento da conferência/gravação, gravado pela Edge Function a cada pedido (0099g)
  progresso: (empresa: string, lote: string) => rpc<Progresso>('bling_consolidar_progresso', { p_empresa: empresa, p_lote: lote }),
  removerOrigens: (empresa: string, consolidacao: string, blingIds: number[] | null) =>
    rpc<{ tirados: number; restam: number; descartada: boolean }>('bling_consolidar_remover_origens', { p_empresa: empresa, p_consolidacao: consolidacao, p_bling_ids: blingIds }),
  lotes: (empresa: string) => rpc<Lote[]>('bling_consolidar_lotes', { p_empresa: empresa }),
  lote: (empresa: string, lote: string) => rpc<Consolidacao[]>('bling_consolidar_lote', { p_empresa: empresa, p_lote: lote }),
  aprovar: (empresa: string, lote: string, ids: string[] | null, limite: number | null) =>
    rpc<number>('bling_consolidar_aprovar', { p_empresa: empresa, p_lote: lote, p_ids: ids, p_limite: limite }),
  descartar: (empresa: string, lote: string) => rpc<number>('bling_consolidar_descartar', { p_empresa: empresa, p_lote: lote }),
  cfg: (empresa: string) => rpc<CfgConsolidacao>('bling_consolidar_cfg', { p_empresa: empresa }),
  salvarCfg: (empresa: string, dados: Partial<CfgConsolidacao>) => rpc<void>('bling_consolidar_cfg_salvar', { p_empresa: empresa, p_dados: dados }),
  // Edge Function: confere (só leitura) as simuladas e grava as aprovadas, alguns clientes por chamada
  processar: (empresa: string, lote: string) =>
    funcao<{ resultado: Record<string, number>; restam: boolean }>('bling-consolidar-pedidos', { acao: 'processar', empresa, lote }),
  situacoes: (empresa: string) => funcao<{ situacoes: SituacaoBling[] }>('bling-consolidar-pedidos', { acao: 'situacoes', empresa }),
}
