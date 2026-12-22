-- 0102a: a categoria da peça passa a ser escolhida entre os grupos de produto (catalogo.cad_grupo_produto).
-- Antes, api.salvar_peca gravava só o texto livre de cad_peca.categoria e o formulário sugeria a partir de catalogo.cad_categoria
-- (vazia), enquanto a entrada de compra e o recebimento já gravavam cad_peca.grupo_id. Agora os três caminhos usam o grupo.
-- cad_peca.categoria continua gravada com o nome do grupo (etiqueta, vitrine e listas leem dela), como em api.compra_confirmar.
-- O painel anterior a esta migration segue funcionando: ele não envia p_grupo e cai na regra do texto (p_categoria).
-- Não altera nenhuma peça existente.

drop function api.salvar_peca(uuid, text, text, uuid, text, text, text, text, numeric, numeric);

create function api.salvar_peca(p_empresa uuid, p_codigo text, p_nome text, p_id uuid default null, p_descricao text default null,
  p_categoria text default null, p_marca text default null, p_condicao text default 'nova', p_custo numeric default null,
  p_preco_tabela numeric default null, p_grupo uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_codigo text := nullif(trim(p_codigo), ''); v_nome text := nullif(trim(p_nome), '');
        v_cat text; v_marca text; v_grupo uuid := p_grupo;
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  if v_codigo is null or v_nome is null then raise exception 'informe código e nome da peça' using errcode = '22023'; end if;
  if coalesce(p_condicao, 'nova') not in ('nova','usada') then raise exception 'condição deve ser nova ou usada' using errcode = '22023'; end if;
  if p_custo < 0 or p_preco_tabela < 0 then raise exception 'valores não podem ser negativos' using errcode = '22023'; end if;
  if v_grupo is not null then
    select g.nome into v_cat from catalogo.cad_grupo_produto g where g.id = v_grupo and g.empresa_id = p_empresa;
    if not found then raise exception 'grupo de produto não encontrado' using errcode = 'P0002'; end if;
  elsif nullif(btrim(p_categoria), '') is not null then
    -- painel antigo (só texto): mantém o grupo se a categoria não mudou
    v_cat := catalogo._achar_ou_criar_categoria(p_empresa, p_categoria);
    select p.grupo_id into v_grupo from catalogo.cad_peca p
     where p.id = p_id and p.empresa_id = p_empresa and catalogo.normalizar_texto(p.categoria) = catalogo.normalizar_texto(p_categoria);
  end if;
  v_marca := catalogo._achar_ou_criar_marca(p_empresa, p_marca);
  if p_id is null then
    insert into catalogo.cad_peca (empresa_id, codigo, nome, descricao, categoria, marca, condicao, custo, preco_tabela, grupo_id)
    values (p_empresa, v_codigo, v_nome, nullif(trim(p_descricao), ''), v_cat, v_marca, coalesce(p_condicao, 'nova'), p_custo, p_preco_tabela, v_grupo)
    returning id into v_id;
  else
    update catalogo.cad_peca set codigo = v_codigo, nome = v_nome, descricao = nullif(trim(p_descricao), ''),
           categoria = v_cat, marca = v_marca, condicao = coalesce(p_condicao, condicao),
           custo = p_custo, preco_tabela = p_preco_tabela, atualizado_em = now()
     where id = p_id and empresa_id = p_empresa returning id into v_id;
    if v_id is null then raise exception 'peça não encontrada' using errcode = 'P0002'; end if;
    -- só quando muda: o gatilho peca_grupo_valido recusa grupo inativo, e a peça que já está num deles precisa continuar editável
    update catalogo.cad_peca set grupo_id = v_grupo where id = v_id and grupo_id is distinct from v_grupo;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'já existe uma peça com esse código' using errcode = '23505';
end $$;

-- obter_peca: + grupo_id, grupo_caminho e grupo_sugerido (classificação automática do produto do Bling; o resto não muda)
create or replace function api.obter_peca(p_empresa uuid, p_peca uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_custo boolean; v_res jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora','expedicao','financeiro','leitura']);
  v_custo := (select api.ver_rentabilidade(p_empresa));
  select jsonb_build_object(
    'peca', jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nome', p.nome, 'descricao', p.descricao, 'categoria', p.categoria,
              'marca', p.marca, 'condicao', p.condicao, 'custo', case when v_custo then p.custo end,
              'preco_tabela', p.preco_tabela, 'fotos', p.fotos, 'atualizado_em', p.atualizado_em,
              'tipo_grade_id', p.tipo_grade_id, 'atributos', p.atributos, 'bling_produto_id', p.bling_produto_id,
              'grupo_id', p.grupo_id,
              'grupo_caminho', (select g.caminho_nome from catalogo.cad_grupo_produto g where g.id = p.grupo_id),
              'grupo_sugerido', case when p.grupo_id is null then (
                 select jsonb_build_object('id', g.id, 'caminho', g.caminho_nome)
                   from catalogo.rel_produto_bling_classificacao r join catalogo.cad_grupo_produto g on g.id = r.grupo_id
                  where r.empresa_id = p_empresa and r.bling_produto_id = p.bling_produto_id
                    and g.analitico and g.ativo and g.codigo not like '99%') end),
    'bling', (select jsonb_build_object('bling_id', b.bling_id, 'codigo', b.codigo, 'nome', coalesce(b.nome_padrao, b.nome_cru), 'situacao', b.situacao)
                from bling.cad_produto b where b.empresa_id = p_empresa and b.bling_id = p.bling_produto_id),
    'variacoes', coalesce((
      select jsonb_agg(jsonb_build_object('id', v.id, 'tamanho', v.tamanho, 'codigo', v.codigo, 'atributos', v.atributos, 'bling_variacao_id', v.bling_variacao_id,
        'unidades', coalesce((
          select jsonb_agg(jsonb_build_object('id', u.id, 'codigo', u.codigo, 'estado', u.estado, 'local_id', u.local_id,
                                              'local_nome', l.nome, 'observacao', u.observacao) order by u.codigo)
            from catalogo.cad_unidade u join catalogo.cad_local l on l.id = u.local_id where u.variacao_id = v.id), '[]'::jsonb))
        order by v.tamanho)
        from catalogo.cad_variacao v where v.peca_id = p.id), '[]'::jsonb))
    into v_res
    from catalogo.cad_peca p where p.id = p_peca and p.empresa_id = p_empresa;
  if v_res is null then raise exception 'peça não encontrada' using errcode = 'P0002'; end if;
  return v_res;
end $$;

revoke all on function api.salvar_peca(uuid, text, text, uuid, text, text, text, text, numeric, numeric, uuid) from public, anon;
grant execute on function api.salvar_peca(uuid, text, text, uuid, text, text, text, text, numeric, numeric, uuid) to authenticated;
notify pgrst, 'reload schema';
