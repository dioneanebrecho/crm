-- 0099a: pedido único por cliente no Bling (consolidação).
-- Por quê: a separação e a etiqueta do Bling são por pedido, e os vendedores lançam um pedido por negociação.
-- Estoque: na Ane a baixa acontece na emissão da nota, então só o consolidado pode receber nota; os originais nunca.
-- O Bling não junta pedidos, então o CRM cria um pedido consolidado e muda os originais para a situação "Agrupado"
-- (sem cancelar: o estoque não volta e as contas a receber dos originais ficam como estão).
-- Fluxo: fila por cliente -> simular (lote local) -> conferir no Bling (Edge Function, só leitura)
--        -> aprovar (admin/gestor; pode ser piloto de 1) -> gravar (POST do consolidado + troca de situação dos originais).
-- Nada é gravado no Bling sem a linha estar 'aprovado' e sem as duas situações configuradas em bling.cfg_consolidacao.

create table if not exists bling.cfg_consolidacao (
  empresa_id uuid primary key,
  situacoes_origem bigint[] not null default array[9,79542,79543]::bigint[], -- Atendido + personalizadas ("À retirar - SM", "Aguardando pgto de frete")
  situacao_agrupado_id bigint,      -- situação nova para os ORIGINAIS ("Agrupado"); precisa manter a baixa de estoque
  situacao_consolidado_id bigint,   -- situação nova para o CONSOLIDADO ("Agrupado – a separar"); aparece na separação/checkout
  dias int not null default 30,
  atualizado_em timestamptz not null default now()
);
revoke all on bling.cfg_consolidacao from anon, authenticated;

create table if not exists bling.mov_consolidacao (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null,
  lote uuid not null,
  contato_bling_id bigint not null,
  contato_nome text,
  vendedor_id bigint,
  loja_id bigint,
  estado text not null default 'simulado'
    check (estado in ('simulado','conferido','aprovado','criado','concluido','erro','descartado')),
  total_origem numeric, itens_origem int,
  total_novo numeric, itens_novo int,
  corpo_post jsonb,                 -- o pedido consolidado que será (ou foi) enviado
  pedido_novo_id bigint, pedido_novo_numero bigint,
  estoque_antes jsonb, estoque_depois jsonb,
  diferencas jsonb, erro text,
  tentativas int not null default 0,
  criado_em timestamptz not null default now(), criado_por uuid default auth.uid(),
  conferido_em timestamptz, aprovado_em timestamptz, aprovado_por uuid, gravado_em timestamptz
);
create index if not exists ix_consolidacao_lote on bling.mov_consolidacao (lote, estado);
revoke all on bling.mov_consolidacao from anon, authenticated;

create table if not exists bling.mov_consolidacao_origem (
  consolidacao_id uuid not null references bling.mov_consolidacao(id) on delete cascade,
  empresa_id uuid not null,
  bling_id bigint not null,
  numero bigint, data date, total numeric, itens int, situacao_id bigint, vendedor_id bigint, loja_id bigint,
  antes jsonb,                      -- o pedido como estava no Bling na conferência
  estado text not null default 'pendente' check (estado in ('pendente','agrupado','erro','descartado')),
  erro text,
  primary key (consolidacao_id, bling_id)
);
-- um pedido original só pode estar em uma consolidação ativa
create unique index if not exists ux_consolidacao_origem_ativa on bling.mov_consolidacao_origem (empresa_id, bling_id) where estado in ('pendente','agrupado');
revoke all on bling.mov_consolidacao_origem from anon, authenticated;

-- Pedidos aguardando despacho: sem nota, nas situações configuradas, no período, e fora de outra consolidação.
create or replace function bling._pedidos_despacho(p_empresa uuid, p_dias int default null)
returns setof bling.cad_pedido language sql stable security definer set search_path = '' as $$
  select p.* from bling.cad_pedido p
   left join bling.cfg_consolidacao c on c.empresa_id = p.empresa_id
   where p.empresa_id = p_empresa and coalesce(p.nfe_bling_id, 0) = 0
     and p.situacao_id = any(coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]))
     and p.data >= current_date - coalesce(p_dias, c.dias, 30)
     and not exists (select 1 from bling.mov_consolidacao_origem o where o.empresa_id = p.empresa_id and o.bling_id = p.bling_id and o.estado in ('pendente','agrupado'))
     and not exists (select 1 from bling.mov_consolidacao m where m.empresa_id = p.empresa_id and m.pedido_novo_id = p.bling_id)
$$;
revoke all on function bling._pedidos_despacho(uuid, int) from public, anon, authenticated;

-- Fila: clientes com mais de um pedido aguardando despacho.
create or replace function api.bling_agrupar_fila(p_empresa uuid, p_dias int default null) returns jsonb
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
      from bling._pedidos_despacho(p_empresa, p_dias) p
     group by p.contato_bling_id having count(*) > 1) s), '[]'::jsonb);
end $$;

-- Simular: um consolidado por cliente com TODOS os pedidos dele aguardando despacho.
-- Vendedor/loja do consolidado: os do primeiro pedido do cliente (decisão da Ane, 14/12/2026).
create or replace function api.bling_consolidar_simular(p_empresa uuid, p_contatos bigint[] default null, p_dias int default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_lote uuid := gen_random_uuid(); v_n int; v_p int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  -- simulações anteriores ainda não aprovadas desses clientes saem da frente
  update bling.mov_consolidacao_origem o set estado = 'descartado'
    from bling.mov_consolidacao m
   where m.id = o.consolidacao_id and m.empresa_id = p_empresa and m.estado in ('simulado','conferido','erro') and o.estado = 'pendente'
     and (p_contatos is null or m.contato_bling_id = any(p_contatos));
  update bling.mov_consolidacao set estado = 'descartado'
   where empresa_id = p_empresa and estado in ('simulado','conferido') and (p_contatos is null or contato_bling_id = any(p_contatos));

  drop table if exists tmp_base;
  create temp table tmp_base on commit drop as
    select p.* from bling._pedidos_despacho(p_empresa, p_dias) p where p_contatos is null or p.contato_bling_id = any(p_contatos);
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

create or replace function api.bling_consolidar_lotes(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  return coalesce((select jsonb_agg(l order by l->>'criado_em' desc) from (
    select jsonb_build_object('lote', m.lote, 'criado_em', min(m.criado_em), 'clientes', count(*), 'total', sum(m.total_origem),
      'pedidos', (select count(*) from bling.mov_consolidacao_origem o join bling.mov_consolidacao x on x.id = o.consolidacao_id where x.lote = m.lote),
      'por_estado', (select jsonb_object_agg(e.estado, e.n) from (select estado, count(*) n from bling.mov_consolidacao x where x.lote = m.lote group by 1) e)) l
      from bling.mov_consolidacao m where m.empresa_id = p_empresa and m.criado_em > now() - interval '30 days'
     group by m.lote limit 20) s), '[]'::jsonb);
end $$;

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
      'origens', (select jsonb_agg(jsonb_build_object('bling_id', o.bling_id, 'numero', o.numero, 'data', o.data, 'total', o.total, 'itens', o.itens,
                         'situacao_id', o.situacao_id, 'vendedor_id', o.vendedor_id, 'loja_id', o.loja_id, 'estado', o.estado, 'erro', o.erro) order by o.data, o.numero)
                    from bling.mov_consolidacao_origem o where o.consolidacao_id = m.id))
      order by m.contato_nome)
    from bling.mov_consolidacao m where m.empresa_id = p_empresa and m.lote = p_lote), '[]'::jsonb);
end $$;

-- Aprovar: só admin/gestor, só o que já foi conferido no Bling, e só com as duas situações configuradas.
create or replace function api.bling_consolidar_aprovar(p_empresa uuid, p_lote uuid, p_ids uuid[] default null, p_limite int default null) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int; c bling.cfg_consolidacao;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  select * into c from bling.cfg_consolidacao where empresa_id = p_empresa;
  if c.situacao_agrupado_id is null or c.situacao_consolidado_id is null then
    raise exception 'configure as situações "Agrupado" e "Agrupado – a separar" antes de aprovar';
  end if;
  update bling.mov_consolidacao set estado = 'aprovado', aprovado_em = now(), aprovado_por = auth.uid()
   where id in (select id from bling.mov_consolidacao where empresa_id = p_empresa and lote = p_lote
                   and (estado = 'conferido' or (estado = 'erro' and pedido_novo_id is not null)) -- retomar um consolidado já criado
                   and (p_ids is null or id = any(p_ids)) order by contato_nome limit p_limite);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function api.bling_consolidar_descartar(p_empresa uuid, p_lote uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  update bling.mov_consolidacao_origem o set estado = 'descartado' from bling.mov_consolidacao m
   where m.id = o.consolidacao_id and m.empresa_id = p_empresa and m.lote = p_lote and m.estado in ('simulado','conferido','aprovado','erro') and o.estado = 'pendente';
  update bling.mov_consolidacao set estado = 'descartado'
   where empresa_id = p_empresa and lote = p_lote and estado in ('simulado','conferido','aprovado','erro') and pedido_novo_id is null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function api.bling_consolidar_cfg(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c bling.cfg_consolidacao;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','leitura']);
  select * into c from bling.cfg_consolidacao where empresa_id = p_empresa;
  return jsonb_build_object('situacoes_origem', coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]), 'dias', coalesce(c.dias, 30),
    'situacao_agrupado_id', c.situacao_agrupado_id, 'situacao_consolidado_id', c.situacao_consolidado_id);
end $$;

create or replace function api.bling_consolidar_cfg_salvar(p_empresa uuid, p_dados jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  insert into bling.cfg_consolidacao (empresa_id) values (p_empresa) on conflict do nothing;
  update bling.cfg_consolidacao set
    situacoes_origem = coalesce((select array_agg(x::bigint) from jsonb_array_elements_text(p_dados->'situacoes_origem') x), situacoes_origem),
    dias = coalesce((p_dados->>'dias')::int, dias),
    situacao_agrupado_id = case when p_dados ? 'situacao_agrupado_id' then nullif(p_dados->>'situacao_agrupado_id','')::bigint else situacao_agrupado_id end,
    situacao_consolidado_id = case when p_dados ? 'situacao_consolidado_id' then nullif(p_dados->>'situacao_consolidado_id','')::bigint else situacao_consolidado_id end,
    atualizado_em = now()
   where empresa_id = p_empresa;
end $$;

-- Tarefas para a Edge Function (chamada com o JWT do usuário): conferir as simuladas e gravar as aprovadas.
create or replace function api.bling_consolidar_tarefas(p_empresa uuid, p_lote uuid, p_limite int default 5) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  return jsonb_build_object('cfg', api.bling_consolidar_cfg(p_empresa),
    'tarefas', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'acao', case m.estado when 'simulado' then 'conferir' else 'gravar' end,
      'contato_bling_id', m.contato_bling_id, 'vendedor_id', m.vendedor_id, 'loja_id', m.loja_id,
      'pedido_novo_id', m.pedido_novo_id, 'corpo_post', case when m.estado <> 'simulado' then m.corpo_post end, 'estoque_antes', m.estoque_antes,
      'origens', (select jsonb_agg(jsonb_build_object('bling_id', o.bling_id, 'numero', o.numero, 'total', o.total, 'situacao_id', o.situacao_id, 'estado', o.estado) order by o.data, o.numero)
                    from bling.mov_consolidacao_origem o where o.consolidacao_id = m.id and o.estado <> 'descartado')))
    from (select * from bling.mov_consolidacao where empresa_id = p_empresa and lote = p_lote and estado in ('simulado','aprovado','criado')
            and tentativas < 3 order by (estado <> 'simulado') desc, contato_nome limit greatest(1, least(p_limite, 10))) m), '[]'::jsonb));
end $$;

-- Registros da Edge Function (só chave de serviço). Erro numa gravação trava o resto do lote (volta para 'conferido').
create or replace function api.svc_bling_consolidar_registrar(p_id uuid, p_estado text, p_dados jsonb default '{}'::jsonb, p_erro text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare m bling.mov_consolidacao;
begin
  select * into m from bling.mov_consolidacao where id = p_id for update;
  if m.id is null then return 'desconhecido'; end if;
  if p_estado not in ('conferido','criado','concluido','erro') then raise exception 'estado inválido: %', p_estado; end if;
  if p_estado = 'conferido' and m.estado <> 'simulado' then return 'ignorado_' || m.estado; end if;
  if p_estado in ('criado','concluido') and m.estado not in ('aprovado','criado') then return 'ignorado_' || m.estado; end if;
  update bling.mov_consolidacao set estado = p_estado, tentativas = case when p_estado = 'erro' then tentativas + 1 else tentativas end,
         corpo_post = coalesce(p_dados->'corpo_post', corpo_post),
         total_novo = coalesce((p_dados->>'total_novo')::numeric, total_novo), itens_novo = coalesce((p_dados->>'itens_novo')::int, itens_novo),
         pedido_novo_id = coalesce((p_dados->>'pedido_novo_id')::bigint, pedido_novo_id),
         pedido_novo_numero = coalesce((p_dados->>'pedido_novo_numero')::bigint, pedido_novo_numero),
         estoque_antes = coalesce(p_dados->'estoque_antes', estoque_antes), estoque_depois = coalesce(p_dados->'estoque_depois', estoque_depois),
         diferencas = coalesce(p_dados->'diferencas', diferencas), erro = p_erro,
         conferido_em = case when p_estado = 'conferido' then now() else conferido_em end,
         gravado_em = case when p_estado = 'concluido' then now() else gravado_em end
   where id = p_id;
  if p_estado = 'erro' and m.estado in ('aprovado','criado') then
    update bling.mov_consolidacao set estado = 'conferido', aprovado_em = null, aprovado_por = null where lote = m.lote and estado = 'aprovado' and id <> p_id;
  end if;
  return 'ok';
end $$;

create or replace function api.svc_bling_consolidar_origem(p_id uuid, p_bling_id bigint, p_estado text, p_antes jsonb default null, p_erro text default null)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_estado not in ('pendente','agrupado','erro') then raise exception 'estado inválido: %', p_estado; end if;
  update bling.mov_consolidacao_origem set estado = p_estado, antes = coalesce(p_antes, antes), erro = p_erro
   where consolidacao_id = p_id and bling_id = p_bling_id;
  return case when found then 'ok' else 'desconhecido' end;
end $$;

revoke all on function api.svc_bling_consolidar_registrar(uuid, text, jsonb, text), api.svc_bling_consolidar_origem(uuid, bigint, text, jsonb, text) from public, anon, authenticated;
grant execute on function api.svc_bling_consolidar_registrar(uuid, text, jsonb, text), api.svc_bling_consolidar_origem(uuid, bigint, text, jsonb, text) to service_role;
revoke all on function api.bling_agrupar_fila(uuid, int), api.bling_consolidar_simular(uuid, bigint[], int), api.bling_consolidar_lotes(uuid),
  api.bling_consolidar_lote(uuid, uuid), api.bling_consolidar_aprovar(uuid, uuid, uuid[], int), api.bling_consolidar_descartar(uuid, uuid),
  api.bling_consolidar_cfg(uuid), api.bling_consolidar_cfg_salvar(uuid, jsonb), api.bling_consolidar_tarefas(uuid, uuid, int) from public, anon;
grant execute on function api.bling_agrupar_fila(uuid, int), api.bling_consolidar_simular(uuid, bigint[], int), api.bling_consolidar_lotes(uuid),
  api.bling_consolidar_lote(uuid, uuid), api.bling_consolidar_aprovar(uuid, uuid, uuid[], int), api.bling_consolidar_descartar(uuid, uuid),
  api.bling_consolidar_cfg(uuid), api.bling_consolidar_cfg_salvar(uuid, jsonb), api.bling_consolidar_tarefas(uuid, uuid, int) to authenticated;
