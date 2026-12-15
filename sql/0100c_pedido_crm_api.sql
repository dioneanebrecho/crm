-- 0100c: funções das telas Pedidos e Novo pedido (schema api) + histórico completo de status.

-- histórico: dispara em todo update (o status também muda por gatilho BEFORE, fora do SET)
drop trigger if exists pedido_historico on venda.mov_pedido;
create trigger pedido_historico after insert or update on venda.mov_pedido
  for each row execute function venda.tg_pedido_historico();

-- lista de pedidos
create or replace function api.pedidos(p_empresa uuid, p_status text default null, p_financeiro text default null,
  p_busca text default null, p_de date default null, p_ate date default null, p_limite int default 200)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_busca text := nullif(btrim(coalesce(p_busca, '')), '');
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','financeiro','expedicao','apresentadora','leitura']);
  return coalesce((select jsonb_agg(x order by x ->> 'criado_em' desc) from (
    select jsonb_build_object(
      'id', p.id, 'numero', p.numero_loja, 'criado_em', p.criado_em, 'status', p.status, 'status_em', p.status_em,
      'situacao_financeira', p.situacao_financeira, 'canal', p.canal, 'vendedor_id', p.vendedor_id,
      'parceiro_id', p.parceiro_id, 'cliente', pa.nome,
      'valor_itens', p.valor_itens, 'frete', p.frete, 'desconto', p.desconto,
      'pecas', (select count(*) from venda.mov_pedido_item i where i.pedido_id = p.id and i.estado <> 'liberado'),
      'liberadas', (select count(*) from venda.mov_pedido_item i where i.pedido_id = p.id and i.estado = 'liberado'),
      'vence_em', (select min(r.expira_em) from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id
                    where i.pedido_id = p.id and r.estado = 'ativa'),
      'envio', (select jsonb_build_object('id', e.id, 'numero', e.numero, 'estado', e.estado, 'rastreio', e.codigo_rastreio)
                  from venda.rel_expedicao_pedido x join venda.mov_expedicao e on e.id = x.expedicao_id
                 where x.pedido_id = p.id order by e.criado_em desc limit 1),
      'bling_pedido_id', p.bling_pedido_id) x
      from venda.mov_pedido p left join crm.cad_parceiro pa on pa.id = p.parceiro_id
     where p.empresa_id = p_empresa
       and (p_status is null or p.status = p_status)
       and (p_financeiro is null or p.situacao_financeira = p_financeiro)
       and (p_de is null or p.criado_em >= (p_de::timestamp at time zone 'America/Sao_Paulo'))
       and (p_ate is null or p.criado_em < ((p_ate + 1)::timestamp at time zone 'America/Sao_Paulo'))
       and (v_busca is null or pa.nome ilike '%' || v_busca || '%' or p.numero_loja ilike '%' || v_busca || '%'
            or exists (select 1 from venda.mov_pedido_item i join catalogo.cad_unidade u on u.id = i.unidade_id
                         join catalogo.cad_variacao va on va.id = i.variacao_id
                        where i.pedido_id = p.id and (upper(u.codigo) = upper(v_busca) or upper(va.codigo) = upper(v_busca))))
     order by p.criado_em desc
     limit least(greatest(coalesce(p_limite, 200), 1), 1000)) s), '[]'::jsonb);
end $$;

-- resumo por status para os cartões da tela
create or replace function api.pedidos_resumo(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','financeiro','expedicao','apresentadora','leitura']);
  return jsonb_build_object(
    'status', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from venda.mov_pedido
                         where empresa_id = p_empresa and status not in ('entregue','cancelado','nao_concluido') group by status) s), '{}'::jsonb),
    'financeiro', coalesce((select jsonb_object_agg(situacao_financeira, n) from (select situacao_financeira, count(*) n from venda.mov_pedido
                         where empresa_id = p_empresa and status in ('pre_pedido','confirmado') group by situacao_financeira) s), '{}'::jsonb),
    'vencendo_1h', (select count(distinct i.pedido_id) from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id
                     where i.empresa_id = p_empresa and r.estado = 'ativa' and r.expira_em < now() + interval '1 hour'));
end $$;

-- detalhe do pedido
create or replace function api.pedido_obter(p_empresa uuid, p_pedido uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p venda.mov_pedido;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','financeiro','expedicao','apresentadora','leitura']);
  select * into p from venda.mov_pedido where id = p_pedido and empresa_id = p_empresa;
  if p.id is null then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'id', p.id, 'numero', p.numero_loja, 'criado_em', p.criado_em, 'status', p.status, 'status_em', p.status_em, 'fechado_em', p.fechado_em,
    'situacao_financeira', p.situacao_financeira, 'estado', p.estado, 'canal', p.canal, 'vendedor_id', p.vendedor_id,
    'observacao', p.observacao, 'valor_itens', p.valor_itens, 'frete', p.frete, 'desconto', p.desconto,
    'bling_pedido_id', p.bling_pedido_id, 'nfe_numero', p.nfe_numero,
    'cliente', (select jsonb_build_object('parceiro_id', pa.id, 'nome', pa.nome,
                  'vip', coalesce(rg.vip, false), 'bloqueado', coalesce(rg.bloqueado, false))
                  from crm.cad_parceiro pa left join crm.cfg_parceiro_regra rg on rg.parceiro_id = pa.id where pa.id = p.parceiro_id),
    'endereco', (select jsonb_build_object('id', e.id, 'cep', e.cep, 'logradouro', e.logradouro, 'numero', e.numero, 'complemento', e.complemento,
                  'bairro', e.bairro, 'municipio', e.municipio, 'uf', e.uf)
                  from crm.cad_parceiro_endereco e where e.id = p.endereco_id),
    'itens', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', i.id, 'reserva_id', i.reserva_id, 'descricao', i.descricao, 'valor', i.valor_unitario * i.quantidade,
                  'estado', i.estado, 'motivo_liberacao', i.motivo_liberacao, 'canal', i.canal, 'criado_em', i.criado_em,
                  'unidade', u.codigo, 'sku', va.codigo, 'tamanho', va.tamanho, 'peca_codigo', pc.codigo,
                  'foto', pc.fotos -> 0, 'expira_em', case when r.estado = 'ativa' then r.expira_em end,
                  'vip', coalesce(r.pagamento_acumulado, false), 'oferta', l.titulo, 'oferta_tipo', l.tipo,
                  'cobranca_aberta', exists (select 1 from venda.rel_cobranca_reserva cr join venda.mov_cobranca c on c.id = cr.cobranca_id
                                              where cr.reserva_id = r.id and c.estado = 'aberta'))
                  order by i.criado_em)
                from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id
                join live.mov_item it on it.id = r.item_id join live.mov_live l on l.id = it.live_id
                join catalogo.cad_unidade u on u.id = i.unidade_id join catalogo.cad_variacao va on va.id = i.variacao_id
                join catalogo.cad_peca pc on pc.id = va.peca_id
               where i.pedido_id = p.id), '[]'::jsonb),
    'cobrancas', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'tipo', c.tipo, 'estado', c.estado, 'valor_total', c.valor_total,
                  'frete', c.frete, 'desconto', c.desconto, 'link_url', c.link_url, 'expira_em', c.expira_em, 'criada_em', c.criada_em)
                  order by c.criada_em)
                from venda.mov_cobranca c where c.id in (select cr.cobranca_id from venda.mov_pedido_item i
                  join venda.rel_cobranca_reserva cr on cr.reserva_id = i.reserva_id where i.pedido_id = p.id)), '[]'::jsonb),
    'envio', (select jsonb_build_object('id', e.id, 'numero', e.numero, 'estado', e.estado, 'rastreio', e.codigo_rastreio,
                'transportadora', e.transportadora, 'enviada_em', e.enviada_em, 'entregue_em', e.entregue_em)
                from venda.rel_expedicao_pedido x join venda.mov_expedicao e on e.id = x.expedicao_id
               where x.pedido_id = p.id order by e.criado_em desc limit 1),
    'historico', coalesce((select jsonb_agg(jsonb_build_object('campo', h.campo, 'de', h.de, 'para', h.para, 'ator', h.ator, 'em', h.criado_em)
                  order by h.id) from venda.mov_pedido_historico h where h.pedido_id = p.id), '[]'::jsonb));
end $$;

-- busca de peça para o pedido manual: código da unidade, código curto, SKU do Bling (variação) ou código da peça
create or replace function api.pedido_buscar_pecas(p_empresa uuid, p_busca text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v text := upper(btrim(coalesce(p_busca, ''))); v_un uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora']);
  if length(v) < 2 then return '[]'::jsonb; end if;
  v_un := venda._unidade_do_codigo(p_empresa, v);
  return coalesce((select jsonb_agg(x order by x ->> 'peca', x ->> 'tamanho') from (
    select jsonb_build_object('variacao_id', va.id, 'sku', va.codigo, 'tamanho', va.tamanho, 'peca', pc.nome, 'peca_codigo', pc.codigo,
             'foto', pc.fotos -> 0, 'preco', coalesce(va.preco_tabela, pc.preco_tabela),
             'disponiveis', (select count(*) from catalogo.cad_unidade u join catalogo.cad_local lc on lc.id = u.local_id and lc.vendavel
                              where u.variacao_id = va.id and u.estado = 'disponivel'),
             'unidade_id', coalesce(
                (select u.id from catalogo.cad_unidade u where u.id = v_un and u.variacao_id = va.id and u.estado = 'disponivel'),
                (select u.id from catalogo.cad_unidade u join catalogo.cad_local lc on lc.id = u.local_id and lc.vendavel
                  where u.variacao_id = va.id and u.estado = 'disponivel' order by u.codigo limit 1)),
             'unidade', coalesce((select u.codigo from catalogo.cad_unidade u where u.id = v_un and u.variacao_id = va.id),
                (select u.codigo from catalogo.cad_unidade u join catalogo.cad_local lc on lc.id = u.local_id and lc.vendavel
                  where u.variacao_id = va.id and u.estado = 'disponivel' order by u.codigo limit 1))) x
      from catalogo.cad_variacao va join catalogo.cad_peca pc on pc.id = va.peca_id
     where va.empresa_id = p_empresa
       and (va.id = (select variacao_id from catalogo.cad_unidade where id = v_un)
            or upper(va.codigo) = v or upper(pc.codigo) = v
            or (length(v) >= 3 and (upper(va.codigo) like v || '%' or upper(pc.codigo) like v || '%' or pc.nome ilike '%' || v || '%')))
     limit 30) s), '[]'::jsonb);
end $$;

-- adiciona uma peça ao pedido da cliente: reserva a unidade e o pedido aberto recebe o item (ou nasce um pré-pedido)
create or replace function api.pedido_adicionar(p_empresa uuid, p_parceiro uuid, p_codigo text default null, p_canal text default 'manual',
  p_unidade uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_cli uuid; v_un uuid := p_unidade; v_res uuid; v_ped uuid; v_canal text := lower(coalesce(nullif(btrim(p_canal), ''), 'manual'));
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora']);
  if v_canal not in ('manual','whatsapp','instagram','loja','telefone','outro') then raise exception 'canal inválido' using errcode = '22023'; end if;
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

-- tira uma peça do pedido: a reserva é cancelada e a peça volta (ou vai para a próxima da fila)
create or replace function api.pedido_remover_item(p_empresa uuid, p_item uuid, p_motivo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i venda.mov_pedido_item; v_prox uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora']);
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'informe o motivo' using errcode = '22023'; end if;
  select * into i from venda.mov_pedido_item where id = p_item and empresa_id = p_empresa;
  if i.id is null then raise exception 'item não encontrado' using errcode = 'P0002'; end if;
  if i.estado not in ('reservado','reservado_vip') then raise exception 'só peça reservada pode sair do pedido (situação: %)', i.estado using errcode = '22023'; end if;
  perform set_config('ane.ator', coalesce((select auth.uid())::text, 'painel'), true);
  v_prox := live.encerrar_reserva(i.reserva_id, 'cancelada', 'removida do pedido: ' || btrim(p_motivo));
  return jsonb_build_object('resultado', 'ok', 'passou_para_fila', v_prox is not null);
end $$;

-- cobrança das peças reservadas do pedido (frete e desconto opcionais)
create or replace function api.pedido_cobrar(p_empresa uuid, p_pedido uuid, p_frete numeric default 0, p_desconto numeric default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_cob uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','financeiro','apresentadora']);
  v_cob := venda.criar_cobranca_pedido(p_empresa, p_pedido, p_frete, p_desconto);
  return (select jsonb_build_object('cobranca_id', c.id, 'valor_total', c.valor_total, 'expira_em', c.expira_em) from venda.mov_cobranca c where c.id = v_cob);
end $$;

-- pagamento conferido no painel: paga as cobranças abertas do pedido e cria uma para o que faltar
create or replace function api.pedido_marcar_pago(p_empresa uuid, p_pedido uuid, p_metodo text, p_motivo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p venda.mov_pedido; c record; v_cob uuid; v_res text; v_total numeric := 0; v_out text[] := '{}';
  v_ator text := 'painel:' || coalesce((select auth.uid())::text, '?') || ': ' || btrim(coalesce(p_motivo, ''));
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','financeiro']);
  if p_metodo not in ('pix','cartao','manual','outro') then raise exception 'forma de pagamento inválida' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'informe como o pagamento foi conferido' using errcode = '22023'; end if;
  select * into p from venda.mov_pedido where id = p_pedido and empresa_id = p_empresa;
  if p.id is null then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
  if p.status not in ('pre_pedido','confirmado') then raise exception 'pedido % não aceita pagamento (status: %)', p.numero_loja, p.status using errcode = '22023'; end if;
  for c in select distinct mc.id, mc.valor_total from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id and r.estado = 'ativa'
             join venda.rel_cobranca_reserva cr on cr.reserva_id = r.id join venda.mov_cobranca mc on mc.id = cr.cobranca_id and mc.estado = 'aberta'
            where i.pedido_id = p.id loop
    v_res := venda.registrar_pagamento(c.id, 'manual', 'manual:' || gen_random_uuid(), p_metodo, c.valor_total, null, v_ator);
    v_total := v_total + c.valor_total; v_out := v_out || v_res;
  end loop;
  if exists (select 1 from venda.mov_pedido_item i join live.mov_reserva r on r.id = i.reserva_id and r.estado = 'ativa' where i.pedido_id = p.id) then
    v_cob := venda.criar_cobranca_pedido(p_empresa, p.id, 0, 0);
    v_res := venda.registrar_pagamento(v_cob, 'manual', 'manual:' || gen_random_uuid(), p_metodo, (select valor_total from venda.mov_cobranca where id = v_cob), null, v_ator);
    v_total := v_total + (select valor_total from venda.mov_cobranca where id = v_cob); v_out := v_out || v_res;
  end if;
  if cardinality(v_out) = 0 then raise exception 'não há peças reservadas para pagar neste pedido' using errcode = '22023'; end if;
  return jsonb_build_object('resultado', case when 'revisao_manual' = any(v_out) then 'revisao_manual'
                                              when 'ok_com_pendencias' = any(v_out) then 'ok_com_pendencias' else 'ok' end,
    'valor', v_total, 'status', (select status from venda.mov_pedido where id = p.id),
    'situacao_financeira', (select situacao_financeira from venda.mov_pedido where id = p.id));
end $$;

-- endereço de entrega do pedido (cadastro da cliente)
create or replace function api.pedido_definir_endereco(p_empresa uuid, p_pedido uuid, p_endereco uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p venda.mov_pedido;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora','expedicao']);
  select * into p from venda.mov_pedido where id = p_pedido and empresa_id = p_empresa for update;
  if p.id is null then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
  if p.status not in ('pre_pedido','confirmado') then raise exception 'o endereço só muda antes da separação' using errcode = '22023'; end if;
  if not exists (select 1 from crm.cad_parceiro_endereco e where e.id = p_endereco and e.parceiro_id = p.parceiro_id and e.ativo) then
    raise exception 'endereço não pertence à cliente' using errcode = '22023';
  end if;
  update venda.mov_pedido set endereco_id = p_endereco, atualizado_em = now() where id = p.id;
end $$;

create or replace function api.pedido_observacao_salvar(p_empresa uuid, p_pedido uuid, p_observacao text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora']);
  update venda.mov_pedido set observacao = nullif(btrim(coalesce(p_observacao, '')), ''), atualizado_em = now()
   where id = p_pedido and empresa_id = p_empresa;
  if not found then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
end $$;

-- cancela o pedido: só sem peça paga. As reservas são canceladas e as peças voltam (ou vão para a fila)
create or replace function api.pedido_cancelar(p_empresa uuid, p_pedido uuid, p_motivo text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p venda.mov_pedido; r record; n int := 0;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte']);
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'informe o motivo' using errcode = '22023'; end if;
  select * into p from venda.mov_pedido where id = p_pedido and empresa_id = p_empresa;
  if p.id is null then raise exception 'pedido não encontrado' using errcode = 'P0002'; end if;
  if p.status not in ('pre_pedido','confirmado','nao_concluido') then raise exception 'pedido % não pode ser cancelado (status: %)', p.numero_loja, p.status using errcode = '22023'; end if;
  if exists (select 1 from venda.mov_pedido_item where pedido_id = p.id and estado = 'vendido') then
    raise exception 'o pedido tem peça paga: estorne o pagamento antes de cancelar' using errcode = '22023';
  end if;
  perform set_config('ane.ator', coalesce((select auth.uid())::text, 'painel'), true);
  for r in select i.reserva_id from venda.mov_pedido_item i where i.pedido_id = p.id and i.estado in ('reservado','reservado_vip') loop
    perform live.encerrar_reserva(r.reserva_id, 'cancelada', 'pedido cancelado: ' || btrim(p_motivo)); n := n + 1;
  end loop;
  update venda.mov_pedido set estado = 'cancelado', status = 'cancelado',
         observacao = concat_ws(E'\n', observacao, 'Cancelado: ' || btrim(p_motivo)), atualizado_em = now()
   where id = p.id;
  return jsonb_build_object('resultado', 'ok', 'pecas_liberadas', n);
end $$;

-- preferência: status do pedido -> situação do Bling
create or replace function api.cfg_situacao_bling_obter(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','leitura']);
  return coalesce((select jsonb_agg(jsonb_build_object('chave', chave, 'situacao_bling_id', situacao_bling_id, 'rotulo', rotulo) order by chave)
                     from venda.cfg_situacao_bling where empresa_id = p_empresa), '[]'::jsonb);
end $$;

create or replace function api.cfg_situacao_bling_salvar(p_empresa uuid, p_chave text, p_situacao_bling_id bigint, p_rotulo text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if p_chave not in ('aguardando_frete','pronto_envio','enviado','entregue','cancelado') then raise exception 'chave inválida' using errcode = '22023'; end if;
  insert into venda.cfg_situacao_bling (empresa_id, chave, situacao_bling_id, rotulo)
  values (p_empresa, p_chave, p_situacao_bling_id, nullif(btrim(coalesce(p_rotulo, '')), ''))
  on conflict (empresa_id, chave) do update set situacao_bling_id = excluded.situacao_bling_id, rotulo = excluded.rotulo;
end $$;

revoke all on function api.pedidos(uuid, text, text, text, date, date, int), api.pedidos_resumo(uuid), api.pedido_obter(uuid, uuid),
  api.pedido_buscar_pecas(uuid, text), api.pedido_adicionar(uuid, uuid, text, text, uuid), api.pedido_remover_item(uuid, uuid, text),
  api.pedido_cobrar(uuid, uuid, numeric, numeric), api.pedido_marcar_pago(uuid, uuid, text, text),
  api.pedido_definir_endereco(uuid, uuid, uuid), api.pedido_observacao_salvar(uuid, uuid, text), api.pedido_cancelar(uuid, uuid, text),
  api.cfg_situacao_bling_obter(uuid), api.cfg_situacao_bling_salvar(uuid, text, bigint, text) from public, anon;
grant execute on function api.pedidos(uuid, text, text, text, date, date, int), api.pedidos_resumo(uuid), api.pedido_obter(uuid, uuid),
  api.pedido_buscar_pecas(uuid, text), api.pedido_adicionar(uuid, uuid, text, text, uuid), api.pedido_remover_item(uuid, uuid, text),
  api.pedido_cobrar(uuid, uuid, numeric, numeric), api.pedido_marcar_pago(uuid, uuid, text, text),
  api.pedido_definir_endereco(uuid, uuid, uuid), api.pedido_observacao_salvar(uuid, uuid, text), api.pedido_cancelar(uuid, uuid, text),
  api.cfg_situacao_bling_obter(uuid), api.cfg_situacao_bling_salvar(uuid, text, bigint, text) to authenticated;
