-- 0099g: período de/até na fila de consolidação + progresso por pedido na conferência/gravação (Edge Function).
-- Compatível com o painel anterior: os parâmetros novos têm default null.

-- progresso da consolidação em andamento (gravado pela Edge Function a cada pedido)
alter table bling.mov_consolidacao
  add column if not exists prog_etapa text,
  add column if not exists prog_feito int,
  add column if not exists prog_total int,
  add column if not exists prog_inicio timestamptz,
  add column if not exists prog_em timestamptz;

drop function if exists bling._pedidos_despacho(uuid, int);
create or replace function bling._pedidos_despacho(p_empresa uuid, p_dias int default null, p_de date default null, p_ate date default null)
returns setof bling.cad_pedido language sql stable security definer set search_path = '' as $$
  select p.* from bling.cad_pedido p
   left join bling.cfg_consolidacao c on c.empresa_id = p.empresa_id
   where p.empresa_id = p_empresa and coalesce(p.nfe_bling_id, 0) = 0
     and p.situacao_id = any(coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]))
     and p.data >= coalesce(p_de, current_date - coalesce(p_dias, c.dias, 30))
     and (p_ate is null or p.data <= p_ate)
     and not exists (select 1 from bling.mov_consolidacao_origem o where o.empresa_id = p.empresa_id and o.bling_id = p.bling_id and o.estado in ('pendente','agrupado'))
     and not exists (select 1 from bling.mov_consolidacao m where m.empresa_id = p.empresa_id and m.pedido_novo_id = p.bling_id)
$$;
revoke all on function bling._pedidos_despacho(uuid, int, date, date) from public, anon, authenticated;

drop function if exists api.bling_agrupar_fila(uuid, int);
create or replace function api.bling_agrupar_fila(p_empresa uuid, p_dias int default null, p_de date default null, p_ate date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  return coalesce((select jsonb_agg(c order by (c->>'pedidos')::int desc, c->>'contato') from (
    select jsonb_build_object(
      'contato_bling_id', p.contato_bling_id, 'contato', max(p.contato_nome),
      'pedidos', count(*), 'itens', sum(coalesce(p.itens_qtd, 0)), 'total', sum(p.total), 'primeiro', min(p.data), 'ultimo', max(p.data),
      'vendedores', count(distinct coalesce(p.vendedor_id, 0)), 'lojas', count(distinct coalesce(p.loja_id, 0)),
      'lista', jsonb_agg(jsonb_build_object('bling_id', p.bling_id, 'numero', p.numero, 'data', p.data, 'total', p.total, 'itens', p.itens_qtd,
                 'situacao_id', p.situacao_id, 'vendedor_id', p.vendedor_id, 'loja_id', p.loja_id) order by p.data, p.numero)) c
      from bling._pedidos_despacho(p_empresa, p_dias, p_de, p_ate) p
     group by p.contato_bling_id having count(*) > 1) s), '[]'::jsonb);
end $$;

drop function if exists api.bling_consolidar_simular(uuid, bigint[], int);
create or replace function api.bling_consolidar_simular(p_empresa uuid, p_contatos bigint[] default null, p_dias int default null, p_de date default null, p_ate date default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_lote uuid := gen_random_uuid(); v_n int; v_p int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  if p_de is not null and p_ate is not null and p_de > p_ate then raise exception 'Período inválido: a data inicial é depois da final.'; end if;
  -- simulações anteriores ainda não aprovadas desses clientes saem da frente
  update bling.mov_consolidacao_origem o set estado = 'descartado'
    from bling.mov_consolidacao m
   where m.id = o.consolidacao_id and m.empresa_id = p_empresa and m.estado in ('simulado','conferido','erro') and o.estado = 'pendente'
     and (p_contatos is null or m.contato_bling_id = any(p_contatos));
  update bling.mov_consolidacao set estado = 'descartado'
   where empresa_id = p_empresa and estado in ('simulado','conferido') and (p_contatos is null or contato_bling_id = any(p_contatos));

  drop table if exists tmp_base;
  create temp table tmp_base on commit drop as
    select p.* from bling._pedidos_despacho(p_empresa, p_dias, p_de, p_ate) p where p_contatos is null or p.contato_bling_id = any(p_contatos);
  delete from tmp_base b where b.contato_bling_id in (select contato_bling_id from tmp_base group by 1 having count(*) < 2);

  insert into bling.mov_consolidacao (empresa_id, lote, contato_bling_id, contato_nome, vendedor_id, loja_id, total_origem, itens_origem)
  select p_empresa, v_lote, b.contato_bling_id, max(b.contato_nome),
         (array_agg(s.vendedor_id))[1], (array_agg(s.loja_id))[1], sum(b.total), sum(coalesce(b.itens_qtd, 0))
    from tmp_base b
    join lateral (select x.vendedor_id, x.loja_id from tmp_base x where x.contato_bling_id = b.contato_bling_id
                   order by x.data, x.numero limit 1) s on true
   group by b.contato_bling_id;
  get diagnostics v_n = row_count;

  insert into bling.mov_consolidacao_origem (consolidacao_id, empresa_id, bling_id, numero, data, total, itens, situacao_id, vendedor_id, loja_id)
  select m.id, p_empresa, b.bling_id, b.numero, b.data, b.total, b.itens_qtd, b.situacao_id, b.vendedor_id, b.loja_id
    from tmp_base b join bling.mov_consolidacao m on m.lote = v_lote and m.contato_bling_id = b.contato_bling_id;
  get diagnostics v_p = row_count;
  return jsonb_build_object('lote', case when v_n > 0 then v_lote end, 'clientes', v_n, 'pedidos', v_p);
end $$;

drop function if exists api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid);
create or replace function api.bling_agrupar_pedidos_cliente(p_empresa uuid, p_contato bigint, p_consolidacao uuid default null, p_de date default null, p_ate date default null) returns jsonb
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
              else p.bling_id in (select x.bling_id from bling._pedidos_despacho(p_empresa, null, p_de, p_ate) x where x.contato_bling_id = p_contato) end), '[]'::jsonb);
end $$;

create or replace function api.svc_bling_consolidar_progresso(p_id uuid, p_etapa text, p_feito int, p_total int)
returns void language sql security definer set search_path = '' as $$
  update bling.mov_consolidacao
     set prog_inicio = case when p_feito = 0 or prog_etapa is distinct from p_etapa or prog_inicio is null then now() else prog_inicio end,
         prog_etapa = p_etapa, prog_feito = p_feito, prog_total = p_total, prog_em = now()
   where id = p_id;
$$;

-- progresso do lote para o painel (consulta a cada 1–2 s enquanto processa)
create or replace function api.bling_consolidar_progresso(p_empresa uuid, p_lote uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  return jsonb_build_object('agora', now(), 'itens', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.id, 'contato', coalesce(m.contato_nome, m.contato_bling_id::text), 'estado', m.estado, 'erro', m.erro,
      'origens', (select count(*) from bling.mov_consolidacao_origem o where o.consolidacao_id = m.id and o.estado <> 'descartado'),
      'etapa', m.prog_etapa, 'feito', m.prog_feito, 'total', m.prog_total, 'inicio', m.prog_inicio, 'em', m.prog_em) order by m.contato_nome)
    from bling.mov_consolidacao m where m.empresa_id = p_empresa and m.lote = p_lote and m.estado <> 'descartado'), '[]'::jsonb));
end $$;

revoke all on function api.svc_bling_consolidar_progresso(uuid, text, int, int) from public, anon, authenticated;
grant execute on function api.svc_bling_consolidar_progresso(uuid, text, int, int) to service_role;
revoke all on function api.bling_agrupar_fila(uuid, int, date, date), api.bling_consolidar_simular(uuid, bigint[], int, date, date),
  api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid, date, date), api.bling_consolidar_progresso(uuid, uuid) from public, anon;
grant execute on function api.bling_agrupar_fila(uuid, int, date, date), api.bling_consolidar_simular(uuid, bigint[], int, date, date),
  api.bling_agrupar_pedidos_cliente(uuid, bigint, uuid, date, date), api.bling_consolidar_progresso(uuid, uuid) to authenticated;
