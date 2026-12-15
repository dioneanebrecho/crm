-- 0100a: pedido de venda nascendo no CRM — modelo (plano "Pedido de venda nascendo no CRM", 15/12/2026).
-- O pedido nasce quando a intenção vira reserva da peça (pré-pedido) e só vale quando está pago ou é VIP dentro do limite.
-- Três informações por pedido: status (pedido), situação de cada peça (item) e situação financeira.
-- A consolidação de frete e NF continua na Expedição (um envio = vários pedidos pagos da mesma cliente e endereço).
-- Compatível com o fluxo antigo: inserir um pedido com estado <> 'aberto' (testes 94/98) já nasce confirmado e pago.

-- 1. pedido -------------------------------------------------------------------------------------------------------
alter table venda.mov_pedido alter column cobranca_id drop not null;
alter table venda.mov_pedido drop constraint if exists mov_pedido_cobranca_id_key;   -- um pedido pode ter várias cobranças
alter table venda.mov_pedido drop constraint if exists mov_pedido_estado_check;
alter table venda.mov_pedido add constraint mov_pedido_estado_check check (estado = any (array[
  'aberto','pago','contato_ok','criado_no_bling','situacao_ok','nfe_gerada','nfe_enviada','nfe_autorizada',
  'expedido','entregue','cancelado','revisao_manual']));
alter table venda.mov_pedido alter column estado set default 'aberto';
alter table venda.mov_pedido alter column valor_itens set default 0;

alter table venda.mov_pedido
  add column if not exists parceiro_id uuid references crm.cad_parceiro(id),
  add column if not exists endereco_id uuid references crm.cad_parceiro_endereco(id),
  add column if not exists canal text,
  add column if not exists vendedor_id uuid,
  add column if not exists status text not null default 'pre_pedido',
  add column if not exists situacao_financeira text not null default 'sem_cobranca',
  add column if not exists status_em timestamptz not null default now(),
  add column if not exists fechado_em timestamptz,
  add column if not exists observacao text;

alter table venda.mov_pedido drop constraint if exists mov_pedido_status_check;
alter table venda.mov_pedido add constraint mov_pedido_status_check check (status = any (array[
  'pre_pedido','confirmado','em_separacao','enviado','entregue','nao_concluido','cancelado']));
alter table venda.mov_pedido drop constraint if exists mov_pedido_situacao_financeira_check;
alter table venda.mov_pedido add constraint mov_pedido_situacao_financeira_check check (situacao_financeira = any (array[
  'sem_cobranca','aguardando_pagamento','a_receber_vip','pago_parcial','pago','em_revisao','estornado']));

create index if not exists pedido_aberto_parceiro on venda.mov_pedido (empresa_id, parceiro_id)
  where status in ('pre_pedido','confirmado');
create index if not exists pedido_lista on venda.mov_pedido (empresa_id, criado_em desc);

-- 2. item do pedido = uma peça (unidade) reservada --------------------------------------------------------------
alter table venda.mov_pedido_item
  add column if not exists estado text not null default 'reservado',
  add column if not exists motivo_liberacao text,
  add column if not exists canal text,
  add column if not exists vendedor_id uuid,
  add column if not exists criado_em timestamptz not null default now(),
  add column if not exists atualizado_em timestamptz not null default now();
alter table venda.mov_pedido_item drop constraint if exists mov_pedido_item_estado_check;
alter table venda.mov_pedido_item add constraint mov_pedido_item_estado_check
  check (estado = any (array['reservado','reservado_vip','vendido','liberado']));
create index if not exists pedido_item_pedido on venda.mov_pedido_item (pedido_id);

-- 3. reserva: de onde veio e quem lançou ---------------------------------------------------------------------------
alter table live.mov_reserva
  add column if not exists canal text,
  add column if not exists vendedor_id uuid;

-- 4. histórico do pedido ---------------------------------------------------------------------------------------------
create table if not exists venda.mov_pedido_historico (
  id bigint generated always as identity primary key,
  empresa_id uuid not null references crm.cad_empresa(id),
  pedido_id uuid not null references venda.mov_pedido(id),
  campo text not null check (campo in ('status','situacao_financeira')),
  de text,
  para text not null,
  ator text,
  criado_em timestamptz not null default now()
);
create index if not exists pedido_historico_pedido on venda.mov_pedido_historico (pedido_id, criado_em);
alter table venda.mov_pedido_historico enable row level security;
revoke all on venda.mov_pedido_historico from anon, authenticated;

-- 5. preferência: status do CRM -> situação do Bling (configurável; validar nomes com a Ane antes da Fase 2) ------
create table if not exists venda.cfg_situacao_bling (
  empresa_id uuid not null references crm.cad_empresa(id),
  chave text not null check (chave in ('aguardando_frete','pronto_envio','enviado','entregue','cancelado')),
  situacao_bling_id bigint,
  rotulo text,
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid,
  primary key (empresa_id, chave)
);
alter table venda.cfg_situacao_bling enable row level security;
revoke all on venda.cfg_situacao_bling from anon, authenticated;
insert into venda.cfg_situacao_bling (empresa_id, chave, situacao_bling_id, rotulo)
select e.id, v.chave, v.sit, v.rot
  from crm.cad_empresa e
  cross join (values ('aguardando_frete', 79543::bigint, 'AGUARDANDO PGTO DE FRETE'),
                     ('pronto_envio', 79542::bigint, 'TRANSPORTADORA'),
                     ('enviado', null::bigint, null::text),
                     ('entregue', null::bigint, null::text),
                     ('cancelado', 12::bigint, 'Cancelado')) v(chave, sit, rot)
on conflict do nothing;

-- 6. "live" de vendas diretas: pedido manual e WhatsApp usam a mesma reserva, fila, VIP e cobrança da live ----------
alter table live.mov_live drop constraint if exists mov_live_tipo_check;
alter table live.mov_live add constraint mov_live_tipo_check check (tipo = any (array['live','vitrine','direta']));
alter table live.mov_live drop constraint if exists mov_live_prazo_pagamento_min_check;
alter table live.mov_live add constraint mov_live_prazo_pagamento_min_check check (prazo_pagamento_min between 1 and 10080);

create or replace function live._garantir_direta(p_empresa uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select id into v from live.mov_live where empresa_id = p_empresa and tipo = 'direta' order by criado_em limit 1;
  if v is not null then return v; end if;
  perform pg_advisory_xact_lock(hashtextextended('live_direta:' || p_empresa::text, 0));
  select id into v from live.mov_live where empresa_id = p_empresa and tipo = 'direta' order by criado_em limit 1;
  if v is null then
    insert into live.mov_live (empresa_id, titulo, tipo, estado, iniciada_em, prazo_pagamento_min)
    values (p_empresa, 'Vendas diretas (pedido manual e WhatsApp)', 'direta', 'no_ar', now(), 2880) returning id into v;
  end if;
  return v;
end $$;
revoke all on function live._garantir_direta(uuid) from public, anon, authenticated;

-- 7. pedidos que já existiam (nenhum em 15/12/2026): ficam confirmados e pagos -----------------------------------------
update venda.mov_pedido p set
  status = case p.estado when 'cancelado' then 'cancelado' when 'entregue' then 'entregue' when 'expedido' then 'enviado'
                         else 'confirmado' end,
  situacao_financeira = 'pago',
  parceiro_id = coalesce(p.parceiro_id, (select c.parceiro_id from crm.cad_cliente c where c.id = p.cliente_id))
 where p.estado <> 'aberto';
update venda.mov_pedido_item set estado = 'vendido' where estado = 'reservado'
   and pedido_id in (select id from venda.mov_pedido where estado <> 'aberto');
