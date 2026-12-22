-- 0106a: impressão direta pelo agente, em impressoras com driver do Windows (Argox e outras), com o rolo de uma ou mais colunas.
--  * Impressora do tipo 'windows' imprime PDF pelo driver. O papel (medidas do rolo) e o aviso do rodapé são de cada impressora.
--  * Cada impressora 'windows' pertence a um computador (agente): a etiqueta nunca sai em outro lugar.
--  * O trabalho guarda o conteúdo das etiquetas (jsonb); quem desenha o PDF é a Edge Function impressao-agente.
--  * O painel passa a saber se o computador da impressora está ligado e quais impressoras existem nele.
-- As impressoras ZPL e os modelos antigos continuam iguais.

alter table impressao.cad_impressora drop constraint cad_impressora_tipo_conexao_check;
alter table impressao.cad_impressora add constraint cad_impressora_tipo_conexao_check check (tipo_conexao in ('zpl_windows', 'zpl_tcp', 'windows'));
alter table impressao.cad_impressora add column rolo jsonb;
alter table impressao.cad_impressora add constraint impressora_rolo check (rolo is null or (jsonb_typeof(rolo) = 'object' and octet_length(rolo::text) <= 2000));
comment on column impressao.cad_impressora.rolo is 'Medidas do rolo em mm (largura, altura, colunas, vao, margem) e rodape. Só para tipo_conexao = windows.';

alter table impressao.cad_agente add column impressoras jsonb not null default '[]'::jsonb;
comment on column impressao.cad_agente.impressoras is 'Nomes das impressoras instaladas no computador, informados pelo agente.';

alter table impressao.mov_fila alter column conteudo_zpl drop not null;
alter table impressao.mov_fila add column conteudo jsonb;
alter table impressao.mov_fila add constraint fila_tem_conteudo check (conteudo_zpl is not null or conteudo is not null);
create index if not exists log_impressao_lote on impressao.log_impressao (lote_id);

-- O agente chama o servidor a cada poucos segundos; 2 minutos sem contato = computador desligado ou sem internet.
create or replace function impressao._agente_online(p_status text, p_contato timestamptz) returns boolean
language sql stable set search_path = '' as $$ select p_status = 'ativo' and coalesce(p_contato > now() - interval '2 minutes', false) $$;
revoke all on function impressao._agente_online(text, timestamptz) from public;

-- ------------------------------------------------------------------ pedido de impressão no rolo
create or replace function api.imprimir_rolo(p_empresa uuid, p_unidades uuid[], p_impressora uuid, p_copias integer default 1,
                                             p_motivo text default null, p_confirmar_reimpressao boolean default false, p_origem text default 'etiquetas')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_imp impressao.cad_impressora%rowtype; v_uid uuid := (select auth.uid()); v_nome text; v_lote uuid := gen_random_uuid(); v_ids uuid[];
  v_ja jsonb; v_etq jsonb; v_n int; v_re int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao','rentabilidade']);
  select array_agg(distinct x) into v_ids from unnest(p_unidades) x where x is not null;
  if v_ids is null or cardinality(v_ids) > 200 then raise exception 'selecione de 1 a 200 unidades' using errcode = '22023'; end if;
  if p_copias is null or p_copias not between 1 and 5 then raise exception 'copias deve ficar entre 1 e 5' using errcode = '22023'; end if;
  select * into v_imp from impressao.cad_impressora where id = p_impressora and empresa_id = p_empresa and ativa;
  if not found then raise exception 'impressora não encontrada ou inativa' using errcode = 'P0002'; end if;
  if v_imp.tipo_conexao <> 'windows' then raise exception 'esta impressora não usa a etiqueta do rolo' using errcode = '22023'; end if;
  if not exists (select 1 from impressao.cad_agente where id = v_imp.agente_id and status = 'ativo') then
    raise exception 'a impressora % não está ligada a nenhum computador autorizado', v_imp.nome using errcode = '22023';
  end if;
  if (select count(*) from catalogo.cad_unidade u where u.empresa_id = p_empresa and u.id = any (v_ids)) <> cardinality(v_ids) then
    raise exception 'unidade não encontrada nesta empresa' using errcode = 'P0002';
  end if;
  select nome into v_nome from crm.cad_usuario where id = v_uid;

  perform impressao._sincronizar_etiqueta(x) from unnest(v_ids) x;
  perform 1 from impressao.mov_etiqueta e where e.unidade_id = any (v_ids) order by e.id for update;

  select coalesce(jsonb_agg(jsonb_build_object('unidade_id', u.id, 'unidade_codigo', u.codigo, 'numero_curto', e.numero_curto, 'qtd_impressoes', e.qtd_impressoes,
           'em_andamento', exists (select 1 from impressao.log_impressao l where l.etiqueta_id = e.id and l.resultado = 'pendente'),
           'primeira_impressao_em', e.primeira_impressao_em, 'primeira_impressao_por', up.nome,
           'ultima_impressao_em', e.ultima_impressao_em, 'ultima_impressao_por', ul.nome) order by u.codigo), '[]'::jsonb)
    into v_ja
    from impressao.mov_etiqueta e join catalogo.cad_unidade u on u.id = e.unidade_id
    left join crm.cad_usuario up on up.id = e.primeira_impressao_por left join crm.cad_usuario ul on ul.id = e.ultima_impressao_por
   where e.unidade_id = any (v_ids)
     and exists (select 1 from impressao.log_impressao l where l.etiqueta_id = e.id and l.versao = e.versao and l.resultado in ('pendente','enviado'));
  if jsonb_array_length(v_ja) > 0 then
    if not coalesce(p_confirmar_reimpressao, false) then
      return jsonb_build_object('ok', false, 'requer_confirmacao', true, 'ja_impressas', v_ja);
    end if;
    if p_motivo is null or length(btrim(p_motivo)) < 3 then raise exception 'informe o motivo da reimpressão' using errcode = '22023'; end if;
  end if;

  insert into impressao.log_impressao (empresa_id, etiqueta_id, unidade_id, versao, numero_curto, codigo_unidade, numero_impressao, eh_reimpressao, motivo, copias, lote_id,
                                       impressora_id, impressora_nome, solicitado_por, solicitado_por_nome)
  select p_empresa, e.id, u.id, e.versao, e.numero_curto, u.codigo, n.prox, n.prox > 1,
         case when n.prox > 1 then coalesce(nullif(btrim(p_motivo), ''), 'nova impressão') end, p_copias, v_lote, v_imp.id, v_imp.nome, v_uid, v_nome
    from impressao.mov_etiqueta e join catalogo.cad_unidade u on u.id = e.unidade_id
   cross join lateral (select coalesce(max(l.numero_impressao), 0) + 1 as prox from impressao.log_impressao l where l.etiqueta_id = e.id) n
   where e.unidade_id = any (v_ids);

  -- preço, nome e tamanho saem do banco na hora do pedido, e não do que estava na tela
  select jsonb_agg(jsonb_build_object('codigo', u.codigo, 'titulo', p.nome, 'tamanho', va.tamanho, 'preco', coalesce(va.preco_tabela, p.preco_tabela)) order by u.codigo)
    into v_etq
    from catalogo.cad_unidade u join catalogo.cad_variacao va on va.id = u.variacao_id join catalogo.cad_peca p on p.id = va.peca_id
   where u.id = any (v_ids);
  select count(*), count(*) filter (where eh_reimpressao) into v_n, v_re from impressao.log_impressao where lote_id = v_lote;
  insert into impressao.mov_fila (empresa_id, impressora_id, lote_id, origem_tela, conteudo, copias, eh_reimpressao, solicitado_por)
  values (p_empresa, v_imp.id, v_lote, left(coalesce(nullif(btrim(p_origem), ''), 'etiquetas'), 40),
          jsonb_build_object('tipo', 'rolo', 'medidas', impressao._medidas_rolo(v_imp), 'rodape', v_imp.rolo ->> 'rodape', 'etiquetas', v_etq), p_copias, v_re > 0, v_uid);
  return jsonb_build_object('ok', true, 'lote_id', v_lote, 'enfileiradas', v_n, 'reimpressoes', v_re);
end $$;

create or replace function impressao._medidas_rolo(p impressao.cad_impressora) returns jsonb
language sql immutable set search_path = '' as $$
  select (coalesce(p.rolo, '{}'::jsonb) - 'rodape') || jsonb_build_object('ajusteX', p.ajuste_x_mm, 'ajusteY', p.ajuste_y_mm) $$;
revoke all on function impressao._medidas_rolo(impressao.cad_impressora) from public;
revoke all on function api.imprimir_rolo(uuid, uuid[], uuid, integer, text, boolean, text) from public, anon;
grant execute on function api.imprimir_rolo(uuid, uuid[], uuid, integer, text, boolean, text) to authenticated;

-- Situação de um pedido, para a tela dizer se saiu, se falhou ou se o computador está desligado.
create or replace function api.situacao_impressao(p_empresa uuid, p_lote uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','rentabilidade']);
  return (select jsonb_build_object('job_id', f.id, 'status', f.status, 'erro', f.ultimo_erro, 'impressora', i.nome, 'computador', coalesce(a.nome, a.hostname),
                   'online', impressao._agente_online(a.status, a.ultimo_contato_em))
            from impressao.mov_fila f join impressao.cad_impressora i on i.id = f.impressora_id left join impressao.cad_agente a on a.id = i.agente_id
           where f.empresa_id = p_empresa and f.lote_id = p_lote order by f.solicitado_em limit 1);
end $$;
revoke all on function api.situacao_impressao(uuid, uuid) from public, anon;
grant execute on function api.situacao_impressao(uuid, uuid) to authenticated;

-- ------------------------------------------------------------------ impressoras
create or replace function api.listar_impressoras(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','rentabilidade']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'nome', i.nome, 'setor', i.setor, 'tipo_conexao', i.tipo_conexao, 'caminho_rede', i.caminho_rede,
            'modelo_id', i.modelo_id, 'agente_id', i.agente_id, 'dpi', i.dpi, 'ajuste_x_mm', i.ajuste_x_mm, 'ajuste_y_mm', i.ajuste_y_mm, 'ativa', i.ativa,
            'rolo', i.rolo, 'computador', coalesce(a.nome, a.hostname), 'agente_status', a.status, 'ultimo_contato_em', a.ultimo_contato_em,
            'online', case when i.agente_id is not null then impressao._agente_online(a.status, a.ultimo_contato_em)
                           else i.tipo_conexao <> 'windows' and exists (select 1 from impressao.cad_agente x where x.empresa_id = p_empresa and impressao._agente_online(x.status, x.ultimo_contato_em)) end,
            'na_fila', (select count(*) from impressao.mov_fila f where f.impressora_id = i.id and f.status = 'pendente')) order by i.nome)
          from impressao.cad_impressora i left join impressao.cad_agente a on a.id = i.agente_id where i.empresa_id = p_empresa), '[]'::jsonb);
end $$;

create or replace function api.salvar_impressora(p_empresa uuid, p_id uuid, p_dados jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := p_id; v_imp impressao.cad_impressora%rowtype;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if p_dados is null or jsonb_typeof(p_dados) <> 'object' then raise exception 'dados inválidos' using errcode = '22023'; end if;
  if (p_dados ->> 'modelo_id') is not null and not exists (select 1 from impressao.cad_modelo where id = (p_dados ->> 'modelo_id')::uuid and empresa_id = p_empresa) then
    raise exception 'modelo não encontrado' using errcode = 'P0002'; end if;
  if (p_dados ->> 'agente_id') is not null and not exists (select 1 from impressao.cad_agente where id = (p_dados ->> 'agente_id')::uuid and empresa_id = p_empresa and status = 'ativo') then
    raise exception 'agente não encontrado ou não aprovado' using errcode = 'P0002'; end if;
  if v_id is null then
    insert into impressao.cad_impressora (empresa_id, nome, setor, tipo_conexao, caminho_rede, modelo_id, agente_id, dpi, ajuste_x_mm, ajuste_y_mm, ativa, rolo)
    values (p_empresa, btrim(p_dados ->> 'nome'), nullif(btrim(p_dados ->> 'setor'), ''), coalesce(p_dados ->> 'tipo_conexao', 'zpl_windows'), btrim(p_dados ->> 'caminho_rede'),
            (p_dados ->> 'modelo_id')::uuid, (p_dados ->> 'agente_id')::uuid, coalesce((p_dados ->> 'dpi')::int, 203),
            coalesce((p_dados ->> 'ajuste_x_mm')::numeric, 0), coalesce((p_dados ->> 'ajuste_y_mm')::numeric, 0), coalesce((p_dados ->> 'ativa')::boolean, true),
            nullif(p_dados -> 'rolo', 'null'::jsonb))
    returning * into v_imp;
    v_id := v_imp.id;
  else
    update impressao.cad_impressora set nome = coalesce(btrim(p_dados ->> 'nome'), nome), setor = case when p_dados ? 'setor' then nullif(btrim(p_dados ->> 'setor'), '') else setor end,
           tipo_conexao = coalesce(p_dados ->> 'tipo_conexao', tipo_conexao), caminho_rede = coalesce(btrim(p_dados ->> 'caminho_rede'), caminho_rede),
           modelo_id = case when p_dados ? 'modelo_id' then (p_dados ->> 'modelo_id')::uuid else modelo_id end,
           agente_id = case when p_dados ? 'agente_id' then (p_dados ->> 'agente_id')::uuid else agente_id end,
           dpi = coalesce((p_dados ->> 'dpi')::int, dpi), ajuste_x_mm = coalesce((p_dados ->> 'ajuste_x_mm')::numeric, ajuste_x_mm),
           ajuste_y_mm = coalesce((p_dados ->> 'ajuste_y_mm')::numeric, ajuste_y_mm), ativa = coalesce((p_dados ->> 'ativa')::boolean, ativa),
           rolo = case when p_dados ? 'rolo' then nullif(p_dados -> 'rolo', 'null'::jsonb) else rolo end, atualizado_em = now()
     where id = v_id and empresa_id = p_empresa returning * into v_imp;
    if not found then raise exception 'impressora não encontrada' using errcode = 'P0002'; end if;
  end if;
  if v_imp.tipo_conexao = 'windows' and v_imp.ativa and v_imp.agente_id is null then
    raise exception 'escolha o computador onde a impressora está ligada' using errcode = '22023';
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'já existe uma impressora com esse nome' using errcode = '23505';
end $$;

-- Teste: em impressora 'windows' sai uma linha completa do rolo.
create or replace function api.solicitar_teste_impressao(p_empresa uuid, p_impressora uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_imp impressao.cad_impressora%rowtype; v_mod impressao.cad_modelo%rowtype; v_id uuid; v_col int;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  select * into v_imp from impressao.cad_impressora where id = p_impressora and empresa_id = p_empresa and ativa;
  if not found then raise exception 'impressora não encontrada ou inativa' using errcode = 'P0002'; end if;
  if v_imp.tipo_conexao = 'windows' then
    v_col := case when jsonb_typeof(v_imp.rolo -> 'colunas') = 'number' then greatest(1, least(4, (v_imp.rolo ->> 'colunas')::numeric::int)) else 2 end;
    insert into impressao.mov_fila (empresa_id, impressora_id, lote_id, origem_tela, conteudo, solicitado_por)
    values (p_empresa, v_imp.id, gen_random_uuid(), 'teste_impressora',
            jsonb_build_object('tipo', 'rolo', 'medidas', impressao._medidas_rolo(v_imp), 'rodape', v_imp.rolo ->> 'rodape',
              'etiquetas', (select jsonb_agg(jsonb_build_object('codigo', 'TESTE-M-00' || g, 'titulo', 'Etiqueta de teste ' || v_imp.nome, 'tamanho', 'M', 'preco', 99.90) order by g)
                              from generate_series(1, v_col) g)),
            (select auth.uid()))
    returning id into v_id;
    return v_id;
  end if;
  select * into v_mod from impressao.cad_modelo where empresa_id = p_empresa and ativo and (id = v_imp.modelo_id or (v_imp.modelo_id is null and padrao)) order by (id = v_imp.modelo_id) desc limit 1;
  if not found then v_mod.largura_mm := 60; v_mod.altura_mm := 40; v_mod.opcoes := '{}'::jsonb; end if;
  insert into impressao.mov_fila (empresa_id, impressora_id, origem_tela, conteudo_zpl, solicitado_por)
  values (p_empresa, v_imp.id, 'teste_impressora',
          impressao._gerar_zpl('TESTE-001-M-001', 1234, 'Etiqueta de teste da impressora', 'M', 99.90, v_mod.largura_mm, v_mod.altura_mm, v_imp.dpi, v_imp.ajuste_x_mm, v_imp.ajuste_y_mm, v_mod.opcoes),
          (select auth.uid()))
  returning id into v_id;
  return v_id;
end $$;

-- As telas que já pedem impressão por solicitar_impressao_etiquetas passam a servir também para as impressoras 'windows'.
alter function api.solicitar_impressao_etiquetas(uuid, uuid[], uuid, integer, text, boolean, uuid) rename to _solicitar_impressao_zpl;
alter function api._solicitar_impressao_zpl(uuid, uuid[], uuid, integer, text, boolean, uuid) set schema impressao;
revoke all on function impressao._solicitar_impressao_zpl(uuid, uuid[], uuid, integer, text, boolean, uuid) from public, anon, authenticated;
create function api.solicitar_impressao_etiquetas(p_empresa uuid, p_unidades uuid[], p_impressora uuid, p_copias integer default 1, p_motivo text default null,
                                                  p_confirmar_reimpressao boolean default false, p_modelo uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao','rentabilidade']);
  if exists (select 1 from impressao.cad_impressora where id = p_impressora and empresa_id = p_empresa and tipo_conexao = 'windows') then
    return api.imprimir_rolo(p_empresa, p_unidades, p_impressora, p_copias, p_motivo, p_confirmar_reimpressao, 'etiquetas');
  end if;
  return impressao._solicitar_impressao_zpl(p_empresa, p_unidades, p_impressora, p_copias, p_motivo, p_confirmar_reimpressao, p_modelo);
end $$;
revoke all on function api.solicitar_impressao_etiquetas(uuid, uuid[], uuid, integer, text, boolean, uuid) from public, anon;
grant execute on function api.solicitar_impressao_etiquetas(uuid, uuid[], uuid, integer, text, boolean, uuid) to authenticated;

-- ------------------------------------------------------------------ fila
create or replace function api.cancelar_job_impressao(p_empresa uuid, p_job uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_job impressao.mov_fila%rowtype;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao','rentabilidade']);
  update impressao.mov_fila set status = 'cancelado' where id = p_job and empresa_id = p_empresa and status = 'pendente' returning * into v_job;
  if not found then raise exception 'só dá para cancelar um envio que ainda está pendente' using errcode = '22023'; end if;
  if v_job.log_id is not null then update impressao.log_impressao set resultado = 'cancelado' where id = v_job.log_id;
  elsif v_job.conteudo is not null then update impressao.log_impressao set resultado = 'cancelado' where lote_id = v_job.lote_id; end if;
end $$;

create or replace function api.listar_fila_impressao(p_empresa uuid, p_status text default null, p_limite integer default 100) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','rentabilidade']);
  return coalesce((select jsonb_agg(j.x order by j.quando desc) from (
    select jsonb_build_object('id', f.id, 'impressora', i.nome, 'origem_tela', f.origem_tela, 'status', f.status, 'copias', f.copias,
             'eh_reimpressao', f.eh_reimpressao, 'tentativas', f.tentativas, 'ultimo_erro', f.ultimo_erro, 'solicitado_por', u.nome,
             'solicitado_em', f.solicitado_em, 'enviado_em', f.enviado_em, 'numero_curto', l.numero_curto,
             'unidade_codigo', coalesce(l.codigo_unidade, case when f.origem_tela is distinct from 'teste_impressora' then f.conteudo -> 'etiquetas' -> 0 ->> 'codigo' end),
             'qtd_etiquetas', coalesce(jsonb_array_length(f.conteudo -> 'etiquetas'), 1),
             'computador_desligado', f.status = 'pendente' and i.agente_id is not null and not impressao._agente_online(a.status, a.ultimo_contato_em)) as x, f.solicitado_em as quando
      from impressao.mov_fila f join impressao.cad_impressora i on i.id = f.impressora_id left join impressao.cad_agente a on a.id = i.agente_id
      left join crm.cad_usuario u on u.id = f.solicitado_por left join impressao.log_impressao l on l.id = f.log_id
     where f.empresa_id = p_empresa and (p_status is null or f.status = p_status)
     order by f.solicitado_em desc limit greatest(1, least(p_limite, 500))) j), '[]'::jsonb);
end $$;

-- ------------------------------------------------------------------ agente
create or replace function api.listar_agentes_impressao(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'nome', coalesce(a.nome, a.hostname), 'hostname', a.hostname, 'versao', a.versao, 'status', a.status,
            'aprovado_em', a.aprovado_em, 'ultimo_contato_em', a.ultimo_contato_em, 'online', impressao._agente_online(a.status, a.ultimo_contato_em),
            'impressoras', a.impressoras) order by a.criado_em desc)
          from impressao.cad_agente a where a.empresa_id = p_empresa), '[]'::jsonb);
end $$;

create or replace function api.agente_informar(p_agente uuid, p_versao text, p_impressoras text[]) returns void
language sql security definer set search_path = '' as $$
  update impressao.cad_agente set versao = coalesce(left(p_versao, 30), versao),
         impressoras = (select coalesce(jsonb_agg(left(x, 200)), '[]'::jsonb) from (select distinct btrim(n) x from unnest(p_impressoras) n where btrim(n) <> '' order by 1 limit 50) s)
   where id = p_agente and status = 'ativo' $$;
revoke all on function api.agente_informar(uuid, text, text[]) from public, anon, authenticated;
grant execute on function api.agente_informar(uuid, text, text[]) to service_role;

drop function api.agente_reservar_jobs(uuid, integer);
drop function impressao.reservar_jobs(uuid, integer, integer, integer);
create function impressao.reservar_jobs(p_agente uuid, p_limite integer default 5, p_max_tentativas integer default 3, p_reserva_min integer default 5)
returns table(id uuid, conteudo_zpl text, copias integer, tentativas integer, impressora_id uuid, impressora_nome text, tipo_conexao text, caminho_rede text, dpi integer, conteudo jsonb)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_emp uuid;
begin
  select a.empresa_id into v_emp from impressao.cad_agente a where a.id = p_agente and a.status = 'ativo';
  if v_emp is null then return; end if;
  update impressao.cad_agente set ultimo_contato_em = now() where impressao.cad_agente.id = p_agente;
  update impressao.mov_fila f set status = 'pendente', reservado_por_agente = null
   where f.status = 'imprimindo' and f.empresa_id = v_emp and f.reservado_em < now() - make_interval(mins => p_reserva_min);
  return query
  with alvo as (
    select f.id from impressao.mov_fila f
      join impressao.cad_impressora i on i.id = f.impressora_id
     where f.status = 'pendente' and f.empresa_id = v_emp and i.empresa_id = v_emp and i.ativa
       and (i.agente_id = p_agente or (i.agente_id is null and i.tipo_conexao <> 'windows'))
       and f.tentativas < p_max_tentativas
       and (f.tentativas = 0 or f.reservado_em is null or f.reservado_em < now() - make_interval(secs => 15 * f.tentativas))
     order by f.solicitado_em
     limit greatest(1, least(p_limite, 20))
     for update of f skip locked
  ), upd as (
    update impressao.mov_fila f set status = 'imprimindo', reservado_por_agente = p_agente, reservado_em = now()
      from alvo where f.id = alvo.id
    returning f.id, f.conteudo_zpl, f.copias, f.tentativas, f.impressora_id, f.solicitado_em, f.conteudo
  )
  select u.id, u.conteudo_zpl, u.copias, u.tentativas, i.id, i.nome, i.tipo_conexao, i.caminho_rede, i.dpi, u.conteudo
    from upd u join impressao.cad_impressora i on i.id = u.impressora_id
   order by u.solicitado_em;
end $$;
revoke all on function impressao.reservar_jobs(uuid, integer, integer, integer) from public;
create function api.agente_reservar_jobs(p_agente uuid, p_limite integer default 5)
returns table(id uuid, conteudo_zpl text, copias integer, tentativas integer, impressora_id uuid, impressora_nome text, tipo_conexao text, caminho_rede text, dpi integer, conteudo jsonb)
language sql security definer set search_path = '' as $$ select * from impressao.reservar_jobs(p_agente, p_limite) $$;
revoke all on function api.agente_reservar_jobs(uuid, integer) from public, anon, authenticated;
grant execute on function api.agente_reservar_jobs(uuid, integer) to service_role;

create or replace function impressao.registrar_resultado(p_agente uuid, p_job uuid, p_ok boolean, p_erro text default null, p_hostname text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v_job impressao.mov_fila%rowtype; v_log impressao.log_impressao%rowtype; v_novo text;
begin
  select * into v_job from impressao.mov_fila where id = p_job and reservado_por_agente = p_agente and status = 'imprimindo' for update;
  if not found then return 'ignorado'; end if;
  if p_ok then
    update impressao.mov_fila set status = 'enviado', enviado_em = now(), agente_hostname = left(p_hostname, 120), ultimo_erro = null where id = p_job;
    -- um trabalho do rolo leva várias etiquetas: todos os registros do lote são atualizados
    for v_log in update impressao.log_impressao set resultado = 'enviado', impresso_em = now(), erro = null
                  where id = v_job.log_id or (v_job.log_id is null and v_job.conteudo is not null and lote_id = v_job.lote_id) returning * loop
      update impressao.mov_etiqueta e
         set qtd_impressoes = e.qtd_impressoes + 1,
             primeira_impressao_em = coalesce(e.primeira_impressao_em, now()),
             primeira_impressao_por = coalesce(e.primeira_impressao_por, v_log.solicitado_por),
             ultima_impressao_em = now(), ultima_impressao_por = v_log.solicitado_por,
             estado = case when e.versao = v_log.versao and e.estado <> 'encerrada' then 'impressa' else e.estado end,
             atualizado_em = now()
       where e.id = v_log.etiqueta_id;
    end loop;
    return 'enviado';
  end if;
  v_novo := case when v_job.tentativas + 1 >= 3 then 'erro' else 'pendente' end;
  update impressao.mov_fila set status = v_novo, tentativas = tentativas + 1, ultimo_erro = left(p_erro, 500),
                                reservado_por_agente = null, agente_hostname = left(p_hostname, 120) where id = p_job;
  if v_novo = 'erro' then
    update impressao.log_impressao set resultado = 'erro', erro = left(p_erro, 500)
     where id = v_job.log_id or (v_job.log_id is null and v_job.conteudo is not null and lote_id = v_job.lote_id);
  end if;
  return v_novo;
end $$;
