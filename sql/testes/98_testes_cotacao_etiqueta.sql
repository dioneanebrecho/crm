-- Testes das 0098a/0098b/0098c (pedido 049, fase 4): cotação de frete, escolha da cotação ao cobrar,
-- margem, trava do CPF e do remetente, payload do carrinho e retorno da etiqueta virando contas a pagar.
-- Roda sem a conta do Melhor Envio: a integração fica desligada e o teste cobre justamente esse caminho.
-- Tudo dentro de um DO que termina em exceção. Esperado: "TESTES_OK (rollback forçado)".
do $t$
declare
  v_emp uuid := (select empresa_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_adm uuid := (select usuario_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_var uuid; v_loc uuid; v_live uuid; v_ev bigint; v_cli uuid; v_par uuid; v_end uuid; v_transp uuid;
  v_cob uuid; v_ped uuid; v_exp uuid; v_q uuid; v_qerr uuid; r jsonb; e jsonb; c1 text := 'T0098-1';
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_adm::text, true);
  select id into v_var from catalogo.cad_variacao where empresa_id = v_emp limit 1;
  select id into v_loc from catalogo.cad_local where empresa_id = v_emp limit 1;
  insert into catalogo.cad_unidade (empresa_id, variacao_id, codigo, local_id, estado) values (v_emp, v_var, c1, v_loc, 'disponivel');
  insert into crm.cad_cliente (empresa_id, nome, instagram_username, telefone) values (v_emp, 'Dora Cotacao Teste', 'teste_cot_0098', '+5534991110981')
    returning id, parceiro_id into v_cli, v_par;
  insert into crm.cad_parceiro (empresa_id, nome) values (v_emp, 'Melhor Envio Teste 0098') returning id into v_transp;
  insert into crm.cad_parceiro_endereco (empresa_id, parceiro_id, cep, logradouro, numero, bairro, municipio, uf, principal)
    values (v_emp, v_par, '38400100', 'Av Afonso Pena', '10', 'Centro', 'Uberlândia', 'MG', true) returning id into v_end;
  insert into live.mov_live (empresa_id, titulo) values (v_emp, 'Live teste 0098') returning id into v_live;
  insert into engine.log_evento_bruto (fonte, origem, tipo, id_externo, payload, assinatura_valida)
    values ('manual', coalesce(engine.origem_padrao(), 'piloto'), 'teste', 'teste-0098-ev', '{}', true) returning id into v_ev;
  insert into venda.mov_cobranca (empresa_id, cliente_id, live_id, valor_itens, frete, desconto, estado)
    values (v_emp, v_cli, v_live, 120, 0, 0, 'paga') returning id into v_cob;
  insert into venda.mov_pedido (empresa_id, cobranca_id, cliente_id, live_id, valor_itens, frete, desconto, estado)
    values (v_emp, v_cob, v_cli, v_live, 120, 0, 0, 'pago') returning id into v_ped;
  insert into live.mov_item (empresa_id, live_id, variacao_id, codigo_live, preco) values (v_emp, v_live, v_var, 'L0098', 120);
  insert into live.mov_interesse (empresa_id, live_id, item_id, cliente_id, evento_id, comentario_id_externo, texto, comentado_em, recebido_em, canal)
    select v_emp, i.live_id, i.id, v_cli, v_ev, 'c-0098', 'quero', now(), now(), 'live' from live.mov_item i where i.live_id = v_live;
  insert into live.mov_reserva (empresa_id, item_id, cliente_id, unidade_id, interesse_id, estado, endereco_entrega_id, pagador_definido_em)
    select v_emp, i.id, v_cli, u.id, n.id, 'paga', v_end, now()
      from live.mov_item i join live.mov_interesse n on n.item_id = i.id
      join catalogo.cad_unidade u on u.empresa_id = v_emp and u.codigo = c1 where i.live_id = v_live;
  insert into venda.mov_pedido_item (empresa_id, pedido_id, reserva_id, unidade_id, variacao_id, descricao, valor_unitario)
    select v_emp, v_ped, rs.id, rs.unidade_id, v_var, 'Peça ' || c1, 120
      from live.mov_reserva rs join catalogo.cad_unidade u on u.id = rs.unidade_id where u.codigo = c1;

  v_exp := api.expedicao_montar(v_emp, v_par, v_end);
  begin perform api.expedicao_cotar(v_emp, v_exp); assert false, 'cotou sem conferir';
  exception when sqlstate '22023' then null; end;
  perform api.expedicao_conferir_peca(v_emp, v_exp, c1);
  perform api.expedicao_fechar_conferencia(v_emp, v_exp, 900, 30, 20, 10);

  -- integração desligada: a rodada registra o motivo em vez de enfileirar
  r := api.expedicao_cotar(v_emp, v_exp);
  assert (r ->> 'rodada')::int = 1 and (r ->> 'pedidos')::int = 0, 'rodada 1 sem enfileirar: ' || r::text;
  r := api.expedicao_cotacoes(v_emp, v_exp);
  assert jsonb_array_length(r -> 'opcoes') = 1 and (r -> 'opcoes' -> 0 ->> 'erro') like '%desligada%', 'opção com motivo: ' || r::text;
  select id into v_qerr from venda.mov_cotacao_frete where expedicao_id = v_exp and erro is not null;
  begin perform api.expedicao_definir_frete(v_emp, v_exp, 20, null, null, false, v_qerr); assert false, 'aceitou cotação com erro';
  exception when sqlstate '22023' then null; end;

  -- o worker responde a rodada
  assert api.svc_cotacao_registrar(v_exp, 1, 'melhor_envio',
    '[{"servico_id":"1","servico":"PAC","transportadora":"Correios","custo":"18.40","prazo_min":"6","prazo_max":"8"},
      {"servico_id":"2","servico":"SEDEX","transportadora":"Correios","custo":"26.90","prazo_min":"2","prazo_max":"3"}]'::jsonb) = 2, 'duas opções gravadas';
  r := api.expedicao_cotacoes(v_emp, v_exp);
  assert jsonb_array_length(r -> 'opcoes') = 2, 'o erro saiu e as opções entraram: ' || r::text;
  assert (r -> 'opcoes' -> 0 ->> 'servico') = 'PAC' and (r -> 'opcoes' -> 0 ->> 'a_cobrar')::numeric = 18.40, 'mais barata primeiro, margem 0';
  select id into v_q from venda.mov_cotacao_frete where expedicao_id = v_exp and servico = 'PAC';

  -- margem muda só o a_cobrar, não o custo
  perform api.expedicao_cfg_salvar(v_emp, '{"margem_frete_pct": 10}');
  r := api.expedicao_cotacoes(v_emp, v_exp);
  assert (r -> 'opcoes' -> 0 ->> 'a_cobrar')::numeric = 20.24 and (r -> 'opcoes' -> 0 ->> 'custo')::numeric = 18.40, 'margem aplicada: ' || (r -> 'opcoes' -> 0)::text;

  -- escolher a cotação traz serviço, transportadora, prazo e custo
  r := api.expedicao_definir_frete(v_emp, v_exp, 20.24, null, null, false, v_q);
  assert r ->> 'estado' = 'frete_cobrado', 'frete cobrado pela cotação';
  assert (select servico = 'PAC' and transportadora = 'Correios' and prazo_dias = 8 and custo_frete = 18.40
            and provedor_frete = 'melhor_envio' from venda.mov_expedicao where id = v_exp), 'dados da cotação gravados';

  -- etiqueta: as travas, em ordem
  begin perform api.expedicao_comprar_etiqueta(v_emp, v_exp); assert false, 'comprou etiqueta sem frete pago';
  exception when sqlstate '22023' then null; end;
  assert api.expedicao_frete_pago(v_emp, v_exp, 'pix', 'conferido no teste') = 'ok', 'frete pago';
  begin perform api.expedicao_comprar_etiqueta(v_emp, v_exp); assert false, 'comprou etiqueta sem CPF';
  exception when sqlstate '22023' then assert sqlerrm like '%CPF%', 'motivo do CPF: ' || sqlerrm; end;
  insert into crm.cad_parceiro_documento (parceiro_id, empresa_id, tipo, documento_cifrado, ultimos_digitos)
    values (v_par, v_emp, 'cpf', 'x'::bytea, '4725');
  begin perform api.expedicao_comprar_etiqueta(v_emp, v_exp); assert false, 'comprou etiqueta sem remetente';
  exception when sqlstate '22023' then assert sqlerrm like '%remetente%', 'motivo do remetente: ' || sqlerrm; end;
  perform api.expedicao_cfg_salvar(v_emp, jsonb_build_object('parceiro_transportadora_id', v_transp,
    'remetente', jsonb_build_object('nome', 'Ane Brechó', 'documento', '12.345.678/0001-90', 'cep', '38400-100',
      'logradouro', 'Av Afonso Pena', 'numero', '200', 'municipio', 'Uberlândia', 'uf', 'mg')));
  assert (select remetente_cep = '38400100' and remetente_documento = '12345678000190' and remetente_uf = 'MG'
            from venda.cfg_expedicao where empresa_id = v_emp), 'remetente normalizado';
  begin perform api.expedicao_comprar_etiqueta(v_emp, v_exp); assert false, 'comprou com integração desligada';
  exception when sqlstate '22023' then assert sqlerrm like '%Integrações%', 'motivo da integração: ' || sqlerrm; end;

  -- payload do carrinho sai completo
  r := venda.etiqueta_payload(v_exp);
  assert r -> 'from' ->> 'postal_code' = '38400100' and r -> 'to' ->> 'postal_code' = '38400100'
     and (r -> 'volumes' -> 0 ->> 'weight')::numeric = 0.900 and jsonb_array_length(r -> 'products') = 1
     and (r ->> 'insurance_value')::numeric = 120, 'payload do carrinho: ' || r::text;

  -- o worker devolve a etiqueta paga: vira título a pagar baixado
  insert into venda.mov_etiqueta_envio (empresa_id, expedicao_id, provedor, estado) values (v_emp, v_exp, 'melhor_envio', 'solicitada');
  r := api.svc_etiqueta_registrar(v_exp, '{"estado":"gerada","custo":"18.40","protocolo":"ORD-TESTE","codigo_rastreio":"AA111222333BR","etiqueta_url":"https://exemplo/x"}'::jsonb);
  assert r ->> 'titulo_pagar_id' is not null, 'título a pagar criado: ' || r::text;
  assert (select tipo = 'D' and situacao = 'baixado' and valor_original = 18.40 and parceiro_id = v_transp
            from financeiro.mov_titulo where id = (r ->> 'titulo_pagar_id')::uuid), 'título a pagar baixado';
  select x into e from jsonb_array_elements(api.expedicoes(v_emp, null)) x where (x ->> 'id')::uuid = v_exp;
  assert (e ->> 'resultado_frete')::numeric = 1.84, 'resultado 20,24 - 18,40: ' || coalesce(e ->> 'resultado_frete', 'null');
  assert e -> 'etiqueta' ->> 'estado' = 'gerada' and e -> 'etiqueta' ->> 'codigo_rastreio' = 'AA111222333BR', 'etiqueta na lista';

  -- permissões
  assert not has_function_privilege('authenticated', 'api.svc_cotacao_registrar(uuid,integer,text,jsonb)', 'execute'), 'svc de cotação exposto';
  assert not has_function_privilege('authenticated', 'api.svc_etiqueta_registrar(uuid,jsonb)', 'execute'), 'svc de etiqueta exposto';
  assert not has_function_privilege('anon', 'api.expedicao_cotar(uuid,uuid)', 'execute'), 'anon cotando';

  raise exception 'TESTES_OK (rollback forçado)';
end $t$;
