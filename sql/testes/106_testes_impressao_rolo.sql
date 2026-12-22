-- Testes da 0106a: impressão no rolo pelo agente, com várias impressoras. Cria os próprios dados e desfaz tudo no fim.
-- Esperado: "TESTES_OK (rollback forçado)".
-- No banco local de teste, defina antes t.uid e t.papel; no Supabase, usa um administrador da empresa.
do $t$
declare
  v_emp uuid := (select id from crm.cad_empresa order by id limit 1);
  a1 uuid; a2 uuid; i1 uuid; i2 uuid; iz uuid; u uuid[]; r jsonb; v_lote uuid; v_job uuid; n int; x record;
begin
  if to_regclass('crm.vw_papel_efetivo') is not null then
    execute 'select empresa_id from crm.vw_papel_efetivo where papel = ''admin'' limit 1' into v_emp;
    perform set_config('request.jwt.claims', json_build_object('sub', (select id from crm.cad_usuario where is_superadmin limit 1), 'role', 'authenticated')::text, true);
  end if;
  insert into impressao.cad_agente (empresa_id, nome, hostname, secret_hash, status, ultimo_contato_em) values (v_emp, 'PC Estoque', 'T106A', repeat('a', 64), 'ativo', now()) returning id into a1;
  insert into impressao.cad_agente (empresa_id, nome, hostname, secret_hash, status, ultimo_contato_em) values (v_emp, 'PC Loja', 'T106B', repeat('b', 64), 'ativo', now() - interval '1 hour') returning id into a2;
  perform api.agente_informar(a1, '3.0.0', array['Argox OS-214 plus', ' ', 'Argox OS-214 plus', 'Elgin']);
  assert (select impressoras from impressao.cad_agente where id = a1) = '["Argox OS-214 plus", "Elgin"]'::jsonb, 'lista de impressoras do computador';

  begin perform api.salvar_impressora(v_emp, null, '{"nome":"T106 sem pc","tipo_conexao":"windows","caminho_rede":"X"}'); assert false, 'aceitou sem computador';
  exception when sqlstate '22023' then null; end;
  i1 := api.salvar_impressora(v_emp, null, jsonb_build_object('nome', 'T106 Estoque', 'setor', 'Estoque', 'tipo_conexao', 'windows', 'caminho_rede', 'Argox OS-214 plus', 'agente_id', a1, 'ajuste_x_mm', 1.5,
          'rolo', '{"largura":50,"altura":30,"colunas":2,"vao":5,"margem":2.5,"rodape":"NÃO TROCAMOS"}'::jsonb));
  i2 := api.salvar_impressora(v_emp, null, jsonb_build_object('nome', 'T106 Loja', 'tipo_conexao', 'windows', 'caminho_rede', 'Argox OS-214 plus', 'agente_id', a2));
  iz := api.salvar_impressora(v_emp, null, '{"nome":"T106 ZPL","tipo_conexao":"zpl_tcp","caminho_rede":"10.0.0.9"}');
  r := api.listar_impressoras(v_emp);
  assert (select (e ->> 'online')::boolean and e ->> 'computador' = 'PC Estoque' from jsonb_array_elements(r) e where e ->> 'id' = i1::text), 'estoque ligado';
  assert (select not (e ->> 'online')::boolean from jsonb_array_elements(r) e where e ->> 'id' = i2::text), 'loja desligada';

  select array_agg(id) into u from (select id from catalogo.cad_unidade where empresa_id = v_emp and estado = 'disponivel'
     and not exists (select 1 from impressao.log_impressao l where l.unidade_id = cad_unidade.id) order by codigo limit 3) s;
  assert cardinality(u) = 3, 'precisa de 3 unidades nunca impressas';
  r := api.imprimir_rolo(v_emp, u, i1, 2, null, false, 'recebimento');
  assert (r ->> 'ok')::boolean and (r ->> 'enfileiradas')::int = 3, r::text;
  v_lote := (r ->> 'lote_id')::uuid;
  assert (select conteudo -> 'medidas' ->> 'ajusteX' = '1.5' and conteudo ->> 'rodape' = 'NÃO TROCAMOS' and jsonb_array_length(conteudo -> 'etiquetas') = 3
            and conteudo -> 'etiquetas' -> 0 ? 'preco' from impressao.mov_fila where lote_id = v_lote), 'conteúdo do trabalho';
  -- o computador da loja não pega o trabalho do estoque
  select count(*) into n from api.agente_reservar_jobs(a2, 5);  assert n = 0, 'outro computador pegou o trabalho';
  select id, conteudo, tipo_conexao into x from api.agente_reservar_jobs(a1, 5);  v_job := x.id;
  assert x.tipo_conexao = 'windows' and x.conteudo ->> 'tipo' = 'rolo', 'trabalho reservado';
  assert api.situacao_impressao(v_emp, v_lote) ->> 'status' = 'imprimindo', 'situação';
  assert api.agente_registrar_resultado(a2, v_job, true) = 'ignorado', 'outro agente não encerra';
  assert api.agente_registrar_resultado(a1, v_job, true) = 'enviado', 'encerra';
  assert (select count(*) from impressao.log_impressao where lote_id = v_lote and resultado = 'enviado') = 3, 'histórico das três';
  assert (select bool_and(estado = 'impressa' and qtd_impressoes = 1) from impressao.mov_etiqueta where unidade_id = any (u)), 'etiquetas impressas';

  update impressao.cad_agente set ultimo_contato_em = now() - interval '1 hour' where id = a2;  -- o computador da loja desliga
  -- reimpressão pede confirmação e motivo; aqui pelo caminho das telas antigas
  r := api.solicitar_impressao_etiquetas(v_emp, u[1:1], i2);
  assert (r ->> 'requer_confirmacao')::boolean, 'pediu confirmação';
  begin perform api.imprimir_rolo(v_emp, u[1:1], i2, 1, null, true); assert false, 'reimprimiu sem motivo'; exception when sqlstate '22023' then null; end;
  r := api.solicitar_impressao_etiquetas(v_emp, u[1:1], i2, 1, 'papel travou', true);
  assert (r ->> 'reimpressoes')::int = 1, 'reimpressão';
  assert (api.situacao_impressao(v_emp, (r ->> 'lote_id')::uuid) ->> 'online')::boolean = false, 'avisa computador desligado';
  assert exists (select 1 from jsonb_array_elements(api.listar_fila_impressao(v_emp, 'pendente')) e where (e ->> 'computador_desligado')::boolean and e ->> 'impressora' = 'T106 Loja'), 'fila avisa';
  select id into v_job from impressao.mov_fila where lote_id = (r ->> 'lote_id')::uuid;
  perform api.cancelar_job_impressao(v_emp, v_job);
  assert (select resultado from impressao.log_impressao where lote_id = (r ->> 'lote_id')::uuid) = 'cancelado', 'cancelado no histórico';

  -- três falhas encerram com erro
  r := api.imprimir_rolo(v_emp, u[2:2], i1, 1, 'teste de erro', true);
  for n in 1..3 loop
    update impressao.mov_fila set reservado_em = null where lote_id = (r ->> 'lote_id')::uuid;
    select id into v_job from api.agente_reservar_jobs(a1, 5);
    perform api.agente_registrar_resultado(a1, v_job, false, 'impressora não encontrada');
  end loop;
  assert api.situacao_impressao(v_emp, (r ->> 'lote_id')::uuid) ->> 'status' = 'erro', 'erro após 3 tentativas';
  assert (select resultado from impressao.log_impressao where lote_id = (r ->> 'lote_id')::uuid) = 'erro', 'erro no histórico';

  v_job := api.solicitar_teste_impressao(v_emp, i1);
  assert (select jsonb_array_length(conteudo -> 'etiquetas') from impressao.mov_fila where id = v_job) = 2, 'teste sai com uma linha do rolo';
  begin perform api.imprimir_rolo(v_emp, u, iz); assert false, 'aceitou impressora ZPL'; exception when sqlstate '22023' then null; end;
  update impressao.cad_agente set status = 'revogado' where id = a1;
  begin perform api.imprimir_rolo(v_emp, u[3:3], i1, 1, 'x motivo', true); assert false, 'aceitou computador revogado'; exception when sqlstate '22023' then null; end;
  raise exception 'TESTES_OK (rollback forçado)';
end $t$;
