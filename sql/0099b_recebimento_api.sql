-- Funções da tela de Recebimento físico (fase 1)

create or replace function compra._rec_editavel(p_empresa uuid, p_rec uuid)
 returns compra.mov_recebimento language plpgsql set search_path to '' as $function$
declare r compra.mov_recebimento;
begin
  select * into r from compra.mov_recebimento where id = p_rec and empresa_id = p_empresa for update;
  if not found then raise exception 'recebimento não encontrado' using errcode = 'P0002'; end if;
  if r.status not in ('aberta','capturada') then raise exception 'recebimento %: não pode ser alterado', r.status using errcode = '55000'; end if;
  return r;
end $function$;

create or replace function compra._captura_json(p_id uuid)
 returns jsonb language sql stable security definer set search_path to '' as $function$
  select to_jsonb(c) || jsonb_build_object(
    'grupo_nome', (select g.caminho_nome from catalogo.cad_grupo_produto g where g.id = c.grupo_id),
    'peca_codigo', (select p.codigo from catalogo.cad_peca p where p.id = c.peca_id),
    'unidades', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'codigo', u.codigo, 'estado', u.estado,
                   'numero_curto', e.numero_curto, 'etiqueta_estado', e.estado, 'qtd_impressoes', e.qtd_impressoes) order by u.codigo)
                 from compra.rel_captura_unidade r join catalogo.cad_unidade u on u.id = r.unidade_id
                 left join impressao.mov_etiqueta e on e.unidade_id = u.id
                where r.captura_id = c.id), '[]'::jsonb))
    from compra.mov_recebimento_captura c where c.id = p_id
$function$;

-- fornecedores (parceiros com papel fornecedor)
create or replace function api.recebimento_fornecedores(p_empresa uuid, p_busca text default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  return coalesce((select jsonb_agg(x order by x->>'nome') from (
    select jsonb_build_object('id', p.id, 'nome', p.nome, 'tem_cfg', (f.parceiro_id is not null),
             'marca_padrao', f.marca_padrao, 'cenario_padrao', f.cenario_padrao) x
      from crm.cad_parceiro p
      join crm.rel_parceiro_papel rp on rp.parceiro_id = p.id and rp.papel = 'fornecedor'
      left join compra.cfg_fornecedor f on f.empresa_id = p.empresa_id and f.parceiro_id = p.id
     where p.empresa_id = p_empresa and p.ativo
       and (p_busca is null or p.nome ilike '%' || p_busca || '%')
     limit 100) s), '[]'::jsonb);
end $function$;

-- configuração de recebimento do fornecedor
create or replace function api.fornecedor_recebimento_obter(p_empresa uuid, p_parceiro uuid)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare r jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select to_jsonb(f) into r from compra.cfg_fornecedor f where f.empresa_id = p_empresa and f.parceiro_id = p_parceiro;
  return coalesce(r, jsonb_build_object('parceiro_id', p_parceiro, 'busca_por', 'modelo', 'regra_preco', 'margem',
                    'exibir_preco_original', true, 'cenario_padrao', 'xml', 'novo', true));
end $function$;

create or replace function api.fornecedor_recebimento_salvar(p_empresa uuid, p_parceiro uuid, p_dados jsonb)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade']);
  if not exists (select 1 from crm.cad_parceiro where id = p_parceiro and empresa_id = p_empresa) then
    raise exception 'fornecedor não encontrado' using errcode = 'P0002'; end if;
  insert into crm.rel_parceiro_papel (parceiro_id, empresa_id, papel) values (p_parceiro, p_empresa, 'fornecedor') on conflict do nothing;
  insert into compra.cfg_fornecedor as f (empresa_id, parceiro_id, marca_padrao, site_url, plataforma, busca_por, padrao_etiqueta,
      planilha_colunas, regra_preco, pct_desconto_original, exibir_preco_original, cenario_padrao, atualizado_em, atualizado_por)
  values (p_empresa, p_parceiro, nullif(btrim(p_dados->>'marca_padrao'), ''), nullif(btrim(p_dados->>'site_url'), ''),
      nullif(p_dados->>'plataforma', ''), coalesce(nullif(p_dados->>'busca_por', ''), 'modelo'), nullif(btrim(p_dados->>'padrao_etiqueta'), ''),
      p_dados->'planilha_colunas', coalesce(nullif(p_dados->>'regra_preco', ''), 'margem'), nullif(p_dados->>'pct_desconto_original', '')::numeric,
      coalesce((p_dados->>'exibir_preco_original')::boolean, true), coalesce(nullif(p_dados->>'cenario_padrao', ''), 'xml'), now(), (select auth.uid())::text)
  on conflict (empresa_id, parceiro_id) do update set
      marca_padrao = excluded.marca_padrao, site_url = excluded.site_url, plataforma = excluded.plataforma, busca_por = excluded.busca_por,
      padrao_etiqueta = excluded.padrao_etiqueta, planilha_colunas = coalesce(excluded.planilha_colunas, f.planilha_colunas),
      regra_preco = excluded.regra_preco, pct_desconto_original = excluded.pct_desconto_original,
      exibir_preco_original = excluded.exibir_preco_original, cenario_padrao = excluded.cenario_padrao,
      atualizado_em = now(), atualizado_por = excluded.atualizado_por;
  return api.fornecedor_recebimento_obter(p_empresa, p_parceiro);
end $function$;

-- importa a planilha auxiliar do fornecedor (o front lê o arquivo e manda as linhas já mapeadas)
create or replace function api.fornecedor_catalogo_importar(p_empresa uuid, p_parceiro uuid, p_linhas jsonb, p_substituir boolean default true)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade']);
  if jsonb_typeof(p_linhas) <> 'array' then raise exception 'linhas deve ser uma lista' using errcode = '22023'; end if;
  if jsonb_array_length(p_linhas) > 20000 then raise exception 'máximo de 20.000 linhas por importação' using errcode = '22023'; end if;
  perform api.fornecedor_recebimento_salvar(p_empresa, p_parceiro, coalesce(api.fornecedor_recebimento_obter(p_empresa, p_parceiro), '{}'::jsonb));
  if p_substituir then delete from compra.cad_catalogo_fornecedor where empresa_id = p_empresa and parceiro_id = p_parceiro; end if;
  insert into compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, referencia, codigo_barras, nome, cor, tamanho, preco, url)
  select p_empresa, p_parceiro, nullif(btrim(l->>'referencia'), ''), nullif(regexp_replace(coalesce(l->>'codigo_barras', ''), '\s', '', 'g'), ''),
         nullif(btrim(l->>'nome'), ''), nullif(btrim(l->>'cor'), ''), nullif(upper(btrim(l->>'tamanho')), ''),
         case when nullif(replace(l->>'preco', ',', '.'), '') ~ '^[0-9]+(\.[0-9]+)?$' and replace(l->>'preco', ',', '.')::numeric > 0
              then replace(l->>'preco', ',', '.')::numeric end,
         nullif(btrim(l->>'url'), '')
    from jsonb_array_elements(p_linhas) l
   where coalesce(nullif(btrim(l->>'referencia'), ''), nullif(btrim(l->>'codigo_barras'), '')) is not null;
  get diagnostics n = row_count;
  update compra.cfg_fornecedor set planilha_importada_em = now(),
         planilha_linhas = (select count(*) from compra.cad_catalogo_fornecedor where empresa_id = p_empresa and parceiro_id = p_parceiro)
   where empresa_id = p_empresa and parceiro_id = p_parceiro;
  return jsonb_build_object('importadas', n);
end $function$;

-- abre uma sessão de recebimento
create or replace function api.recebimento_abrir(p_empresa uuid, p_dados jsonb)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_forn uuid := nullif(p_dados->>'fornecedor_parceiro_id', '')::uuid; v_local uuid := nullif(p_dados->>'local_id', '')::uuid;
  v_nome text; v_cen text; v_lib boolean := coalesce((p_dados->>'liberar_venda_antes_conciliar')::boolean, false); v_id uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  if v_lib and not api.tem_papel(p_empresa, array['admin','gestor']) then
    raise exception 'só admin ou gestor pode liberar venda antes da conciliação' using errcode = '42501'; end if;
  if v_forn is not null then
    select nome into v_nome from crm.cad_parceiro where id = v_forn and empresa_id = p_empresa;
    if v_nome is null then raise exception 'fornecedor não encontrado' using errcode = 'P0002'; end if;
    select cenario_padrao into v_cen from compra.cfg_fornecedor where empresa_id = p_empresa and parceiro_id = v_forn;
  end if;
  v_cen := coalesce(nullif(p_dados->>'cenario', ''), v_cen, 'simbolica');
  if v_local is null then
    select id into v_local from catalogo.cad_local where empresa_id = p_empresa and ativo order by vendavel desc, nome limit 1;
  end if;
  if not exists (select 1 from catalogo.cad_local where id = v_local and empresa_id = p_empresa and ativo) then
    raise exception 'local não encontrado ou inativo' using errcode = 'P0002'; end if;
  insert into compra.mov_recebimento (empresa_id, fornecedor_parceiro_id, fornecedor_nome, cenario, local_id, entrada_id, qtd_caixas, observacao,
      liberar_venda_antes_conciliar, liberado_por, liberado_em, criado_por)
  values (p_empresa, v_forn, coalesce(v_nome, nullif(btrim(p_dados->>'fornecedor_nome'), '')), v_cen, v_local,
      nullif(p_dados->>'entrada_id', '')::uuid, nullif(p_dados->>'qtd_caixas', '')::int, nullif(btrim(p_dados->>'observacao'), ''),
      v_lib, case when v_lib then (select auth.uid())::text end, case when v_lib then now() end, (select auth.uid())::text)
  returning id into v_id;
  return api.recebimento_obter(p_empresa, v_id);
end $function$;

create or replace function api.recebimento_atualizar(p_empresa uuid, p_recebimento uuid, p_dados jsonb)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r compra.mov_recebimento; v_lib boolean;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  r := compra._rec_editavel(p_empresa, p_recebimento);
  v_lib := coalesce((p_dados->>'liberar_venda_antes_conciliar')::boolean, r.liberar_venda_antes_conciliar);
  if v_lib is distinct from r.liberar_venda_antes_conciliar and not api.tem_papel(p_empresa, array['admin','gestor']) then
    raise exception 'só admin ou gestor altera a liberação de venda' using errcode = '42501'; end if;
  update compra.mov_recebimento set
     fornecedor_parceiro_id = case when p_dados ? 'fornecedor_parceiro_id' then nullif(p_dados->>'fornecedor_parceiro_id', '')::uuid else fornecedor_parceiro_id end,
     fornecedor_nome = case when p_dados ? 'fornecedor_parceiro_id'
        then coalesce((select nome from crm.cad_parceiro where id = nullif(p_dados->>'fornecedor_parceiro_id', '')::uuid and empresa_id = p_empresa), fornecedor_nome)
        else fornecedor_nome end,
     cenario = coalesce(nullif(p_dados->>'cenario', ''), cenario),
     local_id = coalesce(nullif(p_dados->>'local_id', '')::uuid, local_id),
     entrada_id = case when p_dados ? 'entrada_id' then nullif(p_dados->>'entrada_id', '')::uuid else entrada_id end,
     qtd_caixas = case when p_dados ? 'qtd_caixas' then nullif(p_dados->>'qtd_caixas', '')::int else qtd_caixas end,
     observacao = case when p_dados ? 'observacao' then nullif(btrim(p_dados->>'observacao'), '') else observacao end,
     liberar_venda_antes_conciliar = v_lib,
     liberado_por = case when v_lib and not r.liberar_venda_antes_conciliar then (select auth.uid())::text when not v_lib then null else liberado_por end,
     liberado_em = case when v_lib and not r.liberar_venda_antes_conciliar then now() when not v_lib then null else liberado_em end,
     atualizado_em = now()
   where id = p_recebimento;
  return api.recebimento_obter(p_empresa, p_recebimento);
end $function$;

create or replace function api.recebimento_listar(p_empresa uuid, p_status text default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'numero', r.numero, 'fornecedor_nome', r.fornecedor_nome, 'cenario', r.cenario,
        'status', r.status, 'criado_em', r.criado_em, 'qtd_caixas', r.qtd_caixas, 'liberar_venda_antes_conciliar', r.liberar_venda_antes_conciliar,
        'entrada_id', r.entrada_id,
        'pecas', coalesce((select sum(c.qtd) from compra.mov_recebimento_captura c where c.recebimento_id = r.id and c.status <> 'descartada'), 0),
        'etiquetadas', coalesce((select sum(c.qtd) from compra.mov_recebimento_captura c where c.recebimento_id = r.id and c.status in ('etiquetada','conciliada')), 0),
        'pendentes', (select count(*) from compra.mov_recebimento_captura c where c.recebimento_id = r.id and c.status in ('capturada','revisada')))
      order by r.criado_em desc)
    from compra.mov_recebimento r
   where r.empresa_id = p_empresa and (p_status is null or r.status = p_status)), '[]'::jsonb);
end $function$;

create or replace function api.recebimento_obter(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare r jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select to_jsonb(x) || jsonb_build_object(
      'local_nome', (select l.nome from catalogo.cad_local l where l.id = x.local_id),
      'entrada_numero', (select e.numero from compra.mov_entrada e where e.id = x.entrada_id),
      'fornecedor_cfg', (select to_jsonb(f) from compra.cfg_fornecedor f where f.empresa_id = x.empresa_id and f.parceiro_id = x.fornecedor_parceiro_id),
      'pode_liberar', api.tem_papel(p_empresa, array['admin','gestor']),
      'capturas', coalesce((select jsonb_agg(compra._captura_json(c.id) order by c.seq desc)
                    from compra.mov_recebimento_captura c where c.recebimento_id = x.id), '[]'::jsonb))
    into r from compra.mov_recebimento x where x.id = p_recebimento and x.empresa_id = p_empresa;
  if r is null then raise exception 'recebimento não encontrado' using errcode = 'P0002'; end if;
  return r;
end $function$;

-- preço sugerido: pela margem sobre o custo e/ou por desconto sobre o preço original (regra do fornecedor)
create or replace function api.recebimento_preco_sugerido(p_empresa uuid, p_recebimento uuid, p_custo numeric, p_preco_original numeric, p_grupo uuid default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare cfg compra.cfg_entrada; f compra.cfg_fornecedor; r compra.mov_recebimento; v_custo numeric; v_orig numeric; v_sug numeric; v_margem numeric; v_p numeric;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into cfg from compra.cfg_entrada where empresa_id = p_empresa;
  select * into r from compra.mov_recebimento where id = p_recebimento and empresa_id = p_empresa;
  select * into f from compra.cfg_fornecedor where empresa_id = p_empresa and parceiro_id = r.fornecedor_parceiro_id;
  v_margem := coalesce((select g.margem_alvo from catalogo.cad_grupo_produto g where g.id = p_grupo and g.empresa_id = p_empresa), cfg.margem_alvo);
  if p_custo is not null and p_custo > 0 then
    v_custo := compra._preco(p_custo * (1 + coalesce(cfg.pct_custo_fixo, 0) / 100), v_margem, cfg.pct_imposto_venda, cfg.pct_taxa_pagamento, cfg.final_preco);
  end if;
  if p_preco_original is not null and p_preco_original > 0 and f.pct_desconto_original is not null then
    v_p := p_preco_original * (1 - f.pct_desconto_original / 100);
    v_orig := case when cfg.final_preco is null then round(v_p, 2)
                   else (case when floor(v_p) + cfg.final_preco < v_p then floor(v_p) + 1 + cfg.final_preco else floor(v_p) + cfg.final_preco end) end;
  end if;
  v_sug := case when coalesce(f.regra_preco, 'margem') = 'desconto_original' then coalesce(v_orig, v_custo) else coalesce(v_custo, v_orig) end;
  return jsonb_build_object('pela_margem', v_custo, 'pelo_original', v_orig, 'sugerido', v_sug, 'regra', coalesce(f.regra_preco, 'margem'),
    'margem_pct', v_margem, 'pct_desconto_original', f.pct_desconto_original);
end $function$;

-- sugestão por código de barras / referência, em cascata: base própria -> captura anterior -> planilha do fornecedor
create or replace function api.recebimento_sugerir(p_empresa uuid, p_recebimento uuid, p_codigo text default null, p_referencia text default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare r compra.mov_recebimento; f compra.cfg_fornecedor; v_cod text := nullif(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'), '');
  v_ref text := nullif(btrim(p_referencia), ''); s jsonb; t record;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into r from compra.mov_recebimento where id = p_recebimento and empresa_id = p_empresa;
  if not found then raise exception 'recebimento não encontrado' using errcode = 'P0002'; end if;
  select * into f from compra.cfg_fornecedor where empresa_id = p_empresa and parceiro_id = r.fornecedor_parceiro_id;

  -- 1) base própria de códigos
  if v_cod is not null then
    select jsonb_build_object('origem', 'base', 'peca_id', p.id, 'variacao_id', va.id, 'peca_codigo', p.codigo, 'nome', p.nome, 'marca', p.marca,
             'grupo_id', p.grupo_id, 'tipo_grade_id', p.tipo_grade_id, 'tamanho', va.tamanho,
             'cor', coalesce(va.atributos->>'cor', p.atributos->>'cor'), 'atributos', coalesce(p.atributos, '{}'::jsonb) || coalesce(va.atributos, '{}'::jsonb),
             'condicao', p.condicao, 'referencia_fabricante', coalesce(cb.referencia_fabricante, p.referencia_fabricante),
             'preco_original', va.preco_original, 'preco_original_fonte', va.preco_original_fonte,
             'preco_venda', coalesce(va.preco_tabela, p.preco_tabela), 'custo_unit', p.custo, 'exibir_preco_original', p.exibir_preco_original)
      into s
      from catalogo.cad_codigo_barras cb join catalogo.cad_variacao va on va.id = cb.variacao_id join catalogo.cad_peca p on p.id = va.peca_id
     where cb.empresa_id = p_empresa and cb.codigo = v_cod;
    -- 2) captura anterior com o mesmo código (ainda não etiquetada)
    if s is null then
      select jsonb_build_object('origem', 'captura_anterior', 'nome', c.nome, 'marca', c.marca, 'grupo_id', c.grupo_id, 'tipo_grade_id', c.tipo_grade_id,
               'tamanho', c.tamanho, 'cor', c.cor, 'atributos', c.atributos, 'condicao', c.condicao, 'referencia_fabricante', c.referencia_fabricante,
               'preco_original', c.preco_original, 'preco_original_fonte', c.preco_original_fonte, 'preco_original_url', c.preco_original_url,
               'preco_venda', c.preco_venda, 'custo_unit', c.custo_unit, 'exibir_preco_original', c.exibir_preco_original)
        into s
        from compra.mov_recebimento_captura c
       where c.empresa_id = p_empresa and c.codigo_barras = v_cod and c.status <> 'descartada'
       order by c.criado_em desc limit 1;
    end if;
  end if;
  -- 3) planilha auxiliar do fornecedor (por código e depois por referência)
  if s is null and r.fornecedor_parceiro_id is not null and (v_cod is not null or v_ref is not null) then
    select jsonb_build_object('origem', 'planilha', 'nome', k.nome, 'cor', k.cor, 'tamanho', k.tamanho, 'referencia_fabricante', k.referencia,
             'preco_original', k.preco, 'preco_original_fonte', case when k.preco is not null then 'planilha' end, 'preco_original_url', k.url)
      into s
      from compra.cad_catalogo_fornecedor k
     where k.empresa_id = p_empresa and k.parceiro_id = r.fornecedor_parceiro_id
       and ((v_cod is not null and k.codigo_barras = v_cod) or (v_ref is not null and k.referencia = v_ref))
     order by (k.codigo_barras = v_cod) desc nulls last, k.importado_em desc limit 1;
  end if;
  -- classificação por texto (grupo, cor, características) quando há nome mas falta grupo
  if s is not null and s->>'nome' is not null and s->>'grupo_id' is null then
    select * into t from compra._sugerir_texto(p_empresa, s->>'nome');
    s := s || jsonb_strip_nulls(jsonb_build_object('grupo_id', t.grupo_id, 'marca', coalesce(s->>'marca', t.marca), 'cor', coalesce(s->>'cor', t.cor),
                 'atributos', coalesce(s->'atributos', '{}'::jsonb) || coalesce(t.caracteristicas, '{}'::jsonb)));
  end if;
  s := coalesce(s, jsonb_build_object('origem', 'nenhuma'));
  return s || jsonb_build_object('encontrado', (s->>'origem') <> 'nenhuma',
     'marca', coalesce(s->>'marca', f.marca_padrao, r.fornecedor_nome),
     'exibir_preco_original', coalesce((s->>'exibir_preco_original')::boolean, f.exibir_preco_original, true),
     'site_url', f.site_url, 'busca_por', f.busca_por);
end $function$;

-- classifica um texto livre (ex.: "CAMISA / TARSILA") pelas regras do catálogo
create or replace function api.recebimento_classificar_texto(p_empresa uuid, p_texto text)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare t record;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into t from compra._sugerir_texto(p_empresa, p_texto);
  return jsonb_build_object('grupo_id', t.grupo_id, 'grupo_nome', (select g.caminho_nome from catalogo.cad_grupo_produto g where g.id = t.grupo_id),
    'marca', t.marca, 'cor', t.cor, 'caracteristicas', coalesce(t.caracteristicas, '{}'::jsonb));
end $function$;

-- grava (cria ou edita) uma captura
create or replace function api.recebimento_salvar_captura(p_empresa uuid, p_recebimento uuid, p_captura uuid, p_dados jsonb)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r compra.mov_recebimento; c compra.mov_recebimento_captura; v_id uuid := p_captura; v_seq int; d jsonb := coalesce(p_dados, '{}'::jsonb);
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  r := compra._rec_editavel(p_empresa, p_recebimento);
  if v_id is null then
    select coalesce(max(seq), 0) + 1 into v_seq from compra.mov_recebimento_captura where recebimento_id = p_recebimento;
    insert into compra.mov_recebimento_captura (empresa_id, recebimento_id, seq, criado_por) values (p_empresa, p_recebimento, v_seq, (select auth.uid())::text)
    returning id into v_id;
  end if;
  select * into c from compra.mov_recebimento_captura where id = v_id and recebimento_id = p_recebimento for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  if c.status not in ('capturada','revisada') then raise exception 'captura %: não pode ser alterada', c.status using errcode = '55000'; end if;
  update compra.mov_recebimento_captura set
    codigo_barras = case when d ? 'codigo_barras' then nullif(regexp_replace(coalesce(d->>'codigo_barras', ''), '\s', '', 'g'), '') else codigo_barras end,
    tipo_codigo = case when d ? 'tipo_codigo' then nullif(d->>'tipo_codigo', '') else tipo_codigo end,
    fotos = coalesce(d->'fotos', fotos),
    leitura = coalesce(d->'leitura', leitura),
    referencia_fabricante = case when d ? 'referencia_fabricante' then nullif(btrim(d->>'referencia_fabricante'), '') else referencia_fabricante end,
    nome = case when d ? 'nome' then nullif(btrim(d->>'nome'), '') else nome end,
    marca = case when d ? 'marca' then nullif(btrim(d->>'marca'), '') else marca end,
    grupo_id = case when d ? 'grupo_id' then nullif(d->>'grupo_id', '')::uuid else grupo_id end,
    tipo_grade_id = case when d ? 'tipo_grade_id' then nullif(d->>'tipo_grade_id', '')::uuid else tipo_grade_id end,
    tamanho = case when d ? 'tamanho' then nullif(upper(regexp_replace(coalesce(d->>'tamanho', ''), '\s+', '', 'g')), '') else tamanho end,
    cor = case when d ? 'cor' then nullif(btrim(d->>'cor'), '') else cor end,
    atributos = coalesce(d->'atributos', atributos),
    condicao = coalesce(nullif(d->>'condicao', ''), condicao),
    qtd = coalesce(nullif(d->>'qtd', '')::int, qtd),
    preco_original = case when d ? 'preco_original' then nullif(d->>'preco_original', '')::numeric else preco_original end,
    preco_original_fonte = case when d ? 'preco_original_fonte' then nullif(d->>'preco_original_fonte', '')
                                when d ? 'preco_original' and nullif(d->>'preco_original', '') is not null and preco_original_fonte is null then 'manual'
                                else preco_original_fonte end,
    preco_original_url = case when d ? 'preco_original_url' then nullif(btrim(d->>'preco_original_url'), '') else preco_original_url end,
    custo_unit = case when d ? 'custo_unit' then nullif(d->>'custo_unit', '')::numeric else custo_unit end,
    custo_provisorio = coalesce((d->>'custo_provisorio')::boolean, custo_provisorio),
    preco_venda = case when d ? 'preco_venda' then nullif(d->>'preco_venda', '')::numeric else preco_venda end,
    exibir_preco_original = coalesce((d->>'exibir_preco_original')::boolean, exibir_preco_original),
    origem_sugestao = coalesce(nullif(d->>'origem_sugestao', ''), origem_sugestao),
    peca_id = case when d ? 'peca_id' then nullif(d->>'peca_id', '')::uuid else peca_id end,
    variacao_id = case when d ? 'variacao_id' then nullif(d->>'variacao_id', '')::uuid else variacao_id end,
    atualizado_em = now()
   where id = v_id;
  -- revisada = tudo que a etiqueta precisa está preenchido
  update compra.mov_recebimento_captura set status = case
      when nome is not null and grupo_id is not null and tamanho is not null and preco_venda is not null and custo_unit is not null then 'revisada'
      else 'capturada' end
   where id = v_id;
  update compra.mov_recebimento set atualizado_em = now() where id = p_recebimento;
  return compra._captura_json(v_id);
end $function$;

-- cria peça/variação (se preciso) e as unidades da captura, prontas para imprimir a etiqueta
create or replace function api.recebimento_etiquetar(p_empresa uuid, p_captura uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c compra.mov_recebimento_captura; r compra.mov_recebimento; v_peca uuid; v_var uuid; v_cod text; v_vcod text; v_tam text; v_cat text; v_marca text;
  v_seq int; i int; v_uid uuid; v_estado text; v_ids uuid[] := '{}'; v_attr jsonb; v_cb_var uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into c from compra.mov_recebimento_captura where id = p_captura and empresa_id = p_empresa for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  if c.status = 'etiquetada' then
    return compra._captura_json(c.id) || jsonb_build_object('ja_etiquetada', true);
  end if;
  if c.status <> 'revisada' then
    raise exception 'preencha nome, grupo, tamanho, custo e preço de venda antes de gerar a etiqueta' using errcode = '22023'; end if;
  r := compra._rec_editavel(p_empresa, c.recebimento_id);
  v_tam := upper(regexp_replace(btrim(c.tamanho), '\s+', '', 'g'));
  if v_tam !~ '^[A-Z0-9]{1,8}$' then raise exception 'tamanho inválido (%)', c.tamanho using errcode = '22023'; end if;
  v_attr := coalesce(c.atributos, '{}'::jsonb) || case when c.cor is not null then jsonb_build_object('cor', c.cor) else '{}'::jsonb end;

  -- peça existente: pela variação/peça sugerida ou pelo código de barras já conhecido
  if c.codigo_barras is not null then
    select variacao_id into v_cb_var from catalogo.cad_codigo_barras where empresa_id = p_empresa and codigo = c.codigo_barras;
  end if;
  v_var := coalesce(c.variacao_id, v_cb_var);
  if v_var is not null then
    select va.peca_id into v_peca from catalogo.cad_variacao va where va.id = v_var and va.empresa_id = p_empresa;
    if not exists (select 1 from catalogo.cad_variacao where id = v_var and tamanho = v_tam) then v_var := null; end if;
  end if;
  v_peca := coalesce(c.peca_id, v_peca);
  if v_peca is not null and not exists (select 1 from catalogo.cad_peca where id = v_peca and empresa_id = p_empresa) then v_peca := null; end if;

  if v_peca is null then
    select g.nome into v_cat from catalogo.cad_grupo_produto g where g.id = c.grupo_id;
    v_marca := catalogo._achar_ou_criar_marca(p_empresa, coalesce(c.marca, r.fornecedor_nome));
    v_cod := compra._proximo_codigo(p_empresa);
    insert into catalogo.cad_peca (empresa_id, codigo, nome, categoria, marca, condicao, custo, preco_tabela, fotos, origem, tipo_grade_id, atributos, grupo_id,
                                   referencia_fabricante, url_fabricante, exibir_preco_original)
    values (p_empresa, v_cod, c.nome, v_cat, v_marca, c.condicao, c.custo_unit, c.preco_venda, '[]'::jsonb, coalesce(engine.origem_padrao(), 'producao'),
            c.tipo_grade_id, v_attr, c.grupo_id, c.referencia_fabricante, c.preco_original_url, c.exibir_preco_original)
    returning id into v_peca;
  else
    select codigo into v_cod from catalogo.cad_peca where id = v_peca;
    update catalogo.cad_peca set exibir_preco_original = c.exibir_preco_original,
           referencia_fabricante = coalesce(referencia_fabricante, c.referencia_fabricante),
           url_fabricante = coalesce(url_fabricante, c.preco_original_url), atualizado_em = now()
     where id = v_peca;
  end if;

  if v_var is null then
    select id into v_var from catalogo.cad_variacao where peca_id = v_peca and tamanho = v_tam;
  end if;
  if v_var is null then
    insert into catalogo.cad_variacao (empresa_id, peca_id, tamanho, codigo, preco_tabela, preco_original, preco_original_fonte, preco_original_em)
    values (p_empresa, v_peca, v_tam, v_cod || '-' || v_tam, c.preco_venda, c.preco_original, c.preco_original_fonte,
            case when c.preco_original is not null then now() end)
    returning id into v_var;
  else
    update catalogo.cad_variacao set preco_tabela = c.preco_venda,
           preco_original = coalesce(c.preco_original, preco_original),
           preco_original_fonte = case when c.preco_original is not null then c.preco_original_fonte else preco_original_fonte end,
           preco_original_em = case when c.preco_original is not null then now() else preco_original_em end
     where id = v_var;
  end if;
  select codigo into v_vcod from catalogo.cad_variacao where id = v_var;

  v_estado := case when r.liberar_venda_antes_conciliar then 'disponivel' else 'em_recebimento' end;
  perform set_config('app.motivo', 'Recebimento #' || r.numero, true);
  perform pg_advisory_xact_lock(hashtextextended('unidade:' || v_var::text, 0));
  select coalesce(max((regexp_match(u.codigo, '-(\d+)$'))[1]::int), 0) into v_seq from catalogo.cad_unidade u where u.variacao_id = v_var;
  for i in 1 .. c.qtd loop
    insert into catalogo.cad_unidade (empresa_id, variacao_id, codigo, local_id, estado, observacao, origem, custo)
    values (p_empresa, v_var, v_vcod || '-' || lpad((v_seq + i)::text, 3, '0'), r.local_id, v_estado,
            'Recebimento #' || r.numero || coalesce(' · ' || r.fornecedor_nome, ''), coalesce(engine.origem_padrao(), 'producao'), c.custo_unit)
    returning id into v_uid;
    insert into catalogo.mov_movimento_unidade (empresa_id, unidade_id, para_local_id, para_estado, ator, motivo)
    values (p_empresa, v_uid, r.local_id, v_estado, (select auth.uid())::text, 'Recebimento #' || r.numero);
    insert into compra.rel_captura_unidade (captura_id, unidade_id) values (c.id, v_uid);
    v_ids := v_ids || v_uid;
  end loop;

  if c.codigo_barras is not null then
    insert into catalogo.cad_codigo_barras (empresa_id, codigo, tipo, variacao_id, referencia_fabricante, fornecedor_parceiro_id, origem)
    values (p_empresa, c.codigo_barras, c.tipo_codigo, v_var, c.referencia_fabricante, r.fornecedor_parceiro_id, 'captura')
    on conflict (empresa_id, codigo) do update set variacao_id = excluded.variacao_id,
       referencia_fabricante = coalesce(excluded.referencia_fabricante, catalogo.cad_codigo_barras.referencia_fabricante),
       confirmado_em = now();
  end if;
  if r.fornecedor_parceiro_id is not null and c.referencia_fabricante is not null then
    insert into compra.rel_fornecedor_produto (empresa_id, fornecedor_parceiro_id, codigo_fornecedor, peca_id, atualizado_em)
    select p_empresa, r.fornecedor_parceiro_id, c.referencia_fabricante, v_peca, now()
     where not exists (select 1 from compra.rel_fornecedor_produto x where x.empresa_id = p_empresa
                         and x.fornecedor_parceiro_id = r.fornecedor_parceiro_id and x.codigo_fornecedor = c.referencia_fabricante);
  end if;

  update compra.mov_recebimento_captura set status = 'etiquetada', peca_id = v_peca, variacao_id = v_var, atualizado_em = now() where id = c.id;
  update compra.mov_recebimento set atualizado_em = now() where id = r.id;
  return compra._captura_json(c.id) || jsonb_build_object('unidade_ids', to_jsonb(v_ids));
end $function$;

create or replace function api.recebimento_descartar_captura(p_empresa uuid, p_captura uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c compra.mov_recebimento_captura;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into c from compra.mov_recebimento_captura where id = p_captura and empresa_id = p_empresa for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  perform compra._rec_editavel(p_empresa, c.recebimento_id);
  if c.status not in ('capturada','revisada') then raise exception 'captura já etiquetada: use estornar' using errcode = '55000'; end if;
  update compra.mov_recebimento_captura set status = 'descartada', atualizado_em = now() where id = c.id;
  return compra._captura_json(c.id);
end $function$;

-- estorna uma captura já etiquetada (erro de contagem): baixa as unidades ainda em recebimento e libera o código curto
create or replace function api.recebimento_estornar_captura(p_empresa uuid, p_captura uuid, p_motivo text)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c compra.mov_recebimento_captura; n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if p_motivo is null or length(btrim(p_motivo)) < 3 then raise exception 'informe o motivo do estorno' using errcode = '22023'; end if;
  select * into c from compra.mov_recebimento_captura where id = p_captura and empresa_id = p_empresa for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  perform compra._rec_editavel(p_empresa, c.recebimento_id);
  if c.status <> 'etiquetada' then raise exception 'só captura etiquetada pode ser estornada' using errcode = '55000'; end if;
  if exists (select 1 from compra.rel_captura_unidade x join catalogo.cad_unidade u on u.id = x.unidade_id
              where x.captura_id = c.id and u.estado not in ('em_recebimento','disponivel')) then
    raise exception 'há unidade reservada ou vendida nesta captura' using errcode = '55000'; end if;
  perform set_config('app.motivo', 'Estorno de recebimento: ' || btrim(p_motivo), true);
  perform set_config('app.ator', (select auth.uid())::text, true);
  update catalogo.cad_unidade u set estado = 'baixada', atualizado_em = now()
    from compra.rel_captura_unidade x where x.captura_id = c.id and x.unidade_id = u.id;
  get diagnostics n = row_count;
  update compra.mov_recebimento_captura set status = 'descartada', atualizado_em = now() where id = c.id;
  return compra._captura_json(c.id) || jsonb_build_object('unidades_baixadas', n);
end $function$;

-- alçada: admin/gestor libera para venda as unidades ainda em recebimento
create or replace function api.recebimento_liberar_venda(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r compra.mov_recebimento; n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  select * into r from compra.mov_recebimento where id = p_recebimento and empresa_id = p_empresa for update;
  if not found then raise exception 'recebimento não encontrado' using errcode = 'P0002'; end if;
  if r.status = 'cancelada' then raise exception 'recebimento cancelado' using errcode = '55000'; end if;
  perform set_config('app.motivo', 'Liberação de venda · Recebimento #' || r.numero, true);
  perform set_config('app.ator', (select auth.uid())::text, true);
  update catalogo.cad_unidade u set estado = 'disponivel', atualizado_em = now()
    from compra.rel_captura_unidade x join compra.mov_recebimento_captura c on c.id = x.captura_id
   where c.recebimento_id = r.id and x.unidade_id = u.id and u.estado = 'em_recebimento';
  get diagnostics n = row_count;
  update compra.mov_recebimento set liberar_venda_antes_conciliar = true, liberado_por = (select auth.uid())::text, liberado_em = now(), atualizado_em = now()
   where id = r.id;
  return jsonb_build_object('unidades_liberadas', n);
end $function$;

create or replace function api.recebimento_finalizar(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r compra.mov_recebimento; n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  r := compra._rec_editavel(p_empresa, p_recebimento);
  select count(*) into n from compra.mov_recebimento_captura where recebimento_id = r.id and status in ('capturada','revisada');
  if n > 0 then raise exception 'há % captura(s) sem etiqueta: etiquete ou descarte antes de finalizar', n using errcode = '22023'; end if;
  update compra.mov_recebimento set status = 'capturada', atualizado_em = now() where id = r.id;
  return api.recebimento_obter(p_empresa, r.id);
end $function$;

create or replace function api.recebimento_reabrir(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  update compra.mov_recebimento set status = 'aberta', atualizado_em = now() where id = p_recebimento and empresa_id = p_empresa and status = 'capturada';
  if not found then raise exception 'só recebimento finalizado (capturado) pode ser reaberto' using errcode = '55000'; end if;
  return api.recebimento_obter(p_empresa, p_recebimento);
end $function$;

create or replace function api.recebimento_cancelar(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare r compra.mov_recebimento;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  r := compra._rec_editavel(p_empresa, p_recebimento);
  if exists (select 1 from compra.mov_recebimento_captura where recebimento_id = r.id and status = 'etiquetada') then
    raise exception 'há capturas etiquetadas: estorne-as antes de cancelar' using errcode = '55000'; end if;
  update compra.mov_recebimento set status = 'cancelada', atualizado_em = now() where id = r.id;
  return jsonb_build_object('ok', true);
end $function$;

-- prévia da etiqueta passa a devolver o preço original (para o "de/por")
create or replace function api.etiqueta_previa(p_empresa uuid, p_unidade uuid)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare r jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  select jsonb_build_object('descricao', p.nome, 'grade', va.tamanho, 'preco', coalesce(va.preco_tabela, p.preco_tabela), 'numero_curto', et.numero_curto,
           'codigo_unidade', u.codigo, 'codigo_produto', p.codigo, 'codigo_variacao', va.codigo, 'marca', p.marca, 'categoria', p.categoria,
           'preco_original', case when p.exibir_preco_original and va.preco_original > coalesce(va.preco_tabela, p.preco_tabela) then va.preco_original end,
           'estado', u.estado)
    into r
    from catalogo.cad_unidade u join catalogo.cad_variacao va on va.id = u.variacao_id join catalogo.cad_peca p on p.id = va.peca_id
    left join impressao.mov_etiqueta et on et.unidade_id = u.id and et.estado <> 'encerrada'
   where u.id = p_unidade and u.empresa_id = p_empresa;
  if r is null then raise exception 'unidade não encontrada' using errcode = 'P0002'; end if;
  return r;
end $function$;

do $$
declare f text;
begin
  foreach f in array array[
    'api.recebimento_fornecedores(uuid,text)', 'api.fornecedor_recebimento_obter(uuid,uuid)', 'api.fornecedor_recebimento_salvar(uuid,uuid,jsonb)',
    'api.fornecedor_catalogo_importar(uuid,uuid,jsonb,boolean)', 'api.recebimento_abrir(uuid,jsonb)', 'api.recebimento_atualizar(uuid,uuid,jsonb)',
    'api.recebimento_listar(uuid,text)', 'api.recebimento_obter(uuid,uuid)', 'api.recebimento_preco_sugerido(uuid,uuid,numeric,numeric,uuid)',
    'api.recebimento_sugerir(uuid,uuid,text,text)', 'api.recebimento_classificar_texto(uuid,text)', 'api.recebimento_salvar_captura(uuid,uuid,uuid,jsonb)',
    'api.recebimento_etiquetar(uuid,uuid)', 'api.recebimento_descartar_captura(uuid,uuid)', 'api.recebimento_estornar_captura(uuid,uuid,text)',
    'api.recebimento_liberar_venda(uuid,uuid)', 'api.recebimento_finalizar(uuid,uuid)', 'api.recebimento_reabrir(uuid,uuid)',
    'api.recebimento_cancelar(uuid,uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  revoke all on function compra._rec_editavel(uuid,uuid) from public;
  revoke all on function compra._captura_json(uuid) from public;
end $$;
;
