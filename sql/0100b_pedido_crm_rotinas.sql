-- 0100b: pedido de venda nascendo no CRM — rotinas.
-- * Toda reserva ATIVA nova (live, link, vitrine, pedido manual, WhatsApp) entra no pedido aberto da cliente
--   (cadastro único: crm.cad_parceiro). Sem pedido aberto, nasce um pré-pedido.
-- * A situação da peça, o status do pedido e a situação financeira são recalculados sozinhos a cada mudança
--   da reserva ou da cobrança. Pagamento não cria mais pedido: ele confirma o que já existe.
-- * A Expedição continua juntando os pedidos pagos da mesma cliente e endereço (vw_pedido_destino).
-- * Reservas inseridas já pagas (carga antiga e testes 94/98) não criam pedido sozinhas: quem insere o item decide.

-- situação da peça a partir da reserva
create or replace function venda._estado_item(p_estado text, p_acumulado boolean) returns text
language sql immutable set search_path = '' as $$
  select case p_estado when 'ativa' then case when coalesce(p_acumulado, false) then 'reservado_vip' else 'reservado' end
                       when 'paga' then 'vendido' else 'liberado' end
$$;

-- recalcula status, situação financeira, valor e cobrança do pedido
create or replace function venda._pedido_recalcular(p_pedido uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p venda.mov_pedido; n_res int; n_vip int; n_vend int; n_lib int; v_aberta boolean; v_rev boolean;
  v_status text; v_fin text; v_valor numeric; v_cob uuid; v_frete numeric; v_desc numeric; v_pagador uuid;
begin
  select * into p from venda.mov_pedido where id = p_pedido for update;
  if not found then return; end if;
  select count(*) filter (where r.estado = 'ativa' and not coalesce(r.pagamento_acumulado, false)),
         count(*) filter (where r.estado = 'ativa' and coalesce(r.pagamento_acumulado, false)),
         count(*) filter (where r.estado = 'paga'),
         count(*) filter (where r.estado in ('expirada','cancelada'))
    into n_res, n_vip, n_vend, n_lib
    from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id where i.pedido_id = p.id;
  select coalesce(sum(i.valor_unitario * i.quantidade) filter (where i.estado <> 'liberado'), 0)
    into v_valor from venda.mov_pedido_item i where i.pedido_id = p.id;
  select exists (select 1 from venda.mov_pedido_item i
                   join live.mov_reserva r on r.id = i.reserva_id and r.estado = 'ativa'
                   join venda.rel_cobranca_reserva cr on cr.reserva_id = i.reserva_id
                   join venda.mov_cobranca c on c.id = cr.cobranca_id and c.estado = 'aberta'
                  where i.pedido_id = p.id) into v_aberta;
  select exists (select 1 from venda.mov_pedido_item i
                   join venda.rel_cobranca_reserva cr on cr.reserva_id = i.reserva_id
                   join venda.mov_pagamento g on g.cobranca_id = cr.cobranca_id and g.estado = 'pendente'
                  where i.pedido_id = p.id) into v_rev;
  select c.id, c.parceiro_pagador_id into v_cob, v_pagador
    from venda.mov_pedido_item i join venda.rel_cobranca_reserva cr on cr.reserva_id = i.reserva_id
    join venda.mov_cobranca c on c.id = cr.cobranca_id
   where i.pedido_id = p.id order by (c.estado = 'paga') desc, c.criada_em desc limit 1;
  select sum(c.frete), sum(c.desconto) into v_frete, v_desc
    from venda.mov_cobranca c
   where c.estado = 'paga' and c.tipo = 'pecas'
     and c.id in (select cr.cobranca_id from venda.mov_pedido_item i join venda.rel_cobranca_reserva cr on cr.reserva_id = i.reserva_id
                   where i.pedido_id = p.id);

  v_fin := case
    when p.situacao_financeira = 'estornado' then 'estornado'
    when v_rev then 'em_revisao'
    when n_vend > 0 and n_res + n_vip = 0 then 'pago'
    when n_vend > 0 then 'pago_parcial'
    when n_vip > 0 and n_res = 0 then 'a_receber_vip'
    when v_aberta then 'aguardando_pagamento'
    else 'sem_cobranca' end;

  v_status := p.status;
  if p.status in ('pre_pedido','confirmado','nao_concluido') and n_vend + n_res + n_vip + n_lib > 0 then
    v_status := case
      when n_vend + n_res + n_vip = 0 then 'nao_concluido'   -- todas as peças liberadas sem pagamento
      when n_res = 0 then 'confirmado'                         -- tudo pago ou VIP dentro do limite
      else 'pre_pedido' end;
  end if;

  update venda.mov_pedido set
    status = v_status,
    situacao_financeira = v_fin,
    valor_itens = v_valor,
    cobranca_id = coalesce(v_cob, cobranca_id),
    parceiro_pagador_id = coalesce(v_pagador, parceiro_pagador_id),
    frete = coalesce(v_frete, frete),
    desconto = coalesce(v_desc, desconto),
    estado = case when estado = 'aberto' and v_status in ('confirmado','em_separacao','enviado','entregue') and v_fin = 'pago' then 'pago'
                  when estado = 'pago' and v_fin <> 'pago' and v_status in ('pre_pedido','confirmado') then 'aberto'
                  else estado end,
    atualizado_em = now()
  where id = p.id;
end $$;

-- coloca a reserva no pedido aberto da cliente (ou cria um pré-pedido)
create or replace function venda._pedido_anexar(p_reserva uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r live.mov_reserva; it live.mov_item; v_tipo text; v_parc uuid; v_ped uuid; v_desc text; v_canal text;
begin
  select * into r from live.mov_reserva where id = p_reserva;
  if not found then return null; end if;
  select pedido_id into v_ped from venda.mov_pedido_item where reserva_id = r.id;
  if v_ped is not null then return v_ped; end if;
  select * into it from live.mov_item where id = r.item_id;
  select tipo into v_tipo from live.mov_live where id = it.live_id;
  select parceiro_id into v_parc from crm.cad_cliente where id = r.cliente_id;
  v_canal := coalesce(r.canal, (select canal from live.mov_interesse where id = r.interesse_id),
                      case v_tipo when 'live' then 'live' when 'vitrine' then 'link' else 'outro' end);
  perform pg_advisory_xact_lock(hashtextextended('pedido_aberto:' || coalesce(v_parc, r.cliente_id)::text, 0));
  select p.id into v_ped from venda.mov_pedido p
   where p.empresa_id = r.empresa_id and p.parceiro_id = v_parc
     and p.status in ('pre_pedido','confirmado') and p.situacao_financeira not in ('pago','estornado','em_revisao')
     and not exists (select 1 from venda.rel_expedicao_pedido x where x.pedido_id = p.id)
   order by p.criado_em desc limit 1;
  if v_ped is null then
    insert into venda.mov_pedido (empresa_id, cliente_id, parceiro_id, live_id, canal, vendedor_id, endereco_id,
                                  estado, status, situacao_financeira, valor_itens)
    values (r.empresa_id, r.cliente_id, v_parc, it.live_id, v_canal, r.vendedor_id, r.endereco_entrega_id,
            'aberto', 'pre_pedido', 'sem_cobranca', 0)
    returning id into v_ped;
  end if;
  select pc.nome || ' ' || va.tamanho into v_desc
    from catalogo.cad_variacao va join catalogo.cad_peca pc on pc.id = va.peca_id where va.id = it.variacao_id;
  insert into venda.mov_pedido_item (empresa_id, pedido_id, reserva_id, unidade_id, variacao_id, descricao, valor_unitario,
                                     link_venda_id, canal, vendedor_id)
  values (r.empresa_id, v_ped, r.id, r.unidade_id, it.variacao_id, coalesce(v_desc, 'Peça'), it.preco,
          (select link_id from live.mov_interesse where id = r.interesse_id), v_canal, r.vendedor_id)
  on conflict (reserva_id) do nothing;
  return v_ped;
end $$;

-- item do pedido: a situação vem sempre da reserva; depois recalcula o pedido
create or replace function venda.tg_pedido_item_estado() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r live.mov_reserva;
begin
  if tg_op = 'INSERT' then
    select * into r from live.mov_reserva where id = new.reserva_id;
    if found then
      new.estado := venda._estado_item(r.estado, r.pagamento_acumulado);
      new.motivo_liberacao := case when new.estado = 'liberado' then coalesce(r.motivo_encerramento, r.estado) end;
      new.canal := coalesce(new.canal, r.canal);
    end if;
    return new;
  end if;
  return new;
end $$;
drop trigger if exists pedido_item_estado on venda.mov_pedido_item;
create trigger pedido_item_estado before insert on venda.mov_pedido_item
  for each row execute function venda.tg_pedido_item_estado();

create or replace function venda.tg_pedido_item_recalcular() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform venda._pedido_recalcular(coalesce(new.pedido_id, old.pedido_id));
  return null;
end $$;
drop trigger if exists pedido_item_recalcular on venda.mov_pedido_item;
create trigger pedido_item_recalcular after insert or delete on venda.mov_pedido_item
  for each row execute function venda.tg_pedido_item_recalcular();

-- reserva: nova ativa entra no pedido; mudança de situação, VIP ou endereço atualiza o item e o pedido
create or replace function live.tg_reserva_pedido() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_ped uuid;
begin
  if tg_op = 'INSERT' then
    if new.estado = 'ativa' then perform venda._pedido_anexar(new.id); end if;
    return null;
  end if;
  select pedido_id into v_ped from venda.mov_pedido_item where reserva_id = new.id;
  if v_ped is null then return null; end if;
  update venda.mov_pedido_item set
    estado = venda._estado_item(new.estado, new.pagamento_acumulado),
    motivo_liberacao = case when new.estado in ('expirada','cancelada') then coalesce(new.motivo_encerramento, new.estado) end,
    atualizado_em = now()
   where reserva_id = new.id;
  if new.endereco_entrega_id is not null then
    update venda.mov_pedido set endereco_id = new.endereco_entrega_id where id = v_ped and endereco_id is distinct from new.endereco_entrega_id
       and status in ('pre_pedido','confirmado');
  end if;
  perform venda._pedido_recalcular(v_ped);
  return null;
end $$;
drop trigger if exists reserva_pedido on live.mov_reserva;
create trigger reserva_pedido after insert or update of estado, pagamento_acumulado, endereco_entrega_id on live.mov_reserva
  for each row execute function live.tg_reserva_pedido();

-- cobrança aberta, paga, expirada ou cancelada muda a situação financeira
create or replace function venda._recalcular_pedidos_da_cobranca(p_cobranca uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  for v in select distinct i.pedido_id from venda.rel_cobranca_reserva cr join venda.mov_pedido_item i on i.reserva_id = cr.reserva_id
            where cr.cobranca_id = p_cobranca loop
    perform venda._pedido_recalcular(v);
  end loop;
end $$;
create or replace function venda.tg_cobranca_pedido() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform venda._recalcular_pedidos_da_cobranca(new.id);
  return null;
end $$;
create or replace function venda.tg_cobranca_reserva_pedido() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform venda._recalcular_pedidos_da_cobranca(new.cobranca_id);
  return null;
end $$;
drop trigger if exists cobranca_pedido on venda.mov_cobranca;
create trigger cobranca_pedido after update of estado on venda.mov_cobranca
  for each row when (old.estado is distinct from new.estado) execute function venda.tg_cobranca_pedido();
drop trigger if exists cobranca_reserva_pedido on venda.rel_cobranca_reserva;
create trigger cobranca_reserva_pedido after insert on venda.rel_cobranca_reserva
  for each row execute function venda.tg_cobranca_reserva_pedido();

-- pedido: compatibilidade com o estado técnico, datas do status
create or replace function venda.tg_pedido_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- inserção no formato antigo (já pago): nasce confirmado e pago
    if new.estado <> 'aberto' and new.status = 'pre_pedido' then
      new.status := case new.estado when 'cancelado' then 'cancelado' when 'entregue' then 'entregue' when 'expedido' then 'enviado' else 'confirmado' end;
      new.situacao_financeira := 'pago';
    end if;
    new.parceiro_id := coalesce(new.parceiro_id, (select parceiro_id from crm.cad_cliente where id = new.cliente_id));
    new.status_em := now();
    if new.status <> 'pre_pedido' then new.fechado_em := now(); end if;
    return new;
  end if;
  if new.estado is distinct from old.estado then
    if new.estado = 'expedido' and new.status in ('confirmado','em_separacao') then new.status := 'enviado'; end if;
    if new.estado = 'entregue' then new.status := 'entregue'; end if;
    if new.estado = 'cancelado' then new.status := 'cancelado'; end if;
  end if;
  if new.status is distinct from old.status then
    new.status_em := now();
    if old.status = 'pre_pedido' and new.fechado_em is null then new.fechado_em := now(); end if;
  end if;
  return new;
end $$;
drop trigger if exists pedido_status on venda.mov_pedido;
create trigger pedido_status before insert or update on venda.mov_pedido
  for each row execute function venda.tg_pedido_status();

create or replace function venda.tg_pedido_historico() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_ator text := coalesce((select auth.uid())::text, nullif(current_setting('ane.ator', true), ''), 'sistema');
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into venda.mov_pedido_historico (empresa_id, pedido_id, campo, de, para, ator)
    values (new.empresa_id, new.id, 'status', case when tg_op = 'UPDATE' then old.status end, new.status, v_ator);
  end if;
  if tg_op = 'INSERT' or new.situacao_financeira is distinct from old.situacao_financeira then
    insert into venda.mov_pedido_historico (empresa_id, pedido_id, campo, de, para, ator)
    values (new.empresa_id, new.id, 'situacao_financeira', case when tg_op = 'UPDATE' then old.situacao_financeira end, new.situacao_financeira, v_ator);
  end if;
  return null;
end $$;
drop trigger if exists pedido_historico on venda.mov_pedido;
create trigger pedido_historico after insert or update of status, situacao_financeira on venda.mov_pedido
  for each row execute function venda.tg_pedido_historico();

-- Expedição: entrar num envio = em separação; desfazer o envio = volta a confirmado
create or replace function venda.tg_expedicao_pedido_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    update venda.mov_pedido set status = 'em_separacao' where id = new.pedido_id and status = 'confirmado';
    return null;
  end if;
  update venda.mov_pedido set status = 'confirmado' where id = old.pedido_id and status = 'em_separacao';
  return null;
end $$;
drop trigger if exists expedicao_pedido_status on venda.rel_expedicao_pedido;
create trigger expedicao_pedido_status after insert or delete on venda.rel_expedicao_pedido
  for each row execute function venda.tg_expedicao_pedido_status();

-- destino do pedido para a Expedição: cliente e endereço do próprio pedido; só pedidos pagos
create or replace view venda.vw_pedido_destino as
 select p.id as pedido_id, p.empresa_id, p.estado, p.criado_em, p.valor_itens, p.parceiro_pagador_id,
        coalesce(p.parceiro_id, c.parceiro_id) as destinatario_id,
        coalesce(p.endereco_id,
          (select r.endereco_entrega_id from venda.mov_pedido_item pi join live.mov_reserva r on r.id = pi.reserva_id
            where pi.pedido_id = p.id and r.endereco_entrega_id is not null
            order by r.pagador_definido_em desc nulls last limit 1)) as endereco_id,
        (select count(*) from venda.mov_pedido_item pi where pi.pedido_id = p.id and pi.estado <> 'liberado') as itens
   from venda.mov_pedido p join crm.cad_cliente c on c.id = p.cliente_id
  where p.situacao_financeira = 'pago' and p.status in ('confirmado','em_separacao','enviado','entregue');

-- pagamento: confirma as reservas; o pedido já existe (nasceu na reserva) e se atualiza pelos gatilhos.
-- A ida ao Bling deixa de ser por pedido: será pelo envio consolidado da Expedição (Fase 2).
create or replace function venda.registrar_pagamento(p_cobranca uuid, p_gateway text, p_id_externo text, p_metodo text, p_valor numeric,
  p_evento bigint default null, p_confirmado_por text default 'gateway') returns text
language plpgsql security definer set search_path = '' as $function$
declare v_cob venda.mov_cobranca; v_pag uuid; r record; v_res live.mov_reserva;
  v_pagas uuid[] := '{}'; v_perdidas int := 0; v_ped uuid;
begin
  -- ORDEM DE TRAVAS (igual à de encerrar_reserva e decidir_item): ITEM primeiro, em ordem de id; depois cobrança e reservas.
  perform 1 from live.mov_item
   where id in (select rv.item_id from venda.rel_cobranca_reserva cr join live.mov_reserva rv on rv.id = cr.reserva_id
                 where cr.cobranca_id = p_cobranca)
   order by id for update;
  select * into v_cob from venda.mov_cobranca where id = p_cobranca for update;
  if not found then raise exception 'cobrança % inexistente', p_cobranca; end if;
  insert into venda.mov_pagamento (empresa_id, cobranca_id, gateway, id_externo, metodo, valor, estado, confirmado_em, evento_id, confirmado_por)
  values (v_cob.empresa_id, p_cobranca, p_gateway, p_id_externo, p_metodo, p_valor, 'confirmado', now(), p_evento, p_confirmado_por)
  on conflict (gateway, id_externo) do nothing returning id into v_pag;
  if v_pag is null then return 'duplicado'; end if;
  if p_valor <> v_cob.valor_total then
    update venda.mov_pagamento set estado='pendente' where id=v_pag;
    perform engine.abrir_revisao(v_cob.empresa_id, 'pagamento_valor_divergente', 'cobranca', p_cobranca::text,
      'valor pago difere do cobrado', 'alta', jsonb_build_object('pago', p_valor, 'cobrado', v_cob.valor_total));
    for v_ped in select distinct i.pedido_id from venda.rel_cobranca_reserva cr join venda.mov_pedido_item i on i.reserva_id = cr.reserva_id
                  where cr.cobranca_id = p_cobranca loop
      perform venda._pedido_recalcular(v_ped);
    end loop;
    return 'revisao_manual';
  end if;
  for r in select cr.reserva_id, rv.item_id from venda.rel_cobranca_reserva cr
             join live.mov_reserva rv on rv.id = cr.reserva_id where cr.cobranca_id = p_cobranca order by rv.item_id loop
    perform 1 from live.mov_item where id = r.item_id for update;
    select * into v_res from live.mov_reserva where id = r.reserva_id for update;
    if v_res.estado = 'ativa' then
      update live.mov_reserva set estado='paga' where id=v_res.id;
      update catalogo.cad_unidade set estado='vendida', atualizado_em=now() where id=v_res.unidade_id;
      v_pagas := v_pagas || v_res.id;
    elsif v_res.estado = 'expirada'
          and exists (select 1 from catalogo.cad_unidade u where u.id=v_res.unidade_id and u.estado='disponivel')
          and not exists (select 1 from live.mov_reserva x where x.unidade_id=v_res.unidade_id and x.estado in ('ativa','paga')) then
      begin
        update live.mov_reserva set estado='paga', encerrada_em=null, motivo_encerramento='paga_apos_prazo_sem_concorrente' where id=v_res.id;
        update catalogo.cad_unidade set estado='vendida', atualizado_em=now() where id=v_res.unidade_id;
        v_pagas := v_pagas || v_res.id;
      exception when unique_violation then
        v_perdidas := v_perdidas + 1;
        perform engine.abrir_revisao(v_cob.empresa_id, 'pagamento_sobre_reserva_perdida', 'reserva', v_res.id::text,
          'pagamento recebido depois de a reserva ser perdida', 'critica', jsonb_build_object('cobranca', p_cobranca));
      end;
    else
      v_perdidas := v_perdidas + 1;
      perform engine.abrir_revisao(v_cob.empresa_id, 'pagamento_sobre_reserva_perdida', 'reserva', v_res.id::text,
        'pagamento recebido depois de a reserva ser perdida', 'critica',
        jsonb_build_object('cobranca', p_cobranca, 'estado_reserva', v_res.estado));
    end if;
  end loop;
  update venda.mov_cobranca set estado='paga' where id=p_cobranca;
  -- reserva paga que ainda não estava em pedido (carga antiga): entra agora
  for r in select x from unnest(v_pagas) x where not exists (select 1 from venda.mov_pedido_item i where i.reserva_id = x) loop
    perform venda._pedido_anexar(r.x);
  end loop;
  return case when v_perdidas > 0 then 'ok_com_pendencias' else 'ok' end;
end $function$;

-- cliente (perfil de venda) do cadastro único: reaproveita o perfil mais antigo ou cria um
create or replace function venda._cliente_do_parceiro(p_empresa uuid, p_parceiro uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid; p crm.cad_parceiro;
begin
  select id into v from crm.cad_cliente where empresa_id = p_empresa and parceiro_id = p_parceiro and anonimizado_em is null
   order by criado_em limit 1;
  if v is not null then return v; end if;
  select * into p from crm.cad_parceiro where id = p_parceiro and empresa_id = p_empresa;
  if p.id is null then raise exception 'cliente não encontrada' using errcode = 'P0002'; end if;
  insert into crm.cad_cliente (empresa_id, parceiro_id, nome) values (p_empresa, p_parceiro, p.nome) returning id into v;
  return v;
end $$;

-- reserva uma unidade escolhida (pedido manual, WhatsApp, loja). Usa a oferta da vitrine se a peça estiver
-- publicada (uma fila só); senão, a oferta da "live" de vendas diretas. Prazo, VIP, fila e cobrança seguem a live.
create or replace function venda.reservar_unidade(p_empresa uuid, p_cliente uuid, p_unidade uuid, p_canal text, p_vendedor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare u catalogo.cad_unidade; v_vend boolean; v_live uuid; v_item uuid; v_res uuid; v_preco numeric; v_cod text; va catalogo.cad_variacao; pc catalogo.cad_peca;
begin
  select * into u from catalogo.cad_unidade where id = p_unidade and empresa_id = p_empresa;
  if u.id is null then raise exception 'peça não encontrada no estoque' using errcode = 'P0002'; end if;
  select * into va from catalogo.cad_variacao where id = u.variacao_id;
  select * into pc from catalogo.cad_peca where id = va.peca_id;
  -- oferta: vitrine aberta da variação, senão a de vendas diretas
  select i.id into v_item from live.mov_item i join live.mov_live l on l.id = i.live_id
   where l.empresa_id = p_empresa and l.tipo = 'vitrine' and i.variacao_id = u.variacao_id and i.estado = 'aberto' limit 1;
  if v_item is null then
    v_live := live._garantir_direta(p_empresa);
    select id into v_item from live.mov_item where live_id = v_live and variacao_id = u.variacao_id;
    v_preco := coalesce(va.preco_tabela, pc.preco_tabela);
    if v_preco is null or v_preco <= 0 then raise exception 'a peça % está sem preço: defina o preço antes de vender', u.codigo using errcode = '22023'; end if;
    if v_item is null then
      v_cod := coalesce(nullif(va.codigo, ''), coalesce(pc.codigo, left(pc.id::text, 6)) || '-' || va.tamanho);
      insert into live.mov_item (empresa_id, live_id, variacao_id, codigo_live, preco) values (p_empresa, v_live, u.variacao_id, v_cod, v_preco)
      returning id into v_item;
    else
      update live.mov_item set estado = 'aberto', preco = v_preco where id = v_item;
    end if;
  end if;
  -- trava na mesma ordem do pagamento e da expiração: item, depois unidade
  perform 1 from live.mov_item where id = v_item for update;
  select * into u from catalogo.cad_unidade where id = p_unidade for update;
  select l.vendavel into v_vend from catalogo.cad_local l where l.id = u.local_id;
  if u.estado <> 'disponivel' then raise exception 'a peça % não está disponível (situação: %)', u.codigo, u.estado using errcode = '22023'; end if;
  if not coalesce(v_vend, false) then raise exception 'a peça % está num local que não vende', u.codigo using errcode = '22023'; end if;
  if exists (select 1 from live.mov_reserva where item_id = v_item and cliente_id = p_cliente and estado in ('ativa','paga')) then
    raise exception 'essa cliente já tem esta peça (mesmo tamanho) reservada ou comprada' using errcode = '23505';
  end if;
  update catalogo.cad_unidade set estado = 'reservada', atualizado_em = now() where id = u.id;
  insert into live.mov_reserva (empresa_id, item_id, cliente_id, unidade_id, estado, expira_em, promovida_da_fila, canal, vendedor_id)
  values (p_empresa, v_item, p_cliente, u.id, 'ativa', live._expira_em((select live_id from live.mov_item where id = v_item)), false,
          coalesce(nullif(btrim(p_canal), ''), 'outro'), p_vendedor)
  returning id into v_res;
  return v_res;
end $$;

-- cobrança das peças ainda reservadas do pedido (pode juntar ofertas de lives diferentes)
create or replace function venda.criar_cobranca_pedido(p_empresa uuid, p_pedido uuid, p_frete numeric, p_desconto numeric) returns uuid
language plpgsql security definer set search_path = '' as $$
declare p venda.mov_pedido; v_res uuid[]; v_itens numeric; v_expira timestamptz; v_lives int; v_live uuid; v_id uuid;
begin
  select * into p from venda.mov_pedido where id = p_pedido and empresa_id = p_empresa for update;
  if p.id is null then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
  select array_agg(r.id order by r.id), sum(it.preco), min(r.expira_em), count(distinct it.live_id), min(it.live_id::text)::uuid
    into v_res, v_itens, v_expira, v_lives, v_live
    from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id join live.mov_item it on it.id = r.item_id
   where i.pedido_id = p.id and r.estado = 'ativa'
     and not exists (select 1 from venda.rel_cobranca_reserva cr join venda.mov_cobranca c on c.id = cr.cobranca_id
                      where cr.reserva_id = r.id and c.estado = 'aberta');
  if v_res is null then raise exception 'não há peças reservadas sem cobrança neste pedido' using errcode = '22023'; end if;
  if coalesce(p_frete, 0) < 0 or coalesce(p_desconto, 0) < 0 then raise exception 'frete ou desconto inválido' using errcode = '22023'; end if;
  if coalesce(p_desconto, 0) > v_itens then raise exception 'desconto maior que o valor das peças' using errcode = '22023'; end if;
  insert into venda.mov_cobranca (empresa_id, cliente_id, live_id, valor_itens, frete, desconto, expira_em)
  values (p_empresa, p.cliente_id, case when v_lives = 1 then v_live end, v_itens, coalesce(p_frete, 0), coalesce(p_desconto, 0), v_expira)
  returning id into v_id;
  insert into venda.rel_cobranca_reserva (cobranca_id, reserva_id) select v_id, unnest(v_res);
  return v_id;
end $$;

revoke all on function venda._estado_item(text, boolean), venda._pedido_recalcular(uuid), venda._pedido_anexar(uuid), venda._recalcular_pedidos_da_cobranca(uuid),
  venda._cliente_do_parceiro(uuid, uuid), venda.reservar_unidade(uuid, uuid, uuid, text, uuid),
  venda.criar_cobranca_pedido(uuid, uuid, numeric, numeric) from public, anon, authenticated;

-- carga: reservas ativas que já existiam entram em pedido
select venda._pedido_anexar(r.id) from live.mov_reserva r
 where r.estado = 'ativa' and not exists (select 1 from venda.mov_pedido_item i where i.reserva_id = r.id);
