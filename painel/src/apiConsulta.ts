import { rpc } from './api'
import type { Atributos } from './apiGrades'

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
