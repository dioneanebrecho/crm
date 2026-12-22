-- Testes da 0101a/b (Fase 2): conferência concluída cria a prévia do pedido do Bling; nada sai sem a chave ligada e
-- sem aprovação; frete muda a prévia e pede nova aprovação; worker recebe o trabalho e a troca de situação.
-- Precisa da peça do piloto 4043131-P-001 disponível. Esperado: "TESTES_OK (rollback forçado)".
do $t$
declare
  v_emp uuid := (select empresa_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_adm uuid := (select usuario_id from crm.vw_papel_efetivo where papel = 'admin' limit 1);
  v_cli uuid; v_par uuid; r jsonb; v_ped uuid; v_end uuid; v_exp uuid; b venda.mov_bling_envio; w jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  insert into crm.cad_cliente (empresa_id, nome, telefone) values (v_emp, 'Bia Bling Teste', '+5534991110102') returning id, parceiro_id into v_cli, v_par;
  insert into crm.cad_parceiro_endereco (empresa_id, parceiro_id, tipo, cep, logradouro, numero, municipio, uf, ativo)
  values (v_emp, v_par, 'entrega', '38400100', 'Av Afonso Pena', '10', 'Uberlândia', 'MG', true) returning id into v_end;
  r := api.pedido_adicionar(v_emp, v_par, '4043131-P', 'whatsapp'); v_ped := (r ->> 'pedido_id')::uuid;
  perform api.pedido_definir_endereco(v_emp, v_ped, v_end);
  perform api.pedido_marcar_pago(v_emp, v_ped, 'pix', 'Pix conferido');
  v_exp := api.expedicao_montar(v_emp, v_par, v_end);
  perform api.expedicao_conferir_peca(v_emp, v_exp, '4043131-P-001');
  assert not exists (select 1 from venda.mov_bling_envio where expedicao_id = v_exp), 'sem prévia antes de conferir';
  perform api.expedicao_fechar_conferencia(v_emp, v_exp, 600);
  select * into b from venda.mov_bling_envio where expedicao_id = v_exp;
  assert b.estado = 'aguardando_aprovacao' and b.situacao_desejada = 'aguardando_frete', 'prévia criada';
  assert b.corpo -> 'itens' -> 0 ->> 'codigo' = '4043131-P' and b.corpo -> 'itens' -> 0 -> 'produto' is not null, 'item pelo SKU';
  assert b.corpo -> 'transporte' -> 'etiqueta' ->> 'cep' = '38400100', 'etiqueta';
  assert 'cliente sem contato vinculado no Bling (vincule em Parceiros antes de aprovar)' = any(b.alertas), 'alerta contato';
  perform api.cfg_bling_pedido_salvar(v_emp, '{"ativo": false}');
  begin perform api.bling_envio_aprovar(v_emp, v_exp); assert false, 'aprovou com envio desligado';
  exception when sqlstate '22023' then null; end;
  assert (api.svc_bling_envios_trabalho(v_emp) ->> 'ativo')::boolean = false, 'worker parado';
  perform api.cfg_bling_pedido_salvar(v_emp, '{"ativo": true}');
  begin perform api.bling_envio_aprovar(v_emp, v_exp); assert false, 'aprovou sem contato';
  exception when sqlstate '22023' then null; end;
  update crm.cad_cliente set bling_contato_id = 999000111 where id = v_cli;
  perform api.bling_envio_aprovar(v_emp, v_exp);
  r := api.expedicao_definir_frete(v_emp, v_exp, 19.90, 'PAC', 7, false);
  select * into b from venda.mov_bling_envio where expedicao_id = v_exp;
  assert b.estado = 'aguardando_aprovacao' and (b.corpo -> 'transporte' ->> 'frete')::numeric = 19.90, 'frete pede nova aprovação';
  perform api.bling_envio_aprovar(v_emp, v_exp);
  w := api.svc_bling_envios_trabalho(v_emp);
  assert jsonb_array_length(w -> 'criar') = 1 and w -> 'criar' -> 0 ->> 'chave' = 'aguardando_frete', 'trabalho: ' || w::text;
  perform api.svc_bling_envio_registrar(v_exp, '{"bling_pedido_id": 123456789, "bling_numero": 50001}');
  perform api.svc_bling_envio_registrar(v_exp, '{"acao": "situacao", "situacao_aplicada": "aguardando_frete"}');
  assert (select bling_pedido_id from venda.mov_pedido where id = v_ped) = 123456789, 'número do Bling no pedido do CRM';
  perform api.expedicao_frete_pago(v_emp, v_exp, 'pix', 'Pix do frete');
  w := api.svc_bling_envios_trabalho(v_emp);
  assert jsonb_array_length(w -> 'situacao') = 1 and w -> 'situacao' -> 0 ->> 'chave' = 'pronto_envio', 'troca de situação: ' || w::text;
  assert not has_function_privilege('authenticated', 'api.svc_bling_envios_trabalho(uuid,integer)', 'execute'), 'svc exposto';
  raise exception 'TESTES_OK (rollback forçado)';
end $t$;
