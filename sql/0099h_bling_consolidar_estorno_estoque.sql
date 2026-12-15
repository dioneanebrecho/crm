-- 0099h: consolidação com estorno do estoque dos originais (provisório até o pedido nascer no CRM).
-- Por quê: os originais já lançaram estoque no Bling (peça única, saldo 1 -> 0) e o consolidado também lança,
-- então o Bling recusava o consolidado com "saldo insuficiente".
-- Fluxo por cliente (Edge Function bling-consolidar-pedidos):
--   1. backup: relê cada original e grava aqui situação, itens e o pedido inteiro (antes) antes de mexer;
--   2. originais vão para "Agrupado" (o estoque deles ainda está lançado, então não lança de novo);
--   3. estorna o estoque de cada original (POST /pedidos/vendas/{id}/estornar-estoque) e marca estoque_estornado_em;
--   4. confere o saldo e cria o consolidado com os itens na ordem dos pedidos (ele lança o estoque);
--   5. se falhar antes do consolidado existir: relança o estoque dos estornados e volta a situação do backup.
-- Se a função cair no meio, a linha fica em 'erro' com o backup; "aprovar" de novo retoma de onde parou.

alter table bling.mov_consolidacao_origem
  add column if not exists situacao_backup bigint,          -- situação do original no Bling antes de gravar
  add column if not exists backup_em timestamptz,
  add column if not exists estoque_estornado_em timestamptz, -- estoque do original estornado e ainda não relançado
  add column if not exists estoque_relancado_em timestamptz;

-- registra backup/estorno/relançamento de um original (só a Edge Function, com a chave de serviço)
create or replace function api.svc_bling_consolidar_backup(p_id uuid, p_bling_id bigint, p_evento text, p_dados jsonb default null, p_erro text default null)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_evento not in ('backup','estornado','relancado','situacao_restaurada') then raise exception 'evento inválido: %', p_evento; end if;
  update bling.mov_consolidacao_origem set
    antes = case when p_evento = 'backup' then coalesce(p_dados, antes) else antes end,
    situacao_backup = case when p_evento = 'backup' then coalesce((p_dados->'situacao'->>'id')::bigint, situacao_backup) else situacao_backup end,
    backup_em = case when p_evento = 'backup' then now() else backup_em end,
    estoque_estornado_em = case p_evento when 'estornado' then now() when 'relancado' then null else estoque_estornado_em end,
    estoque_relancado_em = case when p_evento = 'relancado' then now() else estoque_relancado_em end,
    estado = case when p_evento = 'situacao_restaurada' then 'pendente' else estado end,
    erro = p_erro
   where consolidacao_id = p_id and bling_id = p_bling_id;
  return case when found then 'ok' else 'desconhecido' end;
end $$;
revoke all on function api.svc_bling_consolidar_backup(uuid, bigint, text, jsonb, text) from public, anon, authenticated;
grant execute on function api.svc_bling_consolidar_backup(uuid, bigint, text, jsonb, text) to service_role;

-- Uma linha em 'erro' que já mexeu no Bling (consolidado criado, original agrupado ou estoque estornado) não pode ser descartada:
-- ela volta para 'aprovado' e a gravação retoma do ponto onde parou.
create or replace function bling._consolidacao_iniciada(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from bling.mov_consolidacao m where m.id = p_id and m.pedido_novo_id is not null)
      or exists (select 1 from bling.mov_consolidacao_origem o where o.consolidacao_id = p_id
                  and (o.estado = 'agrupado' or o.estoque_estornado_em is not null))
$$;
revoke all on function bling._consolidacao_iniciada(uuid) from public, anon, authenticated;

create or replace function api.bling_consolidar_aprovar(p_empresa uuid, p_lote uuid, p_ids uuid[] default null, p_limite int default null) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int; c bling.cfg_consolidacao;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  select * into c from bling.cfg_consolidacao where empresa_id = p_empresa;
  if c.situacao_agrupado_id is null or c.situacao_consolidado_id is null then
    raise exception 'configure as situações "Agrupado" e "Agrupado – a separar" antes de aprovar';
  end if;
  update bling.mov_consolidacao set estado = 'aprovado', aprovado_em = now(), aprovado_por = auth.uid(), tentativas = 0
   where id in (select id from bling.mov_consolidacao where empresa_id = p_empresa and lote = p_lote
                   and (estado = 'conferido' or (estado = 'erro' and bling._consolidacao_iniciada(id))) -- retomar
                   and (p_ids is null or id = any(p_ids)) order by contato_nome limit p_limite);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- simular/descartar: nunca descartam original com estoque estornado (o backup é a única pista para relançar)
create or replace function api.bling_consolidar_simular(p_empresa uuid, p_contatos bigint[] default null, p_dias int default null, p_de date default null, p_ate date default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_lote uuid := gen_random_uuid(); v_n int; v_p int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  if p_de is not null and p_ate is not null and p_de > p_ate then raise exception 'Período inválido: a data inicial é depois da final.'; end if;
  if exists (select 1 from bling.mov_consolidacao m where m.empresa_id = p_empresa and m.estado = 'erro' and bling._consolidacao_iniciada(m.id)
               and (p_contatos is null or m.contato_bling_id = any(p_contatos))) then
    raise exception 'Há consolidação com erro no meio da gravação (estoque estornado ou pedido agrupado). Aprove de novo para retomar antes de simular.';
  end if;
  update bling.mov_consolidacao_origem o set estado = 'descartado'
    from bling.mov_consolidacao m
   where m.id = o.consolidacao_id and m.empresa_id = p_empresa and m.estado in ('simulado','conferido','erro') and o.estado = 'pendente'
     and o.estoque_estornado_em is null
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

create or replace function api.bling_consolidar_descartar(p_empresa uuid, p_lote uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  update bling.mov_consolidacao_origem o set estado = 'descartado' from bling.mov_consolidacao m
   where m.id = o.consolidacao_id and m.empresa_id = p_empresa and m.lote = p_lote and m.estado in ('simulado','conferido','aprovado','erro')
     and o.estado = 'pendente' and not bling._consolidacao_iniciada(m.id);
  update bling.mov_consolidacao m set estado = 'descartado'
   where empresa_id = p_empresa and lote = p_lote and estado in ('simulado','conferido','aprovado','erro') and not bling._consolidacao_iniciada(m.id);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- tarefas: cada original leva o próprio estado de backup/estorno para a função saber onde retomar
create or replace function api.bling_consolidar_tarefas(p_empresa uuid, p_lote uuid, p_limite int default 5) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  return jsonb_build_object('cfg', api.bling_consolidar_cfg(p_empresa),
    'tarefas', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'acao', case m.estado when 'simulado' then 'conferir' else 'gravar' end,
      'contato_bling_id', m.contato_bling_id, 'vendedor_id', m.vendedor_id, 'loja_id', m.loja_id,
      'pedido_novo_id', m.pedido_novo_id, 'corpo_post', case when m.estado <> 'simulado' then m.corpo_post end, 'estoque_antes', m.estoque_antes,
      'origens', (select jsonb_agg(jsonb_build_object('bling_id', o.bling_id, 'numero', o.numero, 'total', o.total, 'situacao_id', o.situacao_id, 'estado', o.estado,
                         'situacao_backup', o.situacao_backup, 'estornado', o.estoque_estornado_em is not null) order by o.data, o.numero)
                    from bling.mov_consolidacao_origem o where o.consolidacao_id = m.id and o.estado <> 'descartado')))
    from (select * from bling.mov_consolidacao where empresa_id = p_empresa and lote = p_lote and estado in ('simulado','aprovado','criado')
            and tentativas < 3 order by (estado <> 'simulado') desc, contato_nome limit greatest(1, least(p_limite, 10))) m), '[]'::jsonb));
end $$;

-- lote: mostra no painel quais originais estão com estoque estornado e se a linha pode ser retomada
create or replace function api.bling_consolidar_lote(p_empresa uuid, p_lote uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'contato_bling_id', m.contato_bling_id, 'contato', m.contato_nome,
      'vendedor_id', m.vendedor_id, 'loja_id', m.loja_id, 'estado', m.estado, 'erro', m.erro, 'diferencas', m.diferencas,
      'total_origem', m.total_origem, 'itens_origem', m.itens_origem, 'total_novo', m.total_novo, 'itens_novo', m.itens_novo,
      'itens_previstos', (select jsonb_agg(jsonb_build_object('codigo', i->>'codigo', 'descricao', i->>'descricao', 'quantidade', (i->>'quantidade')::numeric,
                              'valor', (i->>'valor')::numeric, 'desconto', (i->>'desconto')::numeric)) from jsonb_array_elements(m.corpo_post->'itens') i),
      'pedido_novo_id', m.pedido_novo_id, 'pedido_novo_numero', m.pedido_novo_numero,
      'conferido_em', m.conferido_em, 'aprovado_em', m.aprovado_em, 'gravado_em', m.gravado_em,
      'retomar', m.estado = 'erro' and bling._consolidacao_iniciada(m.id),
      'origens', (select jsonb_agg(jsonb_build_object('bling_id', o.bling_id, 'numero', o.numero, 'data', o.data, 'total', o.total, 'itens', o.itens,
                         'situacao_id', o.situacao_id, 'vendedor_id', o.vendedor_id, 'loja_id', o.loja_id, 'estado', o.estado, 'erro', o.erro,
                         'estornado', o.estoque_estornado_em is not null) order by o.data, o.numero)
                    from bling.mov_consolidacao_origem o where o.consolidacao_id = m.id))
      order by m.contato_nome)
    from bling.mov_consolidacao m where m.empresa_id = p_empresa and m.lote = p_lote), '[]'::jsonb);
end $$;

-- estoque de referência gravado ANTES de mexer nos originais (a retomada compara com ele)
create or replace function api.svc_bling_consolidar_estoque_antes(p_id uuid, p_estoque jsonb)
returns text language plpgsql security definer set search_path = '' as $$
begin
  update bling.mov_consolidacao set estoque_antes = p_estoque where id = p_id and estado in ('aprovado','erro');
  return case when found then 'ok' else 'ignorado' end;
end $$;
revoke all on function api.svc_bling_consolidar_estoque_antes(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.svc_bling_consolidar_estoque_antes(uuid, jsonb) to service_role;
