-- 0099d: detalhe dos pedidos no modal "ver pedidos" da consolidação: itens (código, descrição, tamanho, valor)
-- e as observações do pedido (onde a equipe anota COD, TAM, PG OK).
-- Com p_consolidacao: os originais daquela consolidação. Sem: os pedidos do cliente na fila de despacho.
drop function if exists api.bling_agrupar_pedidos_cliente(uuid, bigint, int);
create or replace function api.bling_agrupar_pedidos_cliente(p_empresa uuid, p_contato bigint, p_consolidacao uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  return coalesce((select jsonb_agg(jsonb_build_object(
      'bling_id', p.bling_id, 'numero', p.numero, 'data', p.data, 'total', p.total, 'situacao_id', p.situacao_id,
      'vendedor_id', p.vendedor_id, 'loja_id', p.loja_id, 'tem_nota', coalesce(p.nfe_bling_id, 0) <> 0,
      'observacoes', nullif(trim(d.payload->>'observacoes'), ''),
      'observacoes_internas', nullif(trim(d.payload->>'observacoesInternas'), ''),
      'itens', (select jsonb_agg(jsonb_build_object('codigo', i.codigo, 'descricao', i.descricao,
                   'tamanho', nullif(trim(substring(i.descricao from '(?i)tam:\s*([^\s]+)')), ''),
                   'quantidade', i.quantidade, 'valor_unit', i.valor_unit, 'desconto', i.desconto, 'valor_total', i.valor_total) order by i.seq)
                  from bling.cad_pedido_item i where i.empresa_id = p.empresa_id and i.pedido_bling_id = p.bling_id))
      order by p.data, p.numero)
    from bling.cad_pedido p
    left join bling.raw_pedido d on d.empresa_id = p.empresa_id and d.bling_id = p.bling_id and d.nivel = 'detalhe'
   where p.empresa_id = p_empresa and p.contato_bling_id = p_contato
     and case when p_consolidacao is not null
              then p.bling_id in (select o.bling_id from bling.mov_consolidacao_origem o join bling.mov_consolidacao m on m.id = o.consolidacao_id
                                   where o.consolidacao_id = p_consolidacao and m.empresa_id = p_empresa)
              else p.bling_id in (select x.bling_id from bling._pedidos_despacho(p_empresa, null) x where x.contato_bling_id = p_contato) end), '[]'::jsonb);
end $$;
revoke all on function api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid) from public, anon;
grant execute on function api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid) to authenticated;
