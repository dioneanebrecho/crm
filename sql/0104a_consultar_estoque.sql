-- 0104a: consulta de estoque pela etiqueta (celular): peça + reserva, pedido e envio da unidade. Só leitura; não devolve custo nem contato.
-- Aceita o código da unidade (305672-42-001), o número curto da live e, para etiquetas antigas, o código do tamanho (305672-1) ou da peça.
create or replace function api.consultar_estoque(p_empresa uuid, p_codigo text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cod text := upper(btrim(coalesce(p_codigo, ''))); v_un catalogo.cad_unidade; v_var uuid; v_peca uuid; v_pedido uuid; r jsonb;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora','expedicao','financeiro','leitura']);
  if v_cod = '' then return null; end if;
  select * into v_un from catalogo.cad_unidade where empresa_id = p_empresa and id = venda._unidade_do_codigo(p_empresa, p_codigo);
  if v_un.id is not null then
    v_var := v_un.variacao_id;
  else
    select id into v_var from catalogo.cad_variacao where empresa_id = p_empresa and upper(codigo) = v_cod limit 1;
  end if;
  if v_var is not null then
    select peca_id into v_peca from catalogo.cad_variacao where id = v_var;
  else
    select id into v_peca from catalogo.cad_peca where empresa_id = p_empresa and upper(codigo) = v_cod limit 1;
  end if;
  if v_peca is null then return null; end if;   -- nulo = código não encontrado nesta empresa

  -- unidade de volta ao estoque não mostra o pedido antigo
  if v_un.estado in ('reservada', 'vendida', 'baixada') then
    select i.pedido_id into v_pedido from venda.mov_pedido_item i
     where i.empresa_id = p_empresa and i.unidade_id = v_un.id and i.estado <> 'liberado' order by i.criado_em desc limit 1;
  end if;

  select jsonb_build_object(
           'unidade', case when v_un.id is not null then jsonb_build_object('codigo', v_un.codigo, 'estado', v_un.estado,
                        'local', (select l.nome from catalogo.cad_local l where l.id = v_un.local_id)) end,
           'tamanho', v.tamanho, 'atributos_tamanho', coalesce(v.atributos, '{}'::jsonb),
           'preco', coalesce(v.preco_tabela, p.preco_tabela),
           'peca', jsonb_build_object('id', p.id, 'codigo', p.codigo, 'nome', p.nome, 'descricao', p.descricao, 'categoria', p.categoria,
                     'marca', p.marca, 'condicao', p.condicao, 'tipo_grade_id', p.tipo_grade_id, 'atributos', coalesce(p.atributos, '{}'::jsonb),
                     'fotos', coalesce(p.fotos, '[]'::jsonb)),
           'grade', (select coalesce(jsonb_agg(jsonb_build_object('tamanho', g.tamanho, 'disponiveis', g.disp, 'reservadas', g.res) order by g.tamanho), '[]'::jsonb)
                       from (select v2.tamanho, count(u2.id) filter (where u2.estado = 'disponivel') disp, count(u2.id) filter (where u2.estado = 'reservada') res
                               from catalogo.cad_variacao v2 left join catalogo.cad_unidade u2 on u2.variacao_id = v2.id
                              where v2.peca_id = p.id group by v2.id, v2.tamanho) g),
           'reserva', (select jsonb_build_object('cliente', coalesce(pa.nome, c.nome, c.instagram_username), 'expira_em', rv.expira_em, 'canal', rv.canal,
                                'vip', coalesce(rv.pagamento_acumulado, false))
                         from live.mov_reserva rv join crm.cad_cliente c on c.id = rv.cliente_id left join crm.cad_parceiro pa on pa.id = c.parceiro_id
                        where rv.empresa_id = p_empresa and rv.unidade_id = v_un.id and rv.estado = 'ativa' limit 1),
           'fila', (select count(*) from live.mov_fila_espera f join live.mov_item it on it.id = f.item_id
                     where f.empresa_id = p_empresa and it.variacao_id = v_var and f.estado = 'aguardando'),
           'pedido', (select jsonb_build_object('numero', o.numero_loja, 'status', o.status, 'situacao_financeira', o.situacao_financeira, 'cliente', pa.nome)
                        from venda.mov_pedido o left join crm.cad_parceiro pa on pa.id = o.parceiro_id where o.id = v_pedido),
           'envio', (select jsonb_build_object('numero', e.numero, 'estado', e.estado, 'transportadora', e.transportadora, 'rastreio', e.codigo_rastreio,
                              'enviada_em', e.enviada_em, 'entregue_em', e.entregue_em)
                       from venda.rel_expedicao_pedido x join venda.mov_expedicao e on e.id = x.expedicao_id
                      where x.pedido_id = v_pedido and e.estado <> 'cancelada' order by e.criado_em desc limit 1))
    into r
    from catalogo.cad_peca p left join catalogo.cad_variacao v on v.id = v_var
   where p.id = v_peca and p.empresa_id = p_empresa;
  return r;
end $$;
revoke all on function api.consultar_estoque(uuid, text) from public, anon;
grant execute on function api.consultar_estoque(uuid, text) to authenticated;

-- Busca de Peças: o código da unidade (o que vem no QR) ou do tamanho também acha a peça. O resto da função é igual ao que estava.
create or replace function api.listar_pecas(p_empresa uuid, p_busca text default null, p_limite integer default 50, p_offset integer default 0)
returns table(id uuid, codigo text, nome text, categoria text, marca text, condicao text, custo numeric, preco_tabela numeric, qtd_variacoes bigint, qtd_unidades bigint, qtd_disponiveis bigint, atualizado_em timestamptz, total bigint, foto_capa text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_custo boolean;
  v_busca text := case when nullif(trim(p_busca), '') is null then null
                       else '%' || regexp_replace(trim(p_busca), '([\\%_])', '\\\1', 'g') || '%' end;
  v_peca uuid;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','apresentadora','expedicao','financeiro','leitura']);
  v_custo := (select api.ver_rentabilidade(p_empresa));
  if v_busca is not null then
    select v.peca_id into v_peca from catalogo.cad_variacao v
     where v.empresa_id = p_empresa
       and (v.id = (select u.variacao_id from catalogo.cad_unidade u where u.empresa_id = p_empresa and u.codigo = upper(trim(p_busca)))
            or v.codigo = upper(trim(p_busca)))
     limit 1;
  end if;
  return query
    select p.id, p.codigo, p.nome, p.categoria, p.marca, p.condicao,
           case when v_custo then p.custo end, p.preco_tabela,
           (select count(*) from catalogo.cad_variacao v where v.peca_id = p.id),
           (select count(*) from catalogo.cad_unidade u join catalogo.cad_variacao v on v.id = u.variacao_id where v.peca_id = p.id),
           (select count(*) from catalogo.cad_unidade u join catalogo.cad_variacao v on v.id = u.variacao_id
             where v.peca_id = p.id and u.estado = 'disponivel'),
           p.atualizado_em, count(*) over (),
           case jsonb_typeof(p.fotos -> 0) when 'string' then p.fotos ->> 0 when 'object' then p.fotos -> 0 ->> 'url' end
      from catalogo.cad_peca p
     where p.empresa_id = p_empresa
       and (v_busca is null or p.id = v_peca or p.codigo ilike v_busca or p.nome ilike v_busca or p.marca ilike v_busca or p.categoria ilike v_busca)
     order by p.atualizado_em desc, p.id
     limit least(greatest(coalesce(p_limite, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- Tela no menu e na matriz de permissões: todos os papéis que veem o Estoque também consultam.
insert into crm.cad_tela (tela, rotulo, grupo, ordem, situacao, nivel_max, aplicacao, descricao)
values ('consulta_estoque', 'Consulta de estoque', 'Catálogo', 21, 'ativa', 'ver', 'tela',
        'Ler a etiqueta pelo celular e ver a peça, o estoque, a reserva, o pedido e o envio')
on conflict (tela) do nothing;
insert into crm.cfg_permissao_tela (empresa_id, tela, papel, nivel)
select empresa_id, 'consulta_estoque', papel, 'ver' from crm.cfg_permissao_tela where tela = 'estoque' and nivel <> 'nenhum'
on conflict do nothing;
