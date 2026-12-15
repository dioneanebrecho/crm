-- 0100d: venda manual registra evento e intenção (mov_reserva.interesse_id é obrigatório) e canal "Pedido manual".
insert into venda.cad_canal (codigo, rotulo, integracao_aviso, ordem) values ('manual', 'Pedido manual', null, 75) on conflict (codigo) do nothing;

create or replace function venda.reservar_unidade(p_empresa uuid, p_cliente uuid, p_unidade uuid, p_canal text, p_vendedor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_ev bigint; v_int bigint; v_codl text; u catalogo.cad_unidade; v_vend boolean; v_live uuid; v_item uuid; v_res uuid; v_preco numeric; v_cod text; va catalogo.cad_variacao; pc catalogo.cad_peca;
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
  -- rastreabilidade: a venda manual também deixa evento e intenção registrados (como a live e o link)
  select live_id, codigo_live into v_live, v_codl from live.mov_item where id = v_item;
  insert into engine.log_evento_bruto (empresa_id, fonte, id_externo, tipo, payload, assinatura_valida, processado_em, resultado)
  values (p_empresa, 'manual', 'pedido:' || gen_random_uuid(), 'pedido_manual',
          jsonb_build_object('canal', p_canal, 'unidade', u.codigo, 'vendedor', p_vendedor), true, now(), 'reserva_manual')
  returning id into v_ev;
  insert into live.mov_interesse (empresa_id, live_id, item_id, cliente_id, evento_id, comentario_id_externo, texto, codigo_extraido,
                                  comentado_em, recebido_em, estado, canal, private_reply_estado)
  values (p_empresa, v_live, v_item, p_cliente, v_ev, 'pedido:' || v_ev, 'Pedido manual (' || coalesce(p_canal, 'outro') || ')', v_codl,
          now(), now(), 'reservado', case when p_canal in (select codigo from venda.cad_canal) then p_canal else 'outro' end, 'indisponivel')
  returning id into v_int;
  update catalogo.cad_unidade set estado = 'reservada', atualizado_em = now() where id = u.id;
  insert into live.mov_reserva (empresa_id, item_id, cliente_id, unidade_id, interesse_id, estado, expira_em, promovida_da_fila, canal, vendedor_id)
  values (p_empresa, v_item, p_cliente, u.id, v_int, 'ativa', live._expira_em(v_live), false,
          coalesce(nullif(btrim(p_canal), ''), 'outro'), p_vendedor)
  returning id into v_res;
  return v_res;
end $$;

revoke all on function venda.reservar_unidade(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;


-- canal do pedido manual: os do cadastro de canais (manual, whatsapp, loja, ig_*, link, outro)
create or replace function api.pedido_adicionar(p_empresa uuid, p_parceiro uuid, p_codigo text default null, p_canal text default 'manual',
  p_unidade uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_cli uuid; v_un uuid := p_unidade; v_res uuid; v_ped uuid; v_canal text := lower(coalesce(nullif(btrim(p_canal), ''), 'manual'));
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora']);
  if not exists (select 1 from venda.cad_canal where codigo = v_canal) then raise exception 'canal inválido' using errcode = '22023'; end if;
  if exists (select 1 from crm.cfg_parceiro_regra where parceiro_id = p_parceiro and bloqueado) then
    raise exception 'cliente na lista de bloqueio' using errcode = '22023';
  end if;
  if v_un is null then
    v_un := venda._unidade_do_codigo(p_empresa, p_codigo);
    if v_un is null or (select estado from catalogo.cad_unidade where id = v_un) <> 'disponivel' then
      -- SKU do Bling: primeira unidade disponível da variação
      v_un := coalesce((select u.id from catalogo.cad_variacao va join catalogo.cad_unidade u on u.variacao_id = va.id and u.estado = 'disponivel'
                          join catalogo.cad_local lc on lc.id = u.local_id and lc.vendavel
                         where va.empresa_id = p_empresa and upper(va.codigo) = upper(btrim(coalesce(p_codigo, '')))
                         order by u.codigo limit 1), v_un);
    end if;
  end if;
  if v_un is null then raise exception 'peça % não encontrada no estoque do CRM', coalesce(p_codigo, '') using errcode = 'P0002'; end if;
  v_cli := venda._cliente_do_parceiro(p_empresa, p_parceiro);
  v_res := venda.reservar_unidade(p_empresa, v_cli, v_un, v_canal, (select auth.uid()));
  select pedido_id into v_ped from venda.mov_pedido_item where reserva_id = v_res;
  return jsonb_build_object('pedido_id', v_ped, 'reserva_id', v_res,
    'expira_em', (select expira_em from live.mov_reserva where id = v_res),
    'vip', (select pagamento_acumulado from live.mov_reserva where id = v_res));
end $$;

