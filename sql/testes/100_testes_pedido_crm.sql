-- Testes da 0100a-f: pedido nasce na reserva (pedido manual, WhatsApp, loja), peça rastreada, cobrança, pagamento,
-- cancelamento e não concluído. O fluxo VIP + Getnet + Expedição com o pedido único está no 92 (atualizado na 0100b).
-- Precisa de peças do piloto com unidade disponível: 4043131-P (fora da vitrine), 1083336-G-001 (na vitrine), 000001-3-001.
-- Tudo dentro de um DO que termina em exceção: o banco desfaz o que o teste criou. Esperado: "TESTES_OK (rollback forçado)".
do $t$
declare
  v_emp uuid := (select empresa_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_adm uuid := (select usuario_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_cli uuid; v_par uuid; v_cli2 uuid; v_par2 uuid; r jsonb; v_ped uuid; v_ped2 uuid; v_it uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  insert into crm.cad_cliente (empresa_id, nome, telefone) values (v_emp, 'Maria Manual Teste', '+5534991110100') returning id, parceiro_id into v_cli, v_par;
  insert into crm.cad_cliente (empresa_id, nome, telefone) values (v_emp, 'Joana Fila Teste', '+5534991110101') returning id, parceiro_id into v_cli2, v_par2;
  r := api.pedido_buscar_pecas(v_emp, '4043131-P');
  assert jsonb_array_length(r) = 1 and (r -> 0 ->> 'disponiveis')::int = 1, 'busca SKU: ' || r::text;
  -- pedido manual pelo SKU: peça fora da vitrine vai para a oferta de vendas diretas
  r := api.pedido_adicionar(v_emp, v_par, '4043131-P', 'whatsapp');
  v_ped := (r ->> 'pedido_id')::uuid;
  assert v_ped is not null, 'pedido criado: ' || r::text;
  assert (select status = 'pre_pedido' and situacao_financeira = 'sem_cobranca' and canal = 'whatsapp' and vendedor_id = v_adm from venda.mov_pedido where id = v_ped), 'pré-pedido';
  assert (select tipo from live.mov_live l join live.mov_item i on i.live_id = l.id join live.mov_reserva rv on rv.item_id = i.id where rv.id = (r ->> 'reserva_id')::uuid) = 'direta', 'oferta direta';
  assert (select estado from catalogo.cad_unidade where codigo = '4043131-P-001') = 'reservada', 'unidade reservada';
  assert (select i.texto like 'Pedido manual%' from live.mov_interesse i join live.mov_reserva rv on rv.interesse_id = i.id where rv.id = (r ->> 'reserva_id')::uuid), 'intenção registrada';
  -- segunda peça (publicada na vitrine) pelo código da unidade: mesmo pedido, mesma fila da vitrine
  r := api.pedido_adicionar(v_emp, v_par, '1083336-G-001', 'manual');
  assert (r ->> 'pedido_id')::uuid = v_ped, 'mesmo pedido';
  assert (select tipo from live.mov_live l join live.mov_item i on i.live_id = l.id join live.mov_reserva rv on rv.item_id = i.id where rv.id = (r ->> 'reserva_id')::uuid) = 'vitrine', 'oferta da vitrine';
  begin perform api.pedido_adicionar(v_emp, v_par2, '1083336-G-001', 'manual'); assert false, 'reservou peça já reservada';
  exception when sqlstate '22023' then null; end;
  assert (select valor_itens from venda.mov_pedido where id = v_ped) = 179.90 + 249.90, 'valor';
  -- tira a 2ª peça: liberada com motivo, volta para a venda
  select id into v_it from venda.mov_pedido_item where reserva_id = (r ->> 'reserva_id')::uuid;
  r := api.pedido_remover_item(v_emp, v_it, 'cliente desistiu');
  assert (select estado from venda.mov_pedido_item where id = v_it) = 'liberado', 'item liberado';
  assert (select estado from catalogo.cad_unidade where codigo = '1083336-G-001') = 'disponivel', 'peça voltou';
  assert (select valor_itens from venda.mov_pedido where id = v_ped) = 179.90, 'valor sem a removida';
  -- cobra com frete e paga
  r := api.pedido_cobrar(v_emp, v_ped, 20, 0);
  assert (r ->> 'valor_total')::numeric = 199.90, 'cobrança: ' || r::text;
  assert (select situacao_financeira from venda.mov_pedido where id = v_ped) = 'aguardando_pagamento', 'aguardando';
  r := api.pedido_marcar_pago(v_emp, v_ped, 'pix', 'Pix conferido no banco');
  assert r ->> 'resultado' = 'ok' and r ->> 'status' = 'confirmado' and r ->> 'situacao_financeira' = 'pago', 'pago: ' || r::text;
  assert (select frete from venda.mov_pedido where id = v_ped) = 20, 'frete no pedido';
  assert (select estado from catalogo.cad_unidade where codigo = '4043131-P-001') = 'vendida', 'vendida';
  assert exists (select 1 from venda.vw_pedido_destino where pedido_id = v_ped), 'pronto para a Expedição';
  -- compra nova depois de pago: pedido novo
  r := api.pedido_adicionar(v_emp, v_par, '000001-3-001', 'loja');
  v_ped2 := (r ->> 'pedido_id')::uuid;
  assert v_ped2 <> v_ped, 'pedido pago não recebe peça nova';
  begin perform api.pedido_cancelar(v_emp, v_ped, 'teste'); assert false, 'cancelou pedido pago';
  exception when sqlstate '22023' then null; end;
  r := api.pedido_cancelar(v_emp, v_ped2, 'cliente desistiu');
  assert (select status = 'cancelado' and estado = 'cancelado' from venda.mov_pedido where id = v_ped2), 'cancelado';
  assert (select estado from catalogo.cad_unidade where codigo = '000001-3-001') = 'disponivel', 'peça do cancelado voltou';
  -- reserva vence sem pagamento: pedido não concluído
  r := api.pedido_adicionar(v_emp, v_par2, '000001-3-001', 'whatsapp');
  perform live.encerrar_reserva((r ->> 'reserva_id')::uuid, 'expirada', 'prazo');
  assert (select status from venda.mov_pedido where id = (r ->> 'pedido_id')::uuid) = 'nao_concluido', 'não concluído';
  -- telas e histórico
  assert jsonb_array_length(api.pedidos(v_emp, null, null, 'Maria Manual')) = 2, 'lista';
  r := api.pedido_obter(v_emp, v_ped);
  assert jsonb_array_length(r -> 'itens') = 2 and jsonb_array_length(r -> 'cobrancas') = 1, 'detalhe';
  assert jsonb_array_length(r -> 'historico') = 5, 'histórico: ' || (r -> 'historico')::text;
  perform api.pedidos_resumo(v_emp);
  -- permissões
  assert not has_function_privilege('anon', 'api.pedido_adicionar(uuid,uuid,text,text,uuid)', 'execute'), 'anon no pedido';
  assert not has_function_privilege('authenticated', 'venda.reservar_unidade(uuid,uuid,uuid,text,uuid)', 'execute'), 'reserva exposta';
  assert not has_function_privilege('authenticated', 'api.svc_bling_saldos_registrar(uuid,jsonb)', 'execute'), 'svc de saldo exposto';
  raise exception 'TESTES_OK (rollback forçado)';
end $t$;
