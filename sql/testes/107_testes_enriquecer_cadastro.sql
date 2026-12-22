-- Testes da 0107a (rodar com o usuário admin depois de aplicar a migração; tudo é revertido pelo RAISE final 'TESTE_OK').
do $teste$
declare uid uuid; emp uuid; forn uuid; rec jsonb; cap jsonb; et jsonb; b jsonb; pe uuid; va uuid; r jsonb; grp uuid; loc uuid; url_pub text;
begin
  select id into uid from auth.users where email = 'dione.anebrecho@gmail.com';
  select empresa_id into emp from crm.cad_parceiro limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  insert into crm.cad_parceiro (empresa_id, nome, ativo, origem) values (emp, 'TESTE FORNECEDOR 0107', true, 'manual') returning id into forn;

  -- planilha com descrição e fotos; busca por nome sem acento, por referência e por código
  perform api.fornecedor_catalogo_importar(emp, forn, jsonb_build_array(
    jsonb_build_object('referencia', 'T0107', 'codigo_barras', '7890000001071', 'nome', 'Blusa Ana Beatriz', 'cor', 'Rosê', 'tamanho', 'P', 'preco', '399,99',
                       'descricao', 'Blusa leve', 'fotos', 'https://exemplo.com/a.jpg, https://exemplo.com/b.jpg http://inseguro/x.jpg'),
    jsonb_build_object('referencia', 'T0107', 'codigo_barras', '7890000001072', 'nome', 'Blusa Ana Beatriz', 'cor', 'Rosê', 'tamanho', 'GG', 'preco', '399,99',
                       'fotos', jsonb_build_array('https://exemplo.com/a.jpg'))), true);
  b := api.fornecedor_catalogo_buscar(emp, forn, 'blusa ana beatriz');
  if jsonb_array_length(b->'candidatos') <> 1 or jsonb_array_length(b->'candidatos'->0->'skus') <> 2
     or jsonb_array_length(b->'candidatos'->0->'fotos') <> 2 or b->'candidatos'->0->>'descricao' <> 'Blusa leve' then
    raise exception 'busca por nome: %', b; end if;
  b := api.fornecedor_catalogo_buscar(emp, forn, '7890000001072');
  if jsonb_array_length(b->'candidatos'->0->'skus') <> 2 then raise exception 'busca por código não trouxe a grade: %', b; end if;
  b := api.fornecedor_catalogo_buscar(emp, forn, 't0107');
  if jsonb_array_length(b->'candidatos') <> 1 then raise exception 'busca por referência: %', b; end if;

  -- recebimento: captura com descrição, foto de produto e EAN do site → peça nova com descrição, fotos e código ligado
  select id into grp from catalogo.cad_grupo_produto where empresa_id = emp and analitico and ativo limit 1;
  select id into loc from catalogo.cad_local where empresa_id = emp and ativo limit 1;
  rec := api.recebimento_abrir(emp, jsonb_build_object('fornecedor_parceiro_id', forn, 'cenario', 'sem_nota', 'local_id', loc));
  url_pub := 'https://exemplo.supabase.co/storage/v1/object/public/pecas-fotos/' || emp || '/rec/x/1.jpg';
  cap := api.recebimento_salvar_captura(emp, (rec->>'id')::uuid, null, jsonb_build_object(
    'codigo_barras', '2220730127329', 'nome', 'Blusa Ana Beatriz TESTE', 'grupo_id', grp, 'tamanho', 'GG', 'cor', 'Rosê',
    'custo_unit', 100, 'preco_venda', 200, 'qtd', 1, 'referencia_fabricante', 'T0107', 'descricao', 'Descrição do site',
    'leitura', jsonb_build_object('ean_site', '7890000001072'),
    'fotos', jsonb_build_array(jsonb_build_object('path', url_pub, 'tipo', 'site', 'catalogo', emp || '/rec/x/1.jpg'),
                               jsonb_build_object('path', emp || '/' || (rec->>'id') || '/e.jpg', 'tipo', 'etiqueta'))));
  if cap->>'descricao' <> 'Descrição do site' then raise exception 'captura sem descrição: %', cap; end if;
  et := api.recebimento_etiquetar(emp, (cap->>'id')::uuid);
  pe := (et->>'peca_id')::uuid; va := (et->>'variacao_id')::uuid;
  if (select descricao from catalogo.cad_peca where id = pe) <> 'Descrição do site' then raise exception 'etiquetar não gravou a descrição'; end if;
  if (select fotos from catalogo.cad_peca where id = pe) <> jsonb_build_array(jsonb_build_object('url', url_pub, 'path', emp || '/rec/x/1.jpg')) then
    raise exception 'etiquetar fotos: %', (select fotos from catalogo.cad_peca where id = pe); end if;
  if not exists (select 1 from catalogo.cad_codigo_barras where empresa_id = emp and codigo = '7890000001072' and variacao_id = va) then
    raise exception 'EAN do site não ficou ligado à variação'; end if;

  -- enriquecer: sem sobrescrever não troca a descrição; acrescenta foto só se a peça não tem; preenche preço original vazio
  r := api.peca_enriquecer(emp, pe, jsonb_build_object('descricao', 'Outra', 'url_fabricante', 'https://exemplo.com/p',
         'fotos', jsonb_build_array(jsonb_build_object('url', 'https://exemplo.com/a.jpg')), 'preco_original', 399.99, 'preco_original_fonte', 'planilha',
         'variacoes', jsonb_build_array(jsonb_build_object('tamanho', 'gg', 'ean', '7890000001099')), 'fornecedor_parceiro_id', forn), false);
  if (select descricao from catalogo.cad_peca where id = pe) <> 'Descrição do site' then raise exception 'enriquecer sobrescreveu a descrição'; end if;
  if jsonb_array_length((select fotos from catalogo.cad_peca where id = pe)) <> 1 then raise exception 'enriquecer acrescentou foto sem pedir'; end if;
  if (select url_fabricante from catalogo.cad_peca where id = pe) is distinct from 'https://exemplo.com/p' then raise exception 'enriquecer não preencheu o link: %', r; end if;
  if not exists (select 1 from catalogo.cad_codigo_barras where empresa_id = emp and codigo = '7890000001099' and variacao_id = va) then raise exception 'enriquecer não ligou o EAN'; end if;
  r := api.peca_enriquecer(emp, pe, jsonb_build_object('descricao', 'Outra', 'fotos', jsonb_build_array(jsonb_build_object('url', 'https://exemplo.com/a.jpg'))), true);
  if (select descricao from catalogo.cad_peca where id = pe) <> 'Outra' or jsonb_array_length((select fotos from catalogo.cad_peca where id = pe)) <> 2 then
    raise exception 'enriquecer com troca: %', r; end if;
  r := api.peca_dados_fornecedor(emp, pe);
  if jsonb_array_length(r->'fornecedores') < 1 or jsonb_array_length(r->'variacoes'->0->'eans') < 2 then raise exception 'dados da peça: %', r; end if;

  raise exception 'TESTE_OK';
end $teste$;
