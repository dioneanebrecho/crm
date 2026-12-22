-- Enriquecimento do cadastro pelo site ou pela planilha do fornecedor (pedido do Dione, 22/12).
-- A etiqueta física basta para cadastrar; o site ou a planilha completam a ficha (descrição, referência, link, grade e fotos)
-- para apoiar a publicação das peças. Sem sobrescrever o que a peça já tem, salvo quando a pessoa escolhe trocar.
--
-- 1) compra.mov_recebimento_captura.descricao
-- 2) compra.cad_catalogo_fornecedor.descricao e .fotos (jsonb com lista de URLs); importação aceita as duas colunas
-- 3) api.recebimento_salvar_captura aceita descricao
-- 4) api.recebimento_etiquetar grava na peça descricao e fotos de produto da captura (só preenche vazio) e liga o EAN do site
--    (leitura->>'ean_site') à variação em catalogo.cad_codigo_barras
-- 5) api.fornecedor_catalogo_buscar: busca na planilha por código, referência ou nome, no formato dos resultados do site
-- 6) api.peca_dados_fornecedor (leitura) e api.peca_enriquecer (aplica na peça e nas variações)
-- 7) storage: quem trabalha no recebimento grava fotos de produto em pecas-fotos/<empresa>/rec/<recebimento>/...
-- Teste separado em sql/testes/107_testes_enriquecer_cadastro.sql (termina em raise exception 'TESTE_OK'; tudo revertido).

-- ---------------------------------------------------------------- 1 e 2: colunas
alter table compra.mov_recebimento_captura add column if not exists descricao text;
alter table compra.cad_catalogo_fornecedor
  add column if not exists descricao text,
  add column if not exists fotos jsonb not null default '[]'::jsonb;
alter table compra.cad_catalogo_fornecedor drop constraint if exists cad_catalogo_fornecedor_fotos_check;
alter table compra.cad_catalogo_fornecedor add constraint cad_catalogo_fornecedor_fotos_check check (jsonb_typeof(fotos) = 'array');
create index if not exists cad_catalogo_fornecedor_cb on compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, codigo_barras);
create index if not exists cad_catalogo_fornecedor_ref on compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, lower(referencia));

-- ---------------------------------------------------------------- 2: importação da planilha com descrição e fotos
-- fotos: lista JSON de URLs, ou texto com URLs separadas por vírgula, ponto e vírgula, quebra de linha ou espaço; só https.
create or replace function api.fornecedor_catalogo_importar(p_empresa uuid, p_parceiro uuid, p_linhas jsonb, p_substituir boolean default true)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade']);
  if jsonb_typeof(p_linhas) <> 'array' then raise exception 'linhas deve ser uma lista' using errcode = '22023'; end if;
  if jsonb_array_length(p_linhas) > 20000 then raise exception 'máximo de 20.000 linhas por importação' using errcode = '22023'; end if;
  perform api.fornecedor_recebimento_salvar(p_empresa, p_parceiro, coalesce(api.fornecedor_recebimento_obter(p_empresa, p_parceiro), '{}'::jsonb));
  if p_substituir then delete from compra.cad_catalogo_fornecedor where empresa_id = p_empresa and parceiro_id = p_parceiro; end if;
  insert into compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, referencia, codigo_barras, nome, cor, tamanho, preco, url, descricao, fotos)
  select p_empresa, p_parceiro, nullif(btrim(l->>'referencia'), ''), nullif(regexp_replace(coalesce(l->>'codigo_barras', ''), '\s', '', 'g'), ''),
         nullif(btrim(l->>'nome'), ''), nullif(btrim(l->>'cor'), ''), nullif(upper(btrim(l->>'tamanho')), ''),
         case when nullif(replace(l->>'preco', ',', '.'), '') ~ '^[0-9]+(\.[0-9]+)?$' and replace(l->>'preco', ',', '.')::numeric > 0
              then replace(l->>'preco', ',', '.')::numeric end,
         nullif(btrim(l->>'url'), ''),
         nullif(left(btrim(l->>'descricao'), 4000), ''),
         coalesce((select jsonb_agg(u order by o) from (
             select distinct on (u) u, o from (
               select btrim(x) u, o from jsonb_array_elements_text(case when jsonb_typeof(l->'fotos') = 'array' then l->'fotos' else '[]'::jsonb end) with ordinality a(x, o)
               union all
               select btrim(x), o from regexp_split_to_table(case when jsonb_typeof(l->'fotos') = 'string' then l->>'fotos' else '' end, '[,;\s]+') with ordinality b(x, o)
             ) t where u ~ '^https://[^\s]+$' order by u, o) f), '[]'::jsonb)
    from jsonb_array_elements(p_linhas) l
   where coalesce(nullif(btrim(l->>'referencia'), ''), nullif(btrim(l->>'codigo_barras'), '')) is not null;
  get diagnostics n = row_count;
  update compra.cfg_fornecedor set planilha_importada_em = now(),
         planilha_linhas = (select count(*) from compra.cad_catalogo_fornecedor where empresa_id = p_empresa and parceiro_id = p_parceiro)
   where empresa_id = p_empresa and parceiro_id = p_parceiro;
  return jsonb_build_object('importadas', n);
end $function$;

-- ---------------------------------------------------------------- 3: salvar captura com descrição (ajuste pontual da função atual)
do $do$
declare d text; antes text := $x$    nome = case when d ? 'nome' then nullif(btrim(d->>'nome'), '') else nome end,$x$;
begin
  d := pg_get_functiondef('api.recebimento_salvar_captura(uuid,uuid,uuid,jsonb)'::regprocedure);
  if d like '%descricao = case%' then return; end if;
  if position(antes in d) = 0 then raise exception 'recebimento_salvar_captura: trecho do nome não encontrado'; end if;
  d := replace(d, antes, antes || E'\n' || $x$    descricao = case when d ? 'descricao' then nullif(left(btrim(d->>'descricao'), 4000), '') else descricao end,$x$);
  execute d;
end $do$;

-- ---------------------------------------------------------------- 4: etiquetar grava descrição, fotos de produto e EAN do site
do $do$
declare d text; t text;
  a1 text := $x$v_inv boolean; v_adot int := 0; v_novas int; u record;
begin$x$;
  b1 text := $x$v_inv boolean; v_adot int := 0; v_novas int; u record; v_fotos jsonb; v_ean text;
begin$x$;
  a2 text := $x$  v_attr := coalesce(c.atributos, '{}'::jsonb) || case when c.cor is not null then jsonb_build_object('cor', c.cor) else '{}'::jsonb end;$x$;
  b2 text := $x$
  -- fotos de produto (do site, já copiadas para pecas-fotos): { path: url pública, catalogo: caminho no bucket } → formato de cad_peca.fotos
  v_fotos := coalesce((select jsonb_agg(jsonb_build_object('url', f->>'path', 'path', f->>'catalogo') order by o)
                         from jsonb_array_elements(case when jsonb_typeof(c.fotos) = 'array' then c.fotos else '[]'::jsonb end) with ordinality x(f, o)
                        where f->>'tipo' = 'site' and coalesce(f->>'catalogo', '') <> '' and f->>'path' ~ '^https://'), '[]'::jsonb);$x$;
  a3 text := $x$    insert into catalogo.cad_peca (empresa_id, codigo, nome, categoria, marca, condicao, custo, preco_tabela, fotos, origem, tipo_grade_id, atributos, grupo_id,
                                   referencia_fabricante, url_fabricante, exibir_preco_original)
    values (p_empresa, v_cod, c.nome, v_cat, v_marca, c.condicao, c.custo_unit, c.preco_venda, '[]'::jsonb, coalesce(engine.origem_padrao(), 'producao'),
            c.tipo_grade_id, v_attr, c.grupo_id, c.referencia_fabricante, c.preco_original_url, c.exibir_preco_original)$x$;
  b3 text := $x$    insert into catalogo.cad_peca (empresa_id, codigo, nome, categoria, marca, condicao, custo, preco_tabela, fotos, origem, tipo_grade_id, atributos, grupo_id,
                                   referencia_fabricante, url_fabricante, exibir_preco_original, descricao)
    values (p_empresa, v_cod, c.nome, v_cat, v_marca, c.condicao, c.custo_unit, c.preco_venda, v_fotos, coalesce(engine.origem_padrao(), 'producao'),
            c.tipo_grade_id, v_attr, c.grupo_id, c.referencia_fabricante, c.preco_original_url, c.exibir_preco_original, c.descricao)$x$;
  a4 text := $x$           grupo_id = coalesce(grupo_id, c.grupo_id),$x$;
  b4 text := $x$           grupo_id = coalesce(grupo_id, c.grupo_id),
           descricao = coalesce(nullif(btrim(descricao), ''), c.descricao),
           fotos = case when fotos is null or fotos = '[]'::jsonb then v_fotos else fotos end,$x$;
  a5 text := $x$  if r.fornecedor_parceiro_id is not null and c.referencia_fabricante is not null then$x$;
  b5 text := $x$  -- EAN publicado no site para o tamanho escolhido: fica ligado à variação (não toma um código já ligado a outra)
  v_ean := nullif(regexp_replace(coalesce(c.leitura->>'ean_site', ''), '\D', '', 'g'), '');
  if v_ean is not null and length(v_ean) between 8 and 14 and v_ean is distinct from c.codigo_barras then
    insert into catalogo.cad_codigo_barras (empresa_id, codigo, tipo, variacao_id, referencia_fabricante, fornecedor_parceiro_id, origem)
    values (p_empresa, v_ean, case length(v_ean) when 13 then 'ean_13' when 8 then 'ean_8' end, v_var, c.referencia_fabricante, r.fornecedor_parceiro_id, 'catalogo_fornecedor')
    on conflict (empresa_id, codigo) do nothing;
  end if;
  if r.fornecedor_parceiro_id is not null and c.referencia_fabricante is not null then$x$;
begin
  d := pg_get_functiondef('api.recebimento_etiquetar(uuid,uuid)'::regprocedure);
  if d like '%v_fotos jsonb%' then return; end if;
  foreach t in array array[a1, a2, a3, a4, a5] loop
    if position(t in d) = 0 then raise exception 'recebimento_etiquetar: trecho não encontrado: %', left(t, 60); end if;
  end loop;
  d := replace(d, a1, b1);
  d := replace(d, a2, a2 || b2);
  d := replace(d, a3, b3);
  d := replace(d, a4, b4);
  d := replace(d, a5, b5);
  execute d;
end $do$;

-- ---------------------------------------------------------------- 5: busca na planilha do fornecedor (formato dos resultados do site)
-- Procura por código de barras (exato), referência (exata ou começo) ou nome (todas as palavras, sem acento). Cada produto
-- (nome + referência) volta com a grade inteira, mesmo quando só uma linha bateu.
create or replace function api.fornecedor_catalogo_buscar(p_empresa uuid, p_parceiro uuid, p_texto text)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_t text := btrim(coalesce(p_texto, '')); v_q text; v_dig text; v_res jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  if length(v_t) < 2 then raise exception 'informe ao menos 2 letras ou o código' using errcode = '22023'; end if;
  v_q := lower(extensions.unaccent(v_t));
  v_dig := regexp_replace(v_t, '\D', '', 'g');
  with achadas as (
    select distinct coalesce(lower(c.nome), '') kn, coalesce(c.referencia, '') kr
      from compra.cad_catalogo_fornecedor c
     where c.empresa_id = p_empresa and c.parceiro_id = p_parceiro
       and ((length(v_dig) >= 8 and v_dig = v_t and c.codigo_barras = v_dig)
            or lower(c.referencia) = lower(v_t) or lower(c.referencia) like replace(replace(lower(v_t), '%', ''), '_', '\_') || '%'
            or not exists (select 1 from unnest(string_to_array(v_q, ' ')) w
                            where w <> '' and lower(extensions.unaccent(coalesce(c.nome, ''))) not like '%' || w || '%'))
     limit 40
  ), grupos as (
    select a.kn, a.kr, min(c.nome) nome, nullif(a.kr, '') referencia, max(c.url) url, max(c.preco) preco, max(c.descricao) descricao,
           jsonb_agg(jsonb_build_object('nome', concat_ws(' ', c.cor, c.tamanho), 'cor', c.cor, 'tamanho', c.tamanho, 'ean', c.codigo_barras,
                                        'preco', c.preco, 'disponivel', null::boolean) order by c.tamanho, c.cor) skus,
           coalesce(jsonb_agg(distinct to_jsonb(c.cor)) filter (where c.cor is not null), '[]'::jsonb) cores,
           coalesce(jsonb_agg(distinct to_jsonb(c.tamanho)) filter (where c.tamanho is not null), '[]'::jsonb) tamanhos,
           coalesce((select jsonb_agg(distinct f) from compra.cad_catalogo_fornecedor c2, jsonb_array_elements(c2.fotos) f
                      where c2.empresa_id = p_empresa and c2.parceiro_id = p_parceiro
                        and coalesce(lower(c2.nome), '') = a.kn and coalesce(c2.referencia, '') = a.kr), '[]'::jsonb) fotos
      from achadas a
      join compra.cad_catalogo_fornecedor c on c.empresa_id = p_empresa and c.parceiro_id = p_parceiro
                                           and coalesce(lower(c.nome), '') = a.kn and coalesce(c.referencia, '') = a.kr
     group by a.kn, a.kr
     order by min(c.nome) nulls last
     limit 8
  )
  select jsonb_build_object('termo', v_t, 'origem', 'planilha', 'candidatos', coalesce(jsonb_agg(jsonb_build_object(
           'origem', 'planilha', 'nome', coalesce(g.nome, g.referencia), 'url', coalesce(g.url, 'planilha:' || md5(g.kn || '|' || g.kr)),
           'preco', g.preco, 'preco_de', null::numeric, 'referencia', g.referencia, 'modelo', null::text,
           'cores', g.cores, 'tamanhos', g.tamanhos, 'skus', g.skus, 'fotos', g.fotos, 'disponivel', null::boolean,
           'descricao', g.descricao, 'caracteristicas', '[]'::jsonb, 'composicao', null::text)), '[]'::jsonb))
    into v_res from grupos g;
  return v_res;
end $function$;

-- ---------------------------------------------------------------- 6: dados da peça para enriquecer e aplicação
create or replace function api.peca_dados_fornecedor(p_empresa uuid, p_peca uuid)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_res jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  select jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nome', p.nome, 'marca', p.marca, 'descricao', p.descricao,
           'referencia_fabricante', p.referencia_fabricante, 'url_fabricante', p.url_fabricante, 'fotos', coalesce(p.fotos, '[]'::jsonb),
           'fornecedores', coalesce((select jsonb_agg(distinct jsonb_build_object('id', pa.id, 'nome', pa.nome))
               from crm.cad_parceiro pa
              where pa.empresa_id = p_empresa and pa.id in (
                    select r.fornecedor_parceiro_id from compra.rel_fornecedor_produto r where r.empresa_id = p_empresa and r.peca_id = p.id
                    union select cb.fornecedor_parceiro_id from catalogo.cad_codigo_barras cb join catalogo.cad_variacao v on v.id = cb.variacao_id
                           where cb.empresa_id = p_empresa and v.peca_id = p.id and cb.fornecedor_parceiro_id is not null)), '[]'::jsonb),
           'variacoes', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'tamanho', v.tamanho, 'preco_original', v.preco_original,
               'preco_original_fonte', v.preco_original_fonte,
               'eans', coalesce((select jsonb_agg(cb.codigo) from catalogo.cad_codigo_barras cb where cb.empresa_id = p_empresa and cb.variacao_id = v.id), '[]'::jsonb))
               order by v.tamanho) from catalogo.cad_variacao v where v.peca_id = p.id), '[]'::jsonb))
    into v_res from catalogo.cad_peca p where p.id = p_peca and p.empresa_id = p_empresa;
  if v_res is null then raise exception 'peça não encontrada' using errcode = 'P0002'; end if;
  return v_res;
end $function$;

-- p_dados: { descricao, referencia_fabricante, url_fabricante, fotos: [{url, path}], preco_original, preco_original_fonte,
--            variacoes: [{tamanho, preco_original, ean}], fornecedor_parceiro_id }
-- p_sobrescrever = false: só preenche o que está vazio. true: troca descrição, referência, link e preço original;
-- as fotos novas são acrescentadas ao fim (nenhuma foto existente é apagada).
create or replace function api.peca_enriquecer(p_empresa uuid, p_peca uuid, p_dados jsonb, p_sobrescrever boolean default false)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare p catalogo.cad_peca; d jsonb := coalesce(p_dados, '{}'::jsonb); v_mud text[] := '{}'; v_txt text; v_fotos jsonb; v_novas jsonb;
  v_fonte text; v_geral numeric; v_forn uuid; v_nvar int := 0; v_ncod int := 0; v record; v_preco numeric; v_ean text; n int;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if jsonb_typeof(d) <> 'object' then raise exception 'dados inválidos' using errcode = '22023'; end if;
  select * into p from catalogo.cad_peca where id = p_peca and empresa_id = p_empresa for update;
  if not found then raise exception 'peça não encontrada' using errcode = 'P0002'; end if;
  v_forn := nullif(d->>'fornecedor_parceiro_id', '')::uuid;
  if v_forn is not null and not exists (select 1 from crm.cad_parceiro where id = v_forn and empresa_id = p_empresa) then v_forn := null; end if;

  v_txt := nullif(left(btrim(d->>'descricao'), 4000), '');
  if v_txt is not null and (p_sobrescrever or nullif(btrim(p.descricao), '') is null) and v_txt is distinct from p.descricao then
    update catalogo.cad_peca set descricao = v_txt where id = p.id; v_mud := array_append(v_mud, 'descricao'); end if;
  v_txt := nullif(left(btrim(d->>'referencia_fabricante'), 80), '');
  if v_txt is not null and (p_sobrescrever or p.referencia_fabricante is null) and v_txt is distinct from p.referencia_fabricante then
    update catalogo.cad_peca set referencia_fabricante = v_txt where id = p.id; v_mud := array_append(v_mud, 'referencia_fabricante'); end if;
  v_txt := nullif(btrim(d->>'url_fabricante'), '');
  if v_txt is not null and v_txt ~ '^https?://[^\s]+$' and (p_sobrescrever or p.url_fabricante is null) and v_txt is distinct from p.url_fabricante then
    update catalogo.cad_peca set url_fabricante = v_txt where id = p.id; v_mud := array_append(v_mud, 'url_fabricante'); end if;

  -- fotos: só objetos com url https; acrescenta as que a peça ainda não tem (pela url)
  v_fotos := case when jsonb_typeof(p.fotos) = 'array' then p.fotos else '[]'::jsonb end;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('url', f->>'url', 'path', nullif(f->>'path', ''))) order by o), '[]'::jsonb) into v_novas
    from jsonb_array_elements(case when jsonb_typeof(d->'fotos') = 'array' then d->'fotos' else '[]'::jsonb end) with ordinality x(f, o)
   where jsonb_typeof(f) = 'object' and f->>'url' ~ '^https://[^\s]+$'
     and not exists (select 1 from jsonb_array_elements(v_fotos) e where e->>'url' = f->>'url');
  if jsonb_array_length(v_novas) > 0 and (p_sobrescrever or jsonb_array_length(v_fotos) = 0) then
    update catalogo.cad_peca set fotos = v_fotos || v_novas where id = p.id; v_mud := array_append(v_mud, 'fotos'); end if;

  -- preço original e EAN por tamanho
  v_fonte := case when d->>'preco_original_fonte' in ('etiqueta','planilha','site','manual') then d->>'preco_original_fonte' else 'site' end;
  v_geral := case when nullif(d->>'preco_original', '') ~ '^[0-9]+(\.[0-9]+)?$' then nullif((d->>'preco_original')::numeric, 0) end;
  for v in select va.id, va.tamanho, va.preco_original from catalogo.cad_variacao va where va.peca_id = p.id loop
    select case when nullif(x->>'preco_original', '') ~ '^[0-9]+(\.[0-9]+)?$' then nullif((x->>'preco_original')::numeric, 0) end,
           nullif(regexp_replace(coalesce(x->>'ean', ''), '\D', '', 'g'), '')
      into v_preco, v_ean
      from jsonb_array_elements(case when jsonb_typeof(d->'variacoes') = 'array' then d->'variacoes' else '[]'::jsonb end) x
     where upper(regexp_replace(coalesce(x->>'tamanho', ''), '\s+', '', 'g')) = upper(v.tamanho)
     limit 1;
    v_preco := coalesce(v_preco, v_geral);
    if v_preco is not null and (p_sobrescrever or v.preco_original is null) and v_preco is distinct from v.preco_original then
      update catalogo.cad_variacao set preco_original = v_preco, preco_original_fonte = v_fonte, preco_original_em = now() where id = v.id;
      v_nvar := v_nvar + 1;
    end if;
    if v_ean is not null and length(v_ean) between 8 and 14 then
      insert into catalogo.cad_codigo_barras (empresa_id, codigo, tipo, variacao_id, referencia_fabricante, fornecedor_parceiro_id, origem)
      values (p_empresa, v_ean, case length(v_ean) when 13 then 'ean_13' when 8 then 'ean_8' end, v.id,
              coalesce(nullif(btrim(d->>'referencia_fabricante'), ''), p.referencia_fabricante), v_forn, 'catalogo_fornecedor')
      on conflict (empresa_id, codigo) do nothing;
      get diagnostics n = row_count; v_ncod := v_ncod + n;
    end if;
    v_ean := null; v_preco := null;
  end loop;
  if v_nvar > 0 then v_mud := array_append(v_mud, 'preco_original'); end if;
  if v_ncod > 0 then v_mud := array_append(v_mud, 'codigos_barras'); end if;

  v_txt := coalesce(nullif(btrim(d->>'referencia_fabricante'), ''), p.referencia_fabricante);
  if v_forn is not null and v_txt is not null then
    insert into compra.rel_fornecedor_produto (empresa_id, fornecedor_parceiro_id, codigo_fornecedor, peca_id, atualizado_em)
    select p_empresa, v_forn, v_txt, p.id, now()
     where not exists (select 1 from compra.rel_fornecedor_produto x where x.empresa_id = p_empresa
                         and x.fornecedor_parceiro_id = v_forn and x.codigo_fornecedor = v_txt);
  end if;
  if cardinality(v_mud) > 0 then update catalogo.cad_peca set atualizado_em = now() where id = p.id; end if;
  return jsonb_build_object('alterados', to_jsonb(v_mud), 'variacoes_atualizadas', v_nvar, 'codigos_ligados', v_ncod);
end $function$;

revoke all on function api.fornecedor_catalogo_buscar(uuid,uuid,text) from public, anon;
grant execute on function api.fornecedor_catalogo_buscar(uuid,uuid,text) to authenticated;
revoke all on function api.peca_dados_fornecedor(uuid,uuid) from public, anon;
grant execute on function api.peca_dados_fornecedor(uuid,uuid) to authenticated;
revoke all on function api.peca_enriquecer(uuid,uuid,jsonb,boolean) from public, anon;
grant execute on function api.peca_enriquecer(uuid,uuid,jsonb,boolean) to authenticated;

-- ---------------------------------------------------------------- 7: fotos de produto do recebimento no bucket do catálogo
-- A política atual de pecas-fotos só deixa admin e gestor inserir. Quem trabalha no recebimento (rentabilidade, expedição)
-- também precisa gravar as fotos do site, só na pasta <empresa>/rec/... (a peça recebe as URLs ao etiquetar).
drop policy if exists pecas_fotos_inserir_recebimento on storage.objects;
create policy pecas_fotos_inserir_recebimento on storage.objects for insert to authenticated
  with check (bucket_id = 'pecas-fotos'
              and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
              and (storage.foldername(name))[2] = 'rec'
              and (select api.tem_papel(((storage.foldername(name))[1])::uuid, array['admin','gestor','rentabilidade','expedicao'])));

-- Teste: sql/testes/107_testes_enriquecer_cadastro.sql (rodar depois de aplicar; termina em TESTE_OK e reverte tudo).
