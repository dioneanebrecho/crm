-- 0101a (Fase 2): um pedido no Bling por envio da Expedição, criado quando a conferência termina.
-- * Ao concluir a conferência, o envio entra na fila venda.mov_bling_envio como "aguardando aprovação", com a prévia
--   do pedido (contato, itens pelo SKU do Bling, frete, desconto, endereço da etiqueta) e os alertas.
-- * Nada vai ao Bling sem aprovação na tela (admin/gestor) e sem a chave venda.cfg_bling_pedido.ativo ligada.
-- * Depois de aprovado, a Edge Function bling-pedidos-worker faz o POST /pedidos/vendas e põe a situação do Bling
--   conforme a preferência venda.cfg_situacao_bling (aguardando_frete / pronto_envio / enviado / entregue).
-- * A situação acompanha o envio: frete pago -> pronto_envio; postado -> enviado; entregue -> entregue.
-- * Aplicada em produção como 0101a + 0101a_fix_alertas_array + 0101b_bling_envio_chave_situacao (este arquivo já traz as duas correções).
-- * O POST do Bling não lança estoque (visto na 0099h); o CRM é dono do saldo (decisão D1).

create table if not exists venda.cfg_bling_pedido (
  empresa_id uuid primary key references crm.cad_empresa(id),
  ativo boolean not null default false,
  loja_id bigint,
  vendedor_id bigint,
  frete_por_conta int not null default 0 check (frete_por_conta in (0, 1, 2, 3, 4, 9)),
  observacao text,
  atualizado_em timestamptz not null default now(),
  atualizado_por uuid
);
alter table venda.cfg_bling_pedido enable row level security;
revoke all on venda.cfg_bling_pedido from anon, authenticated;
insert into venda.cfg_bling_pedido (empresa_id) select id from crm.cad_empresa on conflict do nothing;

create table if not exists venda.mov_bling_envio (
  expedicao_id uuid primary key references venda.mov_expedicao(id),
  empresa_id uuid not null references crm.cad_empresa(id),
  estado text not null default 'aguardando_aprovacao'
    check (estado in ('aguardando_aprovacao','aprovado','enviando','criado','erro','cancelado')),
  corpo jsonb not null default '{}'::jsonb,
  alertas text[] not null default '{}',
  total numeric,
  situacao_desejada text check (situacao_desejada in ('aguardando_frete','pronto_envio','enviado','entregue','cancelado')),
  situacao_aplicada text,
  bling_pedido_id bigint,
  bling_numero bigint,
  erro text,
  tentativas int not null default 0,
  aprovado_por uuid, aprovado_em timestamptz,
  criado_em timestamptz not null default now(),
  enviado_em timestamptz,
  atualizado_em timestamptz not null default now()
);
create index if not exists bling_envio_fila on venda.mov_bling_envio (empresa_id, estado);
alter table venda.mov_bling_envio enable row level security;
revoke all on venda.mov_bling_envio from anon, authenticated;

-- situação do Bling que o envio pede agora
create or replace function venda._bling_situacao_do_envio(p_estado text) returns text
language sql immutable set search_path = '' as $$
  select case p_estado when 'conferida' then 'aguardando_frete' when 'frete_cobrado' then 'aguardando_frete'
                       when 'pronta' then 'pronto_envio' when 'enviada' then 'enviado' when 'entregue' then 'entregue'
                       when 'cancelada' then 'cancelado' end
$$;

-- prévia do pedido do Bling para um envio: corpo do POST e alertas
create or replace function venda.bling_pedido_corpo(p_expedicao uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_bling_pedido; v_contato bigint; v_itens jsonb; v_alertas text[] := '{}';
  v_desc numeric; v_frete numeric; v_total numeric; e crm.cad_parceiro_endereco; v_nome text; v_pedidos text; v_sem int;
begin
  select * into x from venda.mov_expedicao where id = p_expedicao;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  select * into c from venda.cfg_bling_pedido where empresa_id = x.empresa_id;
  select nome into v_nome from crm.cad_parceiro where id = x.parceiro_id;
  -- contato do Bling: vínculo confirmado do cadastro único; senão o do perfil de venda
  select r.bling_id into v_contato from bling.rel_contato_parceiro r
   where r.empresa_id = x.empresa_id and r.parceiro_id = x.parceiro_id and r.status = 'vinculado'
   order by r.principal desc nulls last, r.decidido_em desc nulls last, r.bling_id desc limit 1;
  if v_contato is null then
    select cl.bling_contato_id into v_contato from crm.cad_cliente cl
     where cl.parceiro_id = x.parceiro_id and cl.bling_contato_id is not null order by cl.criado_em limit 1;
  end if;
  if v_contato is null then v_alertas := array_append(v_alertas, 'cliente sem contato vinculado no Bling (vincule em Parceiros antes de aprovar)'::text); end if;

  select jsonb_agg(jsonb_build_object(
           'produto', case when va.bling_variacao_id is not null then jsonb_build_object('id', va.bling_variacao_id) end,
           'codigo', va.codigo, 'descricao', i.descricao, 'unidade', 'UN',
           'quantidade', i.quantidade, 'valor', i.valor_unitario, 'desconto', 0) order by i.criado_em),
         count(*) filter (where va.bling_variacao_id is null),
         sum(i.valor_unitario * i.quantidade)
    into v_itens, v_sem, v_total
    from venda.rel_expedicao_pedido rp join venda.mov_pedido_item i on i.pedido_id = rp.pedido_id and i.estado = 'vendido'
    join catalogo.cad_variacao va on va.id = i.variacao_id
   where rp.expedicao_id = x.id;
  if v_itens is null then v_alertas := array_append(v_alertas, 'envio sem peças vendidas'::text); end if;
  if v_sem > 0 then v_alertas := v_alertas || (v_sem || ' peça(s) sem produto do Bling (vão como item avulso, sem baixa no Bling)'); end if;
  select coalesce(sum(p.desconto), 0), string_agg(p.numero_loja, ', ' order by p.criado_em)
    into v_desc, v_pedidos from venda.rel_expedicao_pedido rp join venda.mov_pedido p on p.id = rp.pedido_id where rp.expedicao_id = x.id;
  v_frete := case when x.frete_gratis then 0 else coalesce(x.valor_frete, 0) end;
  if x.valor_frete is null and not x.frete_gratis then v_alertas := array_append(v_alertas, 'frete ainda não definido (vai 0; a situação fica "aguardando frete")'::text); end if;
  select * into e from crm.cad_parceiro_endereco where id = x.endereco_id;
  if e.id is null then v_alertas := array_append(v_alertas, 'envio sem endereço'::text); end if;

  return jsonb_build_object(
    'corpo', jsonb_strip_nulls(jsonb_build_object(
      'numeroLoja', 'CRM-' || coalesce(x.numero::text, left(x.id::text, 8)),
      'data', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
      'dataSaida', to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
      'contato', case when v_contato is not null then jsonb_build_object('id', v_contato) end,
      'loja', case when c.loja_id is not null then jsonb_build_object('id', c.loja_id) end,
      'vendedor', case when c.vendedor_id is not null then jsonb_build_object('id', c.vendedor_id) end,
      'itens', coalesce(v_itens, '[]'::jsonb),
      'desconto', case when v_desc > 0 then jsonb_build_object('valor', v_desc, 'unidade', 'REAL') end,
      'transporte', jsonb_strip_nulls(jsonb_build_object(
        'fretePorConta', coalesce(c.frete_por_conta, 0), 'frete', v_frete,
        'pesoBruto', case when x.peso_g is not null then round(x.peso_g / 1000.0, 3) end,
        'etiqueta', case when e.id is not null then jsonb_strip_nulls(jsonb_build_object(
          'nome', v_nome, 'endereco', e.logradouro, 'numero', e.numero, 'complemento', e.complemento,
          'municipio', e.municipio, 'uf', e.uf, 'cep', e.cep, 'bairro', e.bairro, 'nomePais', 'Brasil')) end)),
      'observacoes', concat_ws(E'\n', 'Envio ' || coalesce(x.numero::text, '') || ' do CRM. Pedidos: ' || coalesce(v_pedidos, '-'), nullif(c.observacao, '')),
      'observacoesInternas', 'Gerado pelo CRM Connect (envio ' || x.id || ')')),
    'alertas', to_jsonb(v_alertas),
    'total', coalesce(v_total, 0) - v_desc + v_frete);
end $$;

-- (re)monta a prévia de um envio que ainda não foi ao Bling
create or replace function venda._bling_envio_preparar(p_expedicao uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; v jsonb; b venda.mov_bling_envio;
begin
  select * into x from venda.mov_expedicao where id = p_expedicao;
  select * into b from venda.mov_bling_envio where expedicao_id = p_expedicao;
  if b.estado in ('enviando','criado') then
    update venda.mov_bling_envio set situacao_desejada = venda._bling_situacao_do_envio(x.estado), atualizado_em = now() where expedicao_id = p_expedicao;
    return;
  end if;
  v := venda.bling_pedido_corpo(p_expedicao);
  insert into venda.mov_bling_envio (expedicao_id, empresa_id, estado, corpo, alertas, total, situacao_desejada)
  values (x.id, x.empresa_id, 'aguardando_aprovacao', v -> 'corpo', array(select jsonb_array_elements_text(v -> 'alertas')), (v ->> 'total')::numeric,
          venda._bling_situacao_do_envio(x.estado))
  on conflict (expedicao_id) do update set corpo = excluded.corpo, alertas = excluded.alertas, total = excluded.total,
    situacao_desejada = excluded.situacao_desejada,
    -- mudou depois de aprovado (peça nova, frete): volta para aprovação
    estado = case when venda.mov_bling_envio.estado in ('aprovado','erro') and venda.mov_bling_envio.corpo is distinct from excluded.corpo
                  then 'aguardando_aprovacao' when venda.mov_bling_envio.estado = 'cancelado' then 'aguardando_aprovacao'
                  else venda.mov_bling_envio.estado end,
    atualizado_em = now();
end $$;

-- gatilho: conferência concluída cria/atualiza a prévia; demais mudanças atualizam a situação desejada
create or replace function venda.tg_expedicao_bling() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.estado is not distinct from old.estado and new.valor_frete is not distinct from old.valor_frete
     and new.frete_gratis is not distinct from old.frete_gratis then return null; end if;
  if new.estado = 'aguardando_conferencia' then
    -- conferência reaberta: a prévia que não foi ao Bling deixa de valer até conferir de novo
    update venda.mov_bling_envio set estado = 'cancelado', erro = 'conferência reaberta', atualizado_em = now()
     where expedicao_id = new.id and estado in ('aguardando_aprovacao','aprovado','erro');
    return null;
  end if;
  if new.estado = 'cancelada' then
    update venda.mov_bling_envio set estado = case when estado in ('enviando','criado') then estado else 'cancelado' end,
           situacao_desejada = 'cancelado', atualizado_em = now() where expedicao_id = new.id;
    return null;
  end if;
  if new.estado in ('conferida','frete_cobrado','pronta','enviada','entregue') then
    perform venda._bling_envio_preparar(new.id);
  end if;
  return null;
end $$;
drop trigger if exists expedicao_bling on venda.mov_expedicao;
create trigger expedicao_bling after update of estado, valor_frete, frete_gratis on venda.mov_expedicao
  for each row execute function venda.tg_expedicao_bling();

-- painel
create or replace function api.bling_envios(p_empresa uuid, p_estado text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','financeiro','leitura']);
  return coalesce((select jsonb_agg(jsonb_build_object(
      'expedicao_id', b.expedicao_id, 'envio', x.numero, 'envio_estado', x.estado, 'cliente', pa.nome,
      'estado', b.estado, 'total', b.total, 'alertas', to_jsonb(b.alertas), 'corpo', b.corpo,
      'situacao_desejada', b.situacao_desejada, 'situacao_aplicada', b.situacao_aplicada,
      'bling_pedido_id', b.bling_pedido_id, 'bling_numero', b.bling_numero, 'erro', b.erro,
      'aprovado_em', b.aprovado_em, 'enviado_em', b.enviado_em, 'criado_em', b.criado_em) order by b.criado_em desc)
    from venda.mov_bling_envio b join venda.mov_expedicao x on x.id = b.expedicao_id
    left join crm.cad_parceiro pa on pa.id = x.parceiro_id
   where b.empresa_id = p_empresa and (p_estado is null or b.estado = p_estado)), '[]'::jsonb);
end $$;

create or replace function api.bling_envio_atualizar_previa(p_empresa uuid, p_expedicao uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao']);
  if not exists (select 1 from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa
                  and estado in ('conferida','frete_cobrado','pronta','enviada','entregue')) then
    raise exception 'o envio precisa estar com a conferência concluída' using errcode = '22023';
  end if;
  perform venda._bling_envio_preparar(p_expedicao);
end $$;

create or replace function api.bling_envio_aprovar(p_empresa uuid, p_expedicao uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b venda.mov_bling_envio;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if not coalesce((select ativo from venda.cfg_bling_pedido where empresa_id = p_empresa), false) then
    raise exception 'envio de pedidos ao Bling está desligado (Preferências do pedido no Bling)' using errcode = '22023';
  end if;
  perform venda._bling_envio_preparar(p_expedicao); -- aprova sempre a prévia atual
  select * into b from venda.mov_bling_envio where expedicao_id = p_expedicao and empresa_id = p_empresa for update;
  if b.expedicao_id is null then raise exception 'envio sem prévia do Bling' using errcode = 'P0002'; end if;
  if b.estado not in ('aguardando_aprovacao','erro') then raise exception 'este envio não está aguardando aprovação (situação: %)', b.estado using errcode = '22023'; end if;
  if b.corpo -> 'contato' is null then raise exception 'cliente sem contato no Bling: vincule em Parceiros antes' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(b.corpo -> 'itens', '[]'::jsonb)) = 0 then raise exception 'envio sem peças' using errcode = '22023'; end if;
  update venda.mov_bling_envio set estado = 'aprovado', erro = null, aprovado_por = (select auth.uid()), aprovado_em = now(), atualizado_em = now()
   where expedicao_id = p_expedicao;
end $$;

create or replace function api.bling_envio_descartar(p_empresa uuid, p_expedicao uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  update venda.mov_bling_envio set estado = 'cancelado', erro = 'descartado na tela', atualizado_em = now()
   where expedicao_id = p_expedicao and empresa_id = p_empresa and estado in ('aguardando_aprovacao','aprovado','erro');
  if not found then raise exception 'nada a descartar (já foi ao Bling ou não existe)' using errcode = '22023'; end if;
end $$;

create or replace function api.cfg_bling_pedido_obter(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','leitura']);
  return (select jsonb_build_object('ativo', ativo, 'loja_id', loja_id, 'vendedor_id', vendedor_id, 'frete_por_conta', frete_por_conta,
            'observacao', observacao, 'situacoes', api.cfg_situacao_bling_obter(p_empresa))
            from venda.cfg_bling_pedido where empresa_id = p_empresa);
end $$;

create or replace function api.cfg_bling_pedido_salvar(p_empresa uuid, p_dados jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  insert into venda.cfg_bling_pedido (empresa_id) values (p_empresa) on conflict do nothing;
  update venda.cfg_bling_pedido set
    ativo = coalesce((p_dados ->> 'ativo')::boolean, ativo),
    loja_id = case when p_dados ? 'loja_id' then nullif(p_dados ->> 'loja_id', '')::bigint else loja_id end,
    vendedor_id = case when p_dados ? 'vendedor_id' then nullif(p_dados ->> 'vendedor_id', '')::bigint else vendedor_id end,
    frete_por_conta = coalesce((p_dados ->> 'frete_por_conta')::int, frete_por_conta),
    observacao = case when p_dados ? 'observacao' then nullif(btrim(p_dados ->> 'observacao'), '') else observacao end,
    atualizado_em = now(), atualizado_por = (select auth.uid())
  where empresa_id = p_empresa;
end $$;

-- worker (service_role)
create or replace function api.svc_bling_envios_trabalho(p_empresa uuid, p_limite int default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if not coalesce((select ativo from venda.cfg_bling_pedido where empresa_id = p_empresa), false) then
    return jsonb_build_object('ativo', false, 'criar', '[]'::jsonb, 'situacao', '[]'::jsonb);
  end if;
  -- tentativa interrompida (função caiu no meio): vira erro; o worker confere pelo numeroLoja antes de criar de novo
  update venda.mov_bling_envio set estado = 'erro', erro = 'tentativa interrompida: o worker confere no Bling pelo numeroLoja antes de criar de novo',
         atualizado_em = now()
   where empresa_id = p_empresa and estado = 'enviando' and atualizado_em < now() - interval '10 minutes';
  with alvo as (
    select b.expedicao_id from venda.mov_bling_envio b
     where b.empresa_id = p_empresa and b.estado = 'aprovado' order by b.aprovado_em limit least(greatest(coalesce(p_limite, 5), 1), 20)
     for update skip locked),
  marcado as (
    update venda.mov_bling_envio b set estado = 'enviando', tentativas = tentativas + 1, atualizado_em = now()
      from alvo where b.expedicao_id = alvo.expedicao_id returning b.*)
  select jsonb_build_object('ativo', true,
    'criar', coalesce((select jsonb_agg(jsonb_build_object('expedicao_id', m.expedicao_id, 'corpo', m.corpo, 'chave', m.situacao_desejada,
              'situacao_id', (select situacao_bling_id from venda.cfg_situacao_bling s where s.empresa_id = p_empresa and s.chave = m.situacao_desejada))) from marcado m), '[]'::jsonb),
    'situacao', coalesce((select jsonb_agg(jsonb_build_object('expedicao_id', b.expedicao_id, 'bling_pedido_id', b.bling_pedido_id,
              'chave', b.situacao_desejada, 'situacao_id', s.situacao_bling_id))
              from venda.mov_bling_envio b join venda.cfg_situacao_bling s on s.empresa_id = b.empresa_id and s.chave = b.situacao_desejada
             where b.empresa_id = p_empresa and b.estado = 'criado' and b.bling_pedido_id is not null
               and s.situacao_bling_id is not null and b.situacao_desejada is distinct from b.situacao_aplicada), '[]'::jsonb))
  into v;
  return v;
end $$;

create or replace function api.svc_bling_envio_registrar(p_expedicao uuid, p_resultado jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_ped bigint := nullif(p_resultado ->> 'bling_pedido_id', '')::bigint;
begin
  update venda.mov_bling_envio set
    estado = case when p_resultado ->> 'acao' = 'situacao' then estado
                  when v_ped is not null then 'criado' else 'erro' end,
    bling_pedido_id = coalesce(v_ped, bling_pedido_id),
    bling_numero = coalesce(nullif(p_resultado ->> 'bling_numero', '')::bigint, bling_numero),
    situacao_aplicada = coalesce(nullif(p_resultado ->> 'situacao_aplicada', ''), situacao_aplicada),
    erro = nullif(p_resultado ->> 'erro', ''),
    enviado_em = case when v_ped is not null and enviado_em is null then now() else enviado_em end,
    atualizado_em = now()
  where expedicao_id = p_expedicao;
  -- o número do pedido do Bling fica também nos pedidos do CRM do envio
  if v_ped is not null then
    update venda.mov_pedido set bling_pedido_id = v_ped, atualizado_em = now()
     where id in (select pedido_id from venda.rel_expedicao_pedido where expedicao_id = p_expedicao) and bling_pedido_id is distinct from v_ped;
  end if;
end $$;

-- envios já conferidos antes desta migration entram na fila de aprovação
select venda._bling_envio_preparar(x.id) from venda.mov_expedicao x
 where x.estado in ('conferida','frete_cobrado','pronta') and not exists (select 1 from venda.mov_bling_envio b where b.expedicao_id = x.id);

revoke all on function venda._bling_situacao_do_envio(text), venda.bling_pedido_corpo(uuid), venda._bling_envio_preparar(uuid)
  from public, anon, authenticated;
revoke all on function api.svc_bling_envios_trabalho(uuid, int), api.svc_bling_envio_registrar(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.svc_bling_envios_trabalho(uuid, int), api.svc_bling_envio_registrar(uuid, jsonb) to service_role;
revoke all on function api.bling_envios(uuid, text), api.bling_envio_atualizar_previa(uuid, uuid), api.bling_envio_aprovar(uuid, uuid),
  api.bling_envio_descartar(uuid, uuid), api.cfg_bling_pedido_obter(uuid), api.cfg_bling_pedido_salvar(uuid, jsonb) from public, anon;
grant execute on function api.bling_envios(uuid, text), api.bling_envio_atualizar_previa(uuid, uuid), api.bling_envio_aprovar(uuid, uuid),
  api.bling_envio_descartar(uuid, uuid), api.cfg_bling_pedido_obter(uuid), api.cfg_bling_pedido_salvar(uuid, jsonb) to authenticated;
