import { funcao, rpc } from './api'

// Pedidos nascidos no CRM (0100a-f). O pedido nasce na reserva da peça (live, link, vitrine, WhatsApp ou manual)
// e se atualiza sozinho: status do pedido, situação da peça e situação financeira são três dimensões separadas.
export type StatusPedido = 'pre_pedido' | 'confirmado' | 'em_separacao' | 'enviado' | 'entregue' | 'nao_concluido' | 'cancelado'
export type SituacaoFinanceira = 'sem_cobranca' | 'aguardando_pagamento' | 'a_receber_vip' | 'pago_parcial' | 'pago' | 'em_revisao' | 'estornado'
export type EstadoItem = 'reservado' | 'reservado_vip' | 'vendido' | 'liberado'

export const STATUS: Record<StatusPedido, { rotulo: string; selo: string; dica: string }> = {
  pre_pedido: { rotulo: 'Pré-pedido', selo: 'reservada', dica: 'Peça reservada, ainda não paga. Vale até o prazo da reserva.' },
  confirmado: { rotulo: 'Confirmado', selo: 'disponivel', dica: 'Pago, ou VIP dentro do limite: pedido válido.' },
  em_separacao: { rotulo: 'Em separação', selo: 'disponivel', dica: 'Entrou num envio da Expedição (conferência e frete).' },
  enviado: { rotulo: 'Enviado', selo: 'vendida', dica: 'Postado com rastreio.' },
  entregue: { rotulo: 'Entregue', selo: 'vendida', dica: 'Entrega confirmada.' },
  nao_concluido: { rotulo: 'Não concluído', selo: 'baixada', dica: 'As reservas venceram ou passaram para a próxima da fila, sem pagamento.' },
  cancelado: { rotulo: 'Cancelado', selo: 'baixada', dica: 'Cancelado pela equipe.' },
}
export const FINANCEIRO: Record<SituacaoFinanceira, { rotulo: string; selo: string }> = {
  sem_cobranca: { rotulo: 'Sem cobrança', selo: 'devolvida' },
  aguardando_pagamento: { rotulo: 'Aguardando pagamento', selo: 'reservada' },
  a_receber_vip: { rotulo: 'A receber (VIP)', selo: 'reservada' },
  pago_parcial: { rotulo: 'Pago parcial', selo: 'reservada' },
  pago: { rotulo: 'Pago', selo: 'disponivel' },
  em_revisao: { rotulo: 'Em revisão', selo: 'baixada' },
  estornado: { rotulo: 'Estornado', selo: 'baixada' },
}
export const ESTADO_ITEM: Record<EstadoItem, { rotulo: string; selo: string }> = {
  reservado: { rotulo: 'Reservada', selo: 'reservada' },
  reservado_vip: { rotulo: 'Reservada VIP', selo: 'reservada' },
  vendido: { rotulo: 'Vendida', selo: 'vendida' },
  liberado: { rotulo: 'Liberada', selo: 'baixada' },
}
export const CANAIS: { valor: string; rotulo: string }[] = [
  { valor: 'manual', rotulo: 'Pedido manual' }, { valor: 'whatsapp', rotulo: 'WhatsApp' }, { valor: 'loja', rotulo: 'Loja física' },
  { valor: 'ig_feed', rotulo: 'Instagram feed' }, { valor: 'ig_story', rotulo: 'Instagram Story' }, { valor: 'ig_reels', rotulo: 'Instagram Reels' },
  { valor: 'live', rotulo: 'Live' }, { valor: 'link', rotulo: 'Link direto' }, { valor: 'outro', rotulo: 'Outro' },
]
export const rotuloCanal = (c: string | null) => CANAIS.find((x) => x.valor === c)?.rotulo ?? c ?? '—'

export interface PedidoLinha {
  id: string; numero: string; criado_em: string; status: StatusPedido; status_em: string; situacao_financeira: SituacaoFinanceira
  canal: string | null; vendedor_id: string | null; parceiro_id: string | null; cliente: string | null
  valor_itens: number; frete: number; desconto: number; pecas: number; liberadas: number; vence_em: string | null
  envio: { id: string; numero: number | null; estado: string; rastreio: string | null } | null; bling_pedido_id: number | null
}
export interface ItemPedido {
  id: string; reserva_id: string; descricao: string; valor: number; estado: EstadoItem; motivo_liberacao: string | null; canal: string | null
  criado_em: string; unidade: string; sku: string; tamanho: string; peca_codigo: string; foto: string | null; expira_em: string | null
  vip: boolean; oferta: string | null; oferta_tipo: string | null; cobranca_aberta: boolean
}
export interface PedidoDetalhe {
  id: string; numero: string; criado_em: string; status: StatusPedido; status_em: string; fechado_em: string | null
  situacao_financeira: SituacaoFinanceira; estado: string; canal: string | null; vendedor_id: string | null; observacao: string | null
  valor_itens: number; frete: number; desconto: number; bling_pedido_id: number | null; nfe_numero: string | null
  cliente: { parceiro_id: string; nome: string; vip: boolean; bloqueado: boolean } | null
  endereco: { id: string; cep: string; logradouro: string; numero: string; complemento: string | null; bairro: string | null; municipio: string; uf: string } | null
  itens: ItemPedido[]
  cobrancas: { id: string; tipo: string; estado: string; valor_total: number; frete: number; desconto: number; link_url: string | null; expira_em: string | null; criada_em: string }[]
  envio: { id: string; numero: number | null; estado: string; rastreio: string | null; transportadora: string | null; enviada_em: string | null; entregue_em: string | null } | null
  historico: { campo: 'status' | 'situacao_financeira'; de: string | null; para: string; ator: string; em: string }[]
}
export interface PecaParaPedido {
  variacao_id: string; sku: string; tamanho: string; peca: string; peca_codigo: string; foto: string | null; preco: number | null
  disponiveis: number; unidade_id: string | null; unidade: string | null
}
export interface ResumoPedidos { status: Partial<Record<StatusPedido, number>>; financeiro: Partial<Record<SituacaoFinanceira, number>>; vencendo_1h: number }
export interface FiltroPedidos { status: string; financeiro: string; busca: string; de: string; ate: string }
export interface SituacaoPecasBling {
  produtos_bling: number; variacoes_bling: number; pecas: number; variacoes: number; saldos_lidos: number; saldo_lido_em: string | null
  com_saldo: number; unidades_disponiveis: number
}

const nulo = (v: string) => (v.trim() === '' ? null : v.trim())

export const apiPedidos = {
  listar: (empresa: string, f: FiltroPedidos, limite = 300) => rpc<PedidoLinha[]>('pedidos', {
    p_empresa: empresa, p_status: nulo(f.status), p_financeiro: nulo(f.financeiro), p_busca: nulo(f.busca), p_de: nulo(f.de), p_ate: nulo(f.ate), p_limite: limite }),
  resumo: (empresa: string) => rpc<ResumoPedidos>('pedidos_resumo', { p_empresa: empresa }),
  obter: (empresa: string, pedido: string) => rpc<PedidoDetalhe>('pedido_obter', { p_empresa: empresa, p_pedido: pedido }),
  buscarPecas: (empresa: string, busca: string) => rpc<PecaParaPedido[]>('pedido_buscar_pecas', { p_empresa: empresa, p_busca: busca }),
  adicionar: (empresa: string, parceiro: string, canal: string, alvo: { codigo?: string; unidade?: string }) =>
    rpc<{ pedido_id: string; reserva_id: string; expira_em: string; vip: boolean }>('pedido_adicionar', {
      p_empresa: empresa, p_parceiro: parceiro, p_codigo: alvo.codigo ?? null, p_canal: canal, p_unidade: alvo.unidade ?? null }),
  removerItem: (empresa: string, item: string, motivo: string) =>
    rpc<{ resultado: string; passou_para_fila: boolean }>('pedido_remover_item', { p_empresa: empresa, p_item: item, p_motivo: motivo }),
  cobrar: (empresa: string, pedido: string, frete: number, desconto: number) =>
    rpc<{ cobranca_id: string; valor_total: number; expira_em: string | null }>('pedido_cobrar', { p_empresa: empresa, p_pedido: pedido, p_frete: frete, p_desconto: desconto }),
  marcarPago: (empresa: string, pedido: string, metodo: string, motivo: string) =>
    rpc<{ resultado: string; valor: number; status: StatusPedido; situacao_financeira: SituacaoFinanceira }>('pedido_marcar_pago', {
      p_empresa: empresa, p_pedido: pedido, p_metodo: metodo, p_motivo: motivo }),
  definirEndereco: (empresa: string, pedido: string, endereco: string) =>
    rpc<null>('pedido_definir_endereco', { p_empresa: empresa, p_pedido: pedido, p_endereco: endereco }),
  salvarObservacao: (empresa: string, pedido: string, obs: string) =>
    rpc<null>('pedido_observacao_salvar', { p_empresa: empresa, p_pedido: pedido, p_observacao: obs }),
  cancelar: (empresa: string, pedido: string, motivo: string) =>
    rpc<{ resultado: string; pecas_liberadas: number }>('pedido_cancelar', { p_empresa: empresa, p_pedido: pedido, p_motivo: motivo }),
  cfgSituacaoBling: (empresa: string) => rpc<{ chave: string; situacao_bling_id: number | null; rotulo: string | null }[]>('cfg_situacao_bling_obter', { p_empresa: empresa }),
  salvarCfgSituacaoBling: (empresa: string, chave: string, id: number | null, rotulo: string) =>
    rpc<null>('cfg_situacao_bling_salvar', { p_empresa: empresa, p_chave: chave, p_situacao_bling_id: id, p_rotulo: rotulo }),
  // Códigos do Bling viram Peças (0100e)
  pecasBlingSituacao: (empresa: string) => rpc<SituacaoPecasBling>('bling_pecas_situacao', { p_empresa: empresa }),
  pecasBlingImportar: (empresa: string) => rpc<Record<string, number>>('bling_pecas_importar', { p_empresa: empresa }),
  lerSaldosBling: (empresa: string) => funcao<{ lidos: number; restam: boolean }>('bling-saldos', { empresa }),
  gerarUnidades: (empresa: string, local: string) => rpc<{ unidades_criadas: number; variacoes_sem_saldo_lido: number }>('bling_gerar_unidades', { p_empresa: empresa, p_local: local }),
}

// Fase 2 (0101a): um pedido no Bling por envio, criado quando a conferência termina e só depois de aprovado na tela.
export type EstadoBlingEnvio = 'aguardando_aprovacao' | 'aprovado' | 'enviando' | 'criado' | 'erro' | 'cancelado'
export const ESTADO_BLING_ENVIO: Record<EstadoBlingEnvio, { rotulo: string; selo: string }> = {
  aguardando_aprovacao: { rotulo: 'Aguardando aprovação', selo: 'reservada' },
  aprovado: { rotulo: 'Aprovado (na fila)', selo: 'disponivel' },
  enviando: { rotulo: 'Enviando ao Bling', selo: 'disponivel' },
  criado: { rotulo: 'Criado no Bling', selo: 'vendida' },
  erro: { rotulo: 'Erro', selo: 'baixada' },
  cancelado: { rotulo: 'Descartado', selo: 'devolvida' },
}
export interface BlingEnvio {
  expedicao_id: string; envio: number | null; envio_estado: string; cliente: string | null; estado: EstadoBlingEnvio; total: number | null
  alertas: string[]; corpo: { numeroLoja?: string; itens?: { codigo: string; descricao: string; valor: number; quantidade: number; produto?: { id: number } }[]
    transporte?: { frete?: number }; desconto?: { valor: number }; contato?: { id: number } }
  situacao_desejada: string | null; situacao_aplicada: string | null; bling_pedido_id: number | null; bling_numero: number | null
  erro: string | null; aprovado_em: string | null; enviado_em: string | null; criado_em: string
}
export interface CfgBlingPedido {
  ativo: boolean; loja_id: number | null; vendedor_id: number | null; frete_por_conta: number; observacao: string | null
  situacoes: { chave: string; situacao_bling_id: number | null; rotulo: string | null }[]
}
export const apiBlingEnvio = {
  listar: (empresa: string, estado?: string) => rpc<BlingEnvio[]>('bling_envios', { p_empresa: empresa, p_estado: estado ?? null }),
  atualizarPrevia: (empresa: string, expedicao: string) => rpc<null>('bling_envio_atualizar_previa', { p_empresa: empresa, p_expedicao: expedicao }),
  aprovar: (empresa: string, expedicao: string) => rpc<null>('bling_envio_aprovar', { p_empresa: empresa, p_expedicao: expedicao }),
  descartar: (empresa: string, expedicao: string) => rpc<null>('bling_envio_descartar', { p_empresa: empresa, p_expedicao: expedicao }),
  cfg: (empresa: string) => rpc<CfgBlingPedido>('cfg_bling_pedido_obter', { p_empresa: empresa }),
  salvarCfg: (empresa: string, d: Partial<Omit<CfgBlingPedido, 'situacoes'>>) => rpc<null>('cfg_bling_pedido_salvar', { p_empresa: empresa, p_dados: d }),
  processar: (empresa: string) => funcao<{ criados: number; situacoes: number; erros: string[] }>('bling-pedidos-worker', { empresa }),
}
