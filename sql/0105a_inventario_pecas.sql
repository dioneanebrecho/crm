-- Inventário de peças já existentes, reaproveitando o Recebimento (cenário 'inventario'). Aprovado pelo Dione em 22/12.
alter table compra.mov_recebimento drop constraint if exists mov_recebimento_cenario_check;
alter table compra.mov_recebimento add constraint mov_recebimento_cenario_check check (cenario in ('xml','simbolica','sem_nota','inventario'));

alter table catalogo.cad_unidade
  add column if not exists conferida_em timestamptz,
  add column if not exists conferida_recebimento_id uuid references compra.mov_recebimento(id);
create index if not exists cad_unidade_conferida_rec on catalogo.cad_unidade (conferida_recebimento_id) where conferida_recebimento_id is not null;

alter table compra.rel_captura_unidade add column if not exists adotada boolean not null default false;

create or replace function api.inventario_buscar(p_empresa uuid, p_texto text, p_recebimento uuid default null)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_t text := btrim(coalesce(p_texto, '')); v_u text := upper(btrim(coalesce(p_texto, ''))); v_un uuid; v_ids uuid[]; v_modo text;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  if length(v_t) < 2 then return jsonb_build_object('modo', 'vazio', 'itens', '[]'::jsonb); end if;
  v_un := venda._unidade_do_codigo(p_empresa, v_t);
  if v_un is not null then
    select array[u.variacao_id] into v_ids from catalogo.cad_unidade u where u.id = v_un; v_modo := 'unidade';
  end if;
  if v_ids is null then
    select array_agg(id) into v_ids from catalogo.cad_variacao where empresa_id = p_empresa and upper(codigo) = v_u;
    if v_ids is not null then v_modo := 'variacao'; end if;
  end if;
  if v_ids is null then
    select array_agg(variacao_id) into v_ids from catalogo.cad_codigo_barras where empresa_id = p_empresa and codigo = regexp_replace(v_t, '\s', '', 'g');
    if v_ids is not null then v_modo := 'codigo_barras'; end if;
  end if;
  if v_ids is null then
    select array_agg(v.id) into v_ids from catalogo.cad_variacao v join catalogo.cad_peca p on p.id = v.peca_id
     where p.empresa_id = p_empresa and (upper(p.codigo) = v_u or upper(p.referencia_fabricante) = v_u
            or p.id in (select peca_id from compra.rel_fornecedor_produto where empresa_id = p_empresa and upper(codigo_fornecedor) = v_u));
    if v_ids is not null then v_modo := 'peca'; end if;
  end if;
  if v_ids is null then
    select array_agg(id) into v_ids from (
      select v.id from catalogo.cad_variacao v join catalogo.cad_peca p on p.id = v.peca_id
       where p.empresa_id = p_empresa
         and catalogo.normalizar_texto(p.nome || ' ' || coalesce(p.marca, '')) like '%' || replace(catalogo.normalizar_texto(v_t), ' ', '%') || '%'
       order by p.nome, v.tamanho limit 40) s;
    v_modo := 'nome';
  end if;
  return jsonb_build_object('modo', coalesce(v_modo, 'nome'), 'itens', coalesce((
    select jsonb_agg(jsonb_build_object('peca_id', p.id, 'variacao_id', v.id, 'peca_codigo', p.codigo, 'variacao_codigo', v.codigo,
             'nome', p.nome, 'marca', p.marca, 'grupo_id', p.grupo_id,
             'grupo_nome', (select g.caminho_nome from catalogo.cad_grupo_produto g where g.id = p.grupo_id),
             'tipo_grade_id', p.tipo_grade_id, 'tamanho', v.tamanho, 'cor', coalesce(v.atributos->>'cor', p.atributos->>'cor'),
             'condicao', p.condicao, 'referencia_fabricante', p.referencia_fabricante,
             'preco_venda', coalesce(v.preco_tabela, p.preco_tabela), 'preco_original', v.preco_original, 'custo_unit', p.custo,
             'exibir_preco_original', p.exibir_preco_original, 'fotos', coalesce(p.fotos, '[]'::jsonb),
             'unidades_disponiveis', (select count(*) from catalogo.cad_unidade u where u.variacao_id = v.id and u.estado = 'disponivel'),
             'conferidas_nesta', (select count(*) from catalogo.cad_unidade u where u.variacao_id = v.id and p_recebimento is not null and u.conferida_recebimento_id = p_recebimento))
           order by p.nome, v.tamanho)
      from catalogo.cad_variacao v join catalogo.cad_peca p on p.id = v.peca_id
     where v.id = any (v_ids)), '[]'::jsonb));
end $function$;

create or replace function compra._captura_status(c compra.mov_recebimento_captura, p_cenario text)
 returns text language sql immutable set search_path to '' as $function$
  select case when c.nome is not null and c.tamanho is not null and c.preco_venda is not null
               and (c.grupo_id is not null or c.peca_id is not null or c.variacao_id is not null)
               and (c.custo_unit is not null or p_cenario = 'inventario')
         then 'revisada' else 'capturada' end
$function$;

do $do$
declare d text;
begin
  d := pg_get_functiondef('api.recebimento_salvar_captura(uuid,uuid,uuid,jsonb)'::regprocedure);
  d := replace(d, $x$update compra.mov_recebimento_captura set status = case
      when nome is not null and grupo_id is not null and tamanho is not null and preco_venda is not null and custo_unit is not null then 'revisada'
      else 'capturada' end
   where id = v_id;$x$, $x$update compra.mov_recebimento_captura x set status = compra._captura_status(x, r.cenario) where x.id = v_id;$x$);
  if d not like '%compra._captura_status%' then raise exception 'ajuste de recebimento_salvar_captura não aplicado'; end if;
  execute d;
end $do$;

create or replace function api.recebimento_etiquetar(p_empresa uuid, p_captura uuid)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c compra.mov_recebimento_captura; r compra.mov_recebimento; v_peca uuid; v_var uuid; v_cod text; v_vcod text; v_tam text; v_cat text; v_marca text;
  v_seq int; i int; v_uid uuid; v_estado text; v_ids uuid[] := '{}'; v_attr jsonb; v_cb_var uuid; v_inv boolean; v_adot int := 0; v_novas int; u record;
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  select * into c from compra.mov_recebimento_captura where id = p_captura and empresa_id = p_empresa for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  if c.status = 'etiquetada' then
    return compra._captura_json(c.id) || jsonb_build_object('ja_etiquetada', true);
  end if;
  r := compra._rec_editavel(p_empresa, c.recebimento_id);
  v_inv := r.cenario = 'inventario';
  if compra._captura_status(c, r.cenario) <> 'revisada' then
    raise exception '%', case when v_inv then 'preencha nome, tamanho e preço de venda (e o grupo, se a peça for nova) antes de gerar a etiqueta'
                              else 'preencha nome, grupo, tamanho, custo e preço de venda antes de gerar a etiqueta' end using errcode = '22023'; end if;
  v_tam := upper(regexp_replace(btrim(c.tamanho), '\s+', '', 'g'));
  if v_tam !~ '^[A-Z0-9]{1,8}$' then raise exception 'tamanho inválido (%)', c.tamanho using errcode = '22023'; end if;
  v_attr := coalesce(c.atributos, '{}'::jsonb) || case when c.cor is not null then jsonb_build_object('cor', c.cor) else '{}'::jsonb end;

  if c.codigo_barras is not null then
    select variacao_id into v_cb_var from catalogo.cad_codigo_barras where empresa_id = p_empresa and codigo = c.codigo_barras;
  end if;
  v_var := coalesce(c.variacao_id, v_cb_var);
  if v_var is not null then
    select va.peca_id into v_peca from catalogo.cad_variacao va where va.id = v_var and va.empresa_id = p_empresa;
    if not exists (select 1 from catalogo.cad_variacao where id = v_var and upper(tamanho) = v_tam) then v_var := null; end if;
  end if;
  v_peca := coalesce(c.peca_id, v_peca);
  if v_peca is not null and not exists (select 1 from catalogo.cad_peca where id = v_peca and empresa_id = p_empresa) then v_peca := null; end if;

  if v_peca is null then
    if c.grupo_id is null then raise exception 'informe o grupo da peça nova' using errcode = '22023'; end if;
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
           url_fabricante = coalesce(url_fabricante, c.preco_original_url),
           grupo_id = coalesce(grupo_id, c.grupo_id),
           custo = coalesce(custo, c.custo_unit), atualizado_em = now()
     where id = v_peca;
  end if;

  if v_var is null then
    select id into v_var from catalogo.cad_variacao where peca_id = v_peca and upper(tamanho) = v_tam;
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

  perform set_config('app.motivo', case when v_inv then 'Inventário #' else 'Recebimento #' end || r.numero, true);
  perform pg_advisory_xact_lock(hashtextextended('unidade:' || v_var::text, 0));

  if v_inv then
    for u in select id from catalogo.cad_unidade
              where variacao_id = v_var and estado = 'disponivel' and conferida_recebimento_id is distinct from r.id
              order by codigo limit c.qtd for update loop
      update catalogo.cad_unidade set conferida_em = now(), conferida_recebimento_id = r.id, atualizado_em = now() where id = u.id;
      insert into compra.rel_captura_unidade (captura_id, unidade_id, adotada) values (c.id, u.id, true);
      v_ids := v_ids || u.id; v_adot := v_adot + 1;
    end loop;
  end if;
  v_novas := c.qtd - v_adot;

  v_estado := case when v_inv or r.liberar_venda_antes_conciliar then 'disponivel' else 'em_recebimento' end;
  select coalesce(max((regexp_match(u2.codigo, '-(\d+)$'))[1]::int), 0) into v_seq from catalogo.cad_unidade u2 where u2.variacao_id = v_var;
  for i in 1 .. v_novas loop
    insert into catalogo.cad_unidade (empresa_id, variacao_id, codigo, local_id, estado, observacao, origem, custo, conferida_em, conferida_recebimento_id)
    values (p_empresa, v_var, v_vcod || '-' || lpad((v_seq + i)::text, 3, '0'), r.local_id, v_estado,
            case when v_inv then 'Inventário #' else 'Recebimento #' end || r.numero || coalesce(' · ' || r.fornecedor_nome, ''),
            coalesce(engine.origem_padrao(), 'producao'), c.custo_unit,
            case when v_inv then now() end, case when v_inv then r.id end)
    returning id into v_uid;
    insert into catalogo.mov_movimento_unidade (empresa_id, unidade_id, para_local_id, para_estado, ator, motivo)
    values (p_empresa, v_uid, r.local_id, v_estado, (select auth.uid())::text, case when v_inv then 'Inventário #' else 'Recebimento #' end || r.numero);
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
  return compra._captura_json(c.id) || jsonb_build_object('unidade_ids', to_jsonb(v_ids), 'adotadas', v_adot, 'criadas', v_novas);
end $function$;

create or replace function api.recebimento_estornar_captura(p_empresa uuid, p_captura uuid, p_motivo text)
 returns jsonb language plpgsql security definer set search_path to '' as $function$
declare c compra.mov_recebimento_captura; n int; a int;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if p_motivo is null or length(btrim(p_motivo)) < 3 then raise exception 'informe o motivo do estorno' using errcode = '22023'; end if;
  select * into c from compra.mov_recebimento_captura where id = p_captura and empresa_id = p_empresa for update;
  if not found then raise exception 'captura não encontrada' using errcode = 'P0002'; end if;
  perform compra._rec_editavel(p_empresa, c.recebimento_id);
  if c.status <> 'etiquetada' then raise exception 'só captura etiquetada pode ser estornada' using errcode = '55000'; end if;
  if exists (select 1 from compra.rel_captura_unidade x join catalogo.cad_unidade u on u.id = x.unidade_id
              where x.captura_id = c.id and not x.adotada and u.estado not in ('em_recebimento','disponivel')) then
    raise exception 'há unidade reservada ou vendida nesta captura' using errcode = '55000'; end if;
  perform set_config('app.motivo', 'Estorno: ' || btrim(p_motivo), true);
  perform set_config('app.ator', (select auth.uid())::text, true);
  update catalogo.cad_unidade u set conferida_em = null, conferida_recebimento_id = null, atualizado_em = now()
    from compra.rel_captura_unidade x where x.captura_id = c.id and x.adotada and x.unidade_id = u.id;
  get diagnostics a = row_count;
  update catalogo.cad_unidade u set estado = 'baixada', atualizado_em = now()
    from compra.rel_captura_unidade x where x.captura_id = c.id and not x.adotada and x.unidade_id = u.id;
  get diagnostics n = row_count;
  delete from compra.rel_captura_unidade where captura_id = c.id and adotada;
  update compra.mov_recebimento_captura set status = 'descartada', atualizado_em = now() where id = c.id;
  return compra._captura_json(c.id) || jsonb_build_object('unidades_baixadas', n, 'unidades_desmarcadas', a);
end $function$;

create or replace function api.inventario_divergencias(p_empresa uuid, p_recebimento uuid)
 returns jsonb language plpgsql stable security definer set search_path to '' as $function$
begin
  perform api._exigir(p_empresa, array['admin','gestor','rentabilidade','expedicao']);
  return coalesce((select jsonb_agg(x order by x->>'nome', x->>'tamanho') from (
    select jsonb_build_object('variacao_id', v.id, 'variacao_codigo', v.codigo, 'nome', p.nome, 'tamanho', v.tamanho,
             'contadas', count(u.id) filter (where u.conferida_recebimento_id = p_recebimento),
             'nao_encontradas', count(u.id) filter (where u.estado = 'disponivel' and u.conferida_recebimento_id is distinct from p_recebimento),
             'codigos_nao_encontrados', coalesce(jsonb_agg(u.codigo order by u.codigo) filter (where u.estado = 'disponivel' and u.conferida_recebimento_id is distinct from p_recebimento), '[]'::jsonb)) x
      from catalogo.cad_variacao v join catalogo.cad_peca p on p.id = v.peca_id
      join catalogo.cad_unidade u on u.variacao_id = v.id
     where v.empresa_id = p_empresa
       and v.id in (select c.variacao_id from compra.mov_recebimento_captura c where c.recebimento_id = p_recebimento and c.status = 'etiquetada')
     group by v.id, p.nome) s where (x->>'nao_encontradas')::int > 0), '[]'::jsonb);
end $function$;

do $do$
declare d text;
begin
  d := pg_get_functiondef('catalogo.gerar_unidades_bling(uuid,uuid,integer)'::regprocedure);
  d := replace(d, $x$where v.empresa_id = p_empresa and s.saldo_fisico >= 1),$x$,
                  $x$where v.empresa_id = p_empresa and s.saldo_fisico >= 1
       and not exists (select 1 from catalogo.cad_unidade ui where ui.variacao_id = v.id and ui.conferida_em is not null)),$x$);
  if d not like '%ui.conferida_em%' then raise exception 'ajuste de gerar_unidades_bling não aplicado'; end if;
  execute d;
end $do$;

revoke all on function api.inventario_buscar(uuid,text,uuid) from public, anon;
grant execute on function api.inventario_buscar(uuid,text,uuid) to authenticated;
revoke all on function api.inventario_divergencias(uuid,uuid) from public, anon;
grant execute on function api.inventario_divergencias(uuid,uuid) to authenticated;
revoke all on function compra._captura_status(compra.mov_recebimento_captura,text) from public;
;
