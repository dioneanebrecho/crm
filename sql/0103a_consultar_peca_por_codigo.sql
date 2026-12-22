-- 0103a: consulta da peça pelo código da unidade (o que o QR da etiqueta abre). Só leitura; função nova, nada existente muda.
-- Aceita o código da unidade (305672-42-001) ou o número curto da live. Exige login e papel na empresa; não devolve custo.
-- O preço é o do tamanho quando ele tem preço próprio; senão, o da peça (mesma regra da etiqueta e do pedido).
create or replace function api.consultar_peca_por_codigo(p_empresa uuid, p_codigo text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora','expedicao','financeiro','leitura']);
  select jsonb_build_object(
           'unidade', jsonb_build_object('codigo', u.codigo, 'estado', u.estado, 'local', l.nome),
           'tamanho', v.tamanho, 'atributos_tamanho', coalesce(v.atributos, '{}'::jsonb),
           'preco', coalesce(v.preco_tabela, p.preco_tabela),
           'peca', jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nome', p.nome, 'descricao', p.descricao, 'categoria', p.categoria,
                     'marca', p.marca, 'condicao', p.condicao, 'tipo_grade_id', p.tipo_grade_id, 'atributos', coalesce(p.atributos, '{}'::jsonb),
                     'fotos', coalesce(p.fotos, '[]'::jsonb)),
           'grade', (select coalesce(jsonb_agg(jsonb_build_object('tamanho', g.tamanho, 'disponiveis', g.disp) order by g.tamanho), '[]'::jsonb)
                       from (select v2.tamanho, (select count(*) from catalogo.cad_unidade u2 where u2.variacao_id = v2.id and u2.estado = 'disponivel') disp
                               from catalogo.cad_variacao v2 where v2.peca_id = p.id) g))
    into r
    from catalogo.cad_unidade u
    join catalogo.cad_local l on l.id = u.local_id
    join catalogo.cad_variacao v on v.id = u.variacao_id
    join catalogo.cad_peca p on p.id = v.peca_id
   where u.empresa_id = p_empresa and u.id = venda._unidade_do_codigo(p_empresa, p_codigo);
  return r;   -- nulo = código não encontrado nesta empresa
end $$;
revoke all on function api.consultar_peca_por_codigo(uuid, text) from public, anon;
grant execute on function api.consultar_peca_por_codigo(uuid, text) to authenticated;
