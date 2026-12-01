-- 0098a (pedido 049, fase 4): cotação de frete por provedor.
-- A equipe pede a cotação depois da conferência (o peso vem da balança, não do chute); o worker do
-- Melhor Envio responde pela outbox e grava as opções. Escolher uma opção cobra a cliente do mesmo
-- jeito que o valor digitado já fazia — muda só a origem do número.
-- Numeração 0098 porque 0094b/0094c/0094e já foram usados pelo módulo financeiro, e 0095 a 0097 pelo fluxo.

create table venda.cfg_frete_provedor (
  empresa_id uuid not null references crm.cad_empresa(id),
  provedor text not null check (provedor in ('melhor_envio','correios')),
  cotar boolean not null default true,     -- entra na comparação
  emitir boolean not null default false,   -- pode comprar etiqueta
  ordem int not null default 1,
  primary key (empresa_id, provedor)
);
alter table venda.cfg_frete_provedor enable row level security;
revoke all on venda.cfg_frete_provedor from anon, authenticated;
insert into venda.cfg_frete_provedor (empresa_id, provedor, cotar, emitir, ordem)
select id, 'melhor_envio', true, true, 1 from crm.cad_empresa on conflict do nothing;
insert into venda.cfg_frete_provedor (empresa_id, provedor, cotar, emitir, ordem)
select id, 'correios', false, false, 2 from crm.cad_empresa on conflict do nothing;

create table venda.mov_cotacao_frete (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references crm.cad_empresa(id),
  expedicao_id uuid not null references venda.mov_expedicao(id) on delete cascade,
  rodada int not null default 1,
  provedor text not null,
  servico_id text, servico text, transportadora text,
  custo numeric(12,2) check (custo >= 0),
  prazo_min int, prazo_max int,
  erro text, bruto jsonb,
  cotado_em timestamptz not null default now()
);
create index on venda.mov_cotacao_frete (expedicao_id, rodada);
alter table venda.mov_cotacao_frete enable row level security;
revoke all on venda.mov_cotacao_frete from anon, authenticated;

alter table venda.mov_expedicao
  add column provedor_frete text,
  add column cotacao_id uuid references venda.mov_cotacao_frete(id),
  add column cotacao_rodada int,
  add column cotacao_pedida_em timestamptz;

-- margem: quanto cobrar da cliente acima do custo cotado (0 = repassa o custo exato)
alter table venda.cfg_expedicao add column margem_frete_pct numeric(5,2) not null default 0 check (margem_frete_pct >= 0 and margem_frete_pct <= 200);

-- ---------------------------------------------------------------- pedir a cotação
create or replace function api.expedicao_cotar(p_empresa uuid, p_expedicao uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; v_rodada int; v_n int := 0; r record; v_modo text;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao']);
  select * into x from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa for update;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  if x.estado = 'aguardando_conferencia' then
    raise exception 'confira as peças e informe o peso antes de cotar o frete' using errcode = '22023';
  end if;
  if x.estado not in ('conferida','frete_cobrado') then
    raise exception 'o frete deste envio não pode mais ser alterado (situação: %)', x.estado using errcode = '22023';
  end if;
  if x.peso_g is null then raise exception 'informe o peso da caixa antes de cotar' using errcode = '22023'; end if;
  if x.endereco_id is null then raise exception 'a cliente está sem endereço de entrega' using errcode = '22023'; end if;

  v_rodada := coalesce(x.cotacao_rodada, 0) + 1;
  for r in select p.provedor from venda.cfg_frete_provedor p
            where p.empresa_id = p_empresa and p.cotar order by p.ordem loop
    select modo into v_modo from engine.cfg_integracao where empresa_id = p_empresa and integracao = r.provedor;
    if coalesce(v_modo, 'desligado') = 'desligado' then
      insert into venda.mov_cotacao_frete (empresa_id, expedicao_id, rodada, provedor, erro)
      values (p_empresa, x.id, v_rodada, r.provedor, 'integração desligada: ligue em Integrações → Fretes');
    else
      perform engine.enfileirar(p_empresa, r.provedor, 'cotar_frete',
        'cotar:' || x.id || ':' || v_rodada, 'expedicao', x.id::text,
        jsonb_build_object('expedicao_id', x.id, 'rodada', v_rodada), 1);
      v_n := v_n + 1;
    end if;
  end loop;
  if v_rodada = 1 and v_n = 0 and not exists (select 1 from venda.cfg_frete_provedor where empresa_id = p_empresa and cotar) then
    raise exception 'nenhum provedor de frete ativo: configure em Integrações → Fretes' using errcode = '22023';
  end if;
  update venda.mov_expedicao set cotacao_rodada = v_rodada, cotacao_pedida_em = now(), atualizado_em = now() where id = x.id;
  return jsonb_build_object('rodada', v_rodada, 'pedidos', v_n);
end $$;

create or replace function api.expedicao_cotacoes(p_empresa uuid, p_expedicao uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_expedicao;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','financeiro','leitura']);
  select * into x from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  select * into c from venda.cfg_expedicao where empresa_id = p_empresa;
  return jsonb_build_object(
    'rodada', x.cotacao_rodada, 'pedida_em', x.cotacao_pedida_em,
    'margem_pct', coalesce(c.margem_frete_pct, 0),
    'escolhida_id', x.cotacao_id,
    'opcoes', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'provedor', q.provedor, 'transportadora', q.transportadora, 'servico', q.servico,
        'custo', q.custo, 'a_cobrar', case when q.custo is null then null
                                           else round(q.custo * (1 + coalesce(c.margem_frete_pct, 0) / 100), 2) end,
        'prazo_min', q.prazo_min, 'prazo_max', q.prazo_max, 'erro', q.erro, 'cotado_em', q.cotado_em)
        order by (q.erro is not null), q.custo nulls last)
      from venda.mov_cotacao_frete q
     where q.expedicao_id = x.id and q.rodada = x.cotacao_rodada), '[]'::jsonb));
end $$;

-- o worker grava o resultado de uma rodada (uma chamada por provedor)
create or replace function api.svc_cotacao_registrar(p_expedicao uuid, p_rodada int, p_provedor text, p_opcoes jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare v_emp uuid; o jsonb; v_n int := 0;
begin
  select empresa_id into v_emp from venda.mov_expedicao where id = p_expedicao;
  if v_emp is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  delete from venda.mov_cotacao_frete where expedicao_id = p_expedicao and rodada = p_rodada and provedor = p_provedor;
  for o in select * from jsonb_array_elements(coalesce(p_opcoes, '[]'::jsonb)) loop
    insert into venda.mov_cotacao_frete (empresa_id, expedicao_id, rodada, provedor, servico_id, servico, transportadora,
                                         custo, prazo_min, prazo_max, erro, bruto)
    values (v_emp, p_expedicao, p_rodada, p_provedor, nullif(o ->> 'servico_id', ''), nullif(o ->> 'servico', ''),
            nullif(o ->> 'transportadora', ''), nullif(o ->> 'custo', '')::numeric,
            nullif(o ->> 'prazo_min', '')::int, nullif(o ->> 'prazo_max', '')::int, nullif(o ->> 'erro', ''), o);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- ---------------------------------------------------------------- escolher a cotação ao cobrar o frete
drop function if exists api.expedicao_definir_frete(uuid, uuid, numeric, text, int, boolean);

create or replace function api.expedicao_definir_frete(p_empresa uuid, p_expedicao uuid, p_valor numeric, p_servico text default null,
  p_prazo_dias int default null, p_gratis boolean default false, p_cotacao uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_expedicao; q venda.mov_cotacao_frete;
  v_cli uuid; v_pag uuid; v_cob uuid; v_tit uuid; v_cr uuid; v_venc date;
  v_servico text; v_prazo int; v_transp text; v_prov text; v_custo numeric;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao']);
  select * into x from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa for update;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  if x.estado = 'aguardando_conferencia' then
    raise exception 'confira as peças e informe o peso antes de cobrar o frete' using errcode = '22023';
  end if;
  if x.estado not in ('conferida','frete_cobrado') then
    raise exception 'o frete deste envio não pode mais ser alterado (situação: %)', x.estado using errcode = '22023';
  end if;
  if coalesce(p_valor, 0) < 0 then raise exception 'frete inválido' using errcode = '22023'; end if;

  v_servico := p_servico; v_prazo := p_prazo_dias; v_transp := x.transportadora; v_prov := null; v_custo := null;
  if p_cotacao is not null then
    select * into q from venda.mov_cotacao_frete where id = p_cotacao and expedicao_id = x.id;
    if q.id is null then raise exception 'cotação não encontrada para este envio' using errcode = 'P0002'; end if;
    if q.erro is not null then raise exception 'esta cotação veio com erro: %', q.erro using errcode = '22023'; end if;
    v_servico := coalesce(p_servico, q.servico); v_prazo := coalesce(p_prazo_dias, q.prazo_max);
    v_transp := q.transportadora; v_prov := q.provedor; v_custo := q.custo;
  end if;

  if x.cobranca_frete_id is not null then
    update venda.mov_cobranca set estado = 'cancelada' where id = x.cobranca_frete_id and estado = 'aberta';
  end if;
  perform venda._cancelar_titulo_frete(x.titulo_receber_id, 'frete do envio ' || coalesce(x.numero::text, '') || ' alterado');

  if coalesce(p_gratis, false) or coalesce(p_valor, 0) = 0 then
    update venda.mov_expedicao set valor_frete = 0, frete_gratis = true, servico = v_servico, prazo_dias = v_prazo,
           transportadora = v_transp, provedor_frete = v_prov, cotacao_id = p_cotacao, custo_frete = coalesce(v_custo, custo_frete),
           cobranca_frete_id = null, titulo_receber_id = null, estado = 'pronta', atualizado_em = now() where id = x.id;
    return jsonb_build_object('estado', 'pronta');
  end if;

  select p.cliente_id, p.parceiro_pagador_id into v_cli, v_pag from venda.rel_expedicao_pedido rp join venda.mov_pedido p on p.id = rp.pedido_id
   where rp.expedicao_id = x.id order by p.criado_em limit 1;
  insert into venda.mov_cobranca (empresa_id, cliente_id, live_id, valor_itens, frete, desconto, tipo, parceiro_pagador_id, expira_em)
  values (p_empresa, v_cli, null, 0, p_valor, 0, 'frete', coalesce(v_pag, x.parceiro_id), now() + interval '3 days') returning id into v_cob;

  select * into c from venda.cfg_expedicao where empresa_id = p_empresa;
  if c.natureza_receita_frete_id is null then
    raise exception 'configure a natureza de receita de frete em Expedição → Configuração' using errcode = '22023';
  end if;
  v_cr := venda._cr_receita_frete(p_empresa, x.id);
  if v_cr is null then raise exception 'configure o centro de resultado da receita de frete' using errcode = '22023'; end if;
  v_venc := (now() + interval '3 days')::date;
  v_tit := financeiro._novo_titulo(p_empresa,
    jsonb_build_object('tipo', 'R', 'parceiro_id', coalesce(v_pag, x.parceiro_id), 'vencimento', v_venc,
      'valor_original', p_valor, 'origem_tipo', 'expedicao', 'cobranca_id', v_cob,
      'historico', 'Frete do envio ' || coalesce(x.numero::text, '') || coalesce(' · ' || v_servico, '')),
    jsonb_build_array(jsonb_build_object('natureza_id', c.natureza_receita_frete_id, 'cr_id', v_cr, 'percentual', 100)));

  update venda.mov_expedicao set valor_frete = p_valor, frete_gratis = false, servico = v_servico, prazo_dias = v_prazo,
         transportadora = v_transp, provedor_frete = v_prov, cotacao_id = p_cotacao, custo_frete = coalesce(v_custo, custo_frete),
         cobranca_frete_id = v_cob, titulo_receber_id = v_tit, estado = 'frete_cobrado', atualizado_em = now() where id = x.id;
  return jsonb_build_object('estado', 'frete_cobrado', 'cobranca_id', v_cob, 'titulo_id', v_tit);
end $$;

-- fila e política: cotar é leitura, pode ser automático; o limite por hora é só uma trava contra laço maluco
select pgmq.create('q_melhor_envio') where not exists (select 1 from pgmq.list_queues() where queue_name = 'q_melhor_envio');
select pgmq.create('q_correios') where not exists (select 1 from pgmq.list_queues() where queue_name = 'q_correios');
insert into engine.cfg_politica_acao (empresa_id, integracao, tipo, modo, limite_por_hora)
select id, 'melhor_envio', 'cotar_frete', 'automatico', 300 from crm.cad_empresa
on conflict (empresa_id, integracao, tipo) do nothing;

revoke all on function api.expedicao_cotar(uuid, uuid), api.expedicao_cotacoes(uuid, uuid),
  api.svc_cotacao_registrar(uuid, int, text, jsonb),
  api.expedicao_definir_frete(uuid, uuid, numeric, text, int, boolean, uuid) from public, anon, authenticated;
grant execute on function api.expedicao_cotar(uuid, uuid), api.expedicao_cotacoes(uuid, uuid),
  api.expedicao_definir_frete(uuid, uuid, numeric, text, int, boolean, uuid) to authenticated;
