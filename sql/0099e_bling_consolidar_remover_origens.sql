-- 0099e: tirar pedidos de uma consolidação (ex.: já ganharam nota no Bling) e deixá-la pronta para conferir de novo.
-- O problema de cada original vem da conferência (origem.erro) ou do pedido lido no Bling (origem.antes).

-- problema de um original, a partir do que a conferência leu no Bling
create or replace function bling._problema_origem(o bling.mov_consolidacao_origem, p_contato bigint, p_situacoes bigint[]) returns text
language sql stable set search_path = '' as $$
  select coalesce(o.erro, case
    when o.antes is null then null
    when coalesce((o.antes->'notaFiscal'->>'id')::bigint, 0) <> 0 then 'já tem nota no Bling'
    when (o.antes->'contato'->>'id')::bigint <> p_contato then 'é de outro cliente'
    when not ((o.antes->'situacao'->>'id')::bigint = any(p_situacoes)) then 'mudou de situação no Bling'
    when abs((o.antes->>'total')::numeric - coalesce(o.total, 0)) > 0.01 then 'mudou de valor no Bling' end)
$$;

-- detalhe dos pedidos (modal): com consolidação, traz o estado e o problema de cada original
drop function if exists api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid);
create or replace function api.bling_agrupar_pedidos_cliente(p_empresa uuid, p_contato bigint, p_consolidacao uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_sit bigint[];
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  select coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]) into v_sit
    from (select 1) x left join bling.cfg_consolidacao c on c.empresa_id = p_empresa;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'bling_id', p.bling_id, 'numero', p.numero, 'data', p.data, 'total', p.total, 'situacao_id', p.situacao_id,
      'vendedor_id', p.vendedor_id, 'loja_id', p.loja_id,
      'tem_nota', coalesce(p.nfe_bling_id, 0) <> 0 or coalesce((o.antes->'notaFiscal'->>'id')::bigint, 0) <> 0,
      'origem_estado', o.estado, 'problema', case when o.consolidacao_id is not null then bling._problema_origem(o, p_contato, v_sit) end,
      'observacoes', nullif(trim(coalesce(o.antes->>'observacoes', d.payload->>'observacoes')), ''),
      'observacoes_internas', nullif(trim(coalesce(o.antes->>'observacoesInternas', d.payload->>'observacoesInternas')), ''),
      'itens', (select jsonb_agg(jsonb_build_object('codigo', i.codigo, 'descricao', i.descricao,
                   'tamanho', nullif(trim(substring(i.descricao from '(?i)tam:\s*([^\s]+)')), ''),
                   'quantidade', i.quantidade, 'valor_unit', i.valor_unit, 'desconto', i.desconto, 'valor_total', i.valor_total) order by i.seq)
                  from bling.cad_pedido_item i where i.empresa_id = p.empresa_id and i.pedido_bling_id = p.bling_id))
      order by p.data, p.numero)
    from bling.cad_pedido p
    left join bling.raw_pedido d on d.empresa_id = p.empresa_id and d.bling_id = p.bling_id and d.nivel = 'detalhe'
    left join bling.mov_consolidacao_origem o on o.consolidacao_id = p_consolidacao and o.bling_id = p.bling_id and o.estado <> 'descartado'
   where p.empresa_id = p_empresa and p.contato_bling_id = p_contato
     and case when p_consolidacao is not null then o.consolidacao_id is not null
              else p.bling_id in (select x.bling_id from bling._pedidos_despacho(p_empresa, null) x where x.contato_bling_id = p_contato) end), '[]'::jsonb);
end $$;

-- Tirar originais da consolidação. p_bling_ids null = tira os que têm problema. A consolidação volta para 'simulado'
-- (precisa conferir de novo). Se sobrar menos de 2 pedidos, ela é descartada.
create or replace function api.bling_consolidar_remover_origens(p_empresa uuid, p_consolidacao uuid, p_bling_ids bigint[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m bling.mov_consolidacao; v_sit bigint[]; v_tirados int; v_restam int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  select * into m from bling.mov_consolidacao where id = p_consolidacao and empresa_id = p_empresa for update;
  if m.id is null then raise exception 'consolidação não encontrada'; end if;
  if m.pedido_novo_id is not null or m.estado not in ('simulado','conferido','erro') then
    raise exception 'esta consolidação já foi aprovada ou gravada; não dá mais para tirar pedidos';
  end if;
  select coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]) into v_sit
    from (select 1) x left join bling.cfg_consolidacao c on c.empresa_id = p_empresa;
  update bling.mov_consolidacao_origem o set estado = 'descartado'
   where o.consolidacao_id = m.id and o.estado = 'pendente'
     and case when p_bling_ids is null then bling._problema_origem(o, m.contato_bling_id, v_sit) is not null else o.bling_id = any(p_bling_ids) end;
  get diagnostics v_tirados = row_count;
  select count(*) into v_restam from bling.mov_consolidacao_origem where consolidacao_id = m.id and estado = 'pendente';
  update bling.mov_consolidacao_origem set erro = null where consolidacao_id = m.id and estado = 'pendente';
  update bling.mov_consolidacao set
      estado = case when v_restam < 2 then 'descartado' else 'simulado' end,
      total_origem = (select sum(total) from bling.mov_consolidacao_origem where consolidacao_id = m.id and estado = 'pendente'),
      itens_origem = (select sum(coalesce(itens, 0)) from bling.mov_consolidacao_origem where consolidacao_id = m.id and estado = 'pendente'),
      corpo_post = null, total_novo = null, itens_novo = null, diferencas = null, erro = null, tentativas = 0, conferido_em = null
   where id = m.id;
  if v_restam < 2 then
    update bling.mov_consolidacao_origem set estado = 'descartado' where consolidacao_id = m.id and estado = 'pendente';
  end if;
  return jsonb_build_object('tirados', v_tirados, 'restam', v_restam, 'descartada', v_restam < 2);
end $$;
revoke all on function api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid), api.bling_consolidar_remover_origens(uuid, uuid, bigint[]) from public, anon;
grant execute on function api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid), api.bling_consolidar_remover_origens(uuid, uuid, bigint[]) to authenticated;
revoke all on function bling._problema_origem(bling.mov_consolidacao_origem, bigint, bigint[]) from public, anon, authenticated;
