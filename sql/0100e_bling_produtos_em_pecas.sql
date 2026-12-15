-- 0100e: os códigos do Bling viram Peças do CRM (identificação para pedido e rastreabilidade).
-- * Produto pai (formato V) ou simples ativo no Bling -> catalogo.cad_peca (código = código do Bling).
-- * Variação do Bling (filho) -> catalogo.cad_variacao com o MESMO código do Bling (ex.: 1000507-2), o que está na etiqueta.
--   Produto simples -> uma variação "UNICO" com o código do próprio produto.
-- * Saldo físico do Bling fica em bling.cad_saldo (lido pela Edge Function bling-saldos) e vira unidades rastreáveis
--   (catalogo.cad_unidade): saldo 1 -> unidade com o próprio código do Bling; saldo N -> código-001..N.
-- * Idempotente: pode rodar de novo; só cria o que falta. Peças já vinculadas recebem as variações que faltam.

create table if not exists bling.cad_saldo (
  empresa_id uuid not null references crm.cad_empresa(id),
  bling_id bigint not null,
  saldo_fisico numeric not null default 0,
  saldo_virtual numeric not null default 0,
  depositos jsonb not null default '[]'::jsonb,
  lido_em timestamptz not null default now(),
  primary key (empresa_id, bling_id)
);
alter table bling.cad_saldo enable row level security;
revoke all on bling.cad_saldo from anon, authenticated;

-- produtos do Bling -> peças e variações
create or replace function catalogo.importar_produtos_bling(p_empresa uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n_pecas int; n_var int; n_vinc int; n_conf int;
begin
  -- peças: pais e simples ativos ainda não vinculados e sem conflito de código
  with novos as (
    select b.bling_id, coalesce(nullif(btrim(b.codigo), ''), 'B' || b.bling_id) as codigo,
           coalesce(nullif(btrim(b.nome_base), ''), nullif(btrim(b.nome_padrao), ''), b.nome_cru, 'Produto ' || b.bling_id) as nome,
           b.preco, nullif(b.custo_cru, 0) as custo
      from bling.cad_produto b
     where b.empresa_id = p_empresa and b.situacao = 'A' and b.pai_id is null
       and not exists (select 1 from catalogo.cad_peca p where p.empresa_id = p_empresa and p.bling_produto_id = b.bling_id))
  insert into catalogo.cad_peca (empresa_id, codigo, nome, preco_tabela, custo, bling_produto_id, condicao)
  select p_empresa, n.codigo, left(n.nome, 300), case when n.preco > 0 then n.preco end, case when n.custo > 0 then n.custo end, n.bling_id, 'nova'
    from novos n
  on conflict do nothing;
  get diagnostics n_pecas = row_count;

  select count(*) into n_conf from bling.cad_produto b
   where b.empresa_id = p_empresa and b.situacao = 'A' and b.pai_id is null
     and not exists (select 1 from catalogo.cad_peca p where p.empresa_id = p_empresa and p.bling_produto_id = b.bling_id);

  -- variações de produtos com grade: código do filho no Bling; tamanho padronizado (repetido ganha o sufixo do código)
  with filhos as (
    select p.id as peca_id, f.bling_id, coalesce(nullif(btrim(f.codigo), ''), 'B' || f.bling_id) as codigo,
           upper(coalesce(case when f.grade_valor_padrao = 'U' then 'UNICO' else nullif(btrim(f.grade_valor_padrao), '') end,
                          nullif(btrim(f.grade_valor_cru), ''), nullif(btrim(f.sufixo_sku_cru), ''),
                          nullif(split_part(f.codigo, '-', 2), ''), 'V' || f.bling_id)) as tam,
           case when f.preco > 0 and f.preco is distinct from b.preco then f.preco end as preco,
           coalesce(f.grade_ordem_padrao, 999) as ordem
      from bling.cad_produto f
      join bling.cad_produto b on b.empresa_id = f.empresa_id and b.bling_id = f.pai_id
      join catalogo.cad_peca p on p.empresa_id = f.empresa_id and p.bling_produto_id = f.pai_id
     where f.empresa_id = p_empresa and f.situacao = 'A'
       and not exists (select 1 from catalogo.cad_variacao v where v.empresa_id = p_empresa and v.bling_variacao_id = f.bling_id)),
  numerados as (
    select f.*, row_number() over (partition by f.peca_id, f.tam order by f.ordem, f.bling_id) as rep from filhos f)
  insert into catalogo.cad_variacao (empresa_id, peca_id, tamanho, codigo, bling_variacao_id, preco_tabela)
  select p_empresa, n.peca_id, case when n.rep = 1 then n.tam else n.tam || ' (' || n.codigo || ')' end, n.codigo, n.bling_id, n.preco
    from numerados n
   where not exists (select 1 from catalogo.cad_variacao v where v.peca_id = n.peca_id
                       and v.tamanho = case when n.rep = 1 then n.tam else n.tam || ' (' || n.codigo || ')' end)
  on conflict do nothing;
  get diagnostics n_var = row_count;

  -- simples (sem filhos ativos): variação UNICO com o código do próprio produto
  insert into catalogo.cad_variacao (empresa_id, peca_id, tamanho, codigo, bling_variacao_id)
  select p_empresa, p.id, 'UNICO', p.codigo, b.bling_id
    from bling.cad_produto b join catalogo.cad_peca p on p.empresa_id = b.empresa_id and p.bling_produto_id = b.bling_id
   where b.empresa_id = p_empresa and b.situacao = 'A' and b.pai_id is null
     and not exists (select 1 from bling.cad_produto f where f.empresa_id = b.empresa_id and f.pai_id = b.bling_id and f.situacao = 'A')
     and not exists (select 1 from catalogo.cad_variacao v where v.peca_id = p.id)
     and not exists (select 1 from catalogo.cad_variacao v where v.empresa_id = p_empresa and v.bling_variacao_id = b.bling_id)
  on conflict do nothing;
  get diagnostics n_vinc = row_count;

  return jsonb_build_object('pecas_criadas', n_pecas, 'variacoes_criadas', n_var, 'simples_criados', n_vinc,
    'produtos_sem_peca', n_conf,
    'pecas_bling', (select count(*) from catalogo.cad_peca where empresa_id = p_empresa and bling_produto_id is not null),
    'variacoes_bling', (select count(*) from catalogo.cad_variacao where empresa_id = p_empresa and bling_variacao_id is not null));
end $$;

-- saldos: ids que a Edge Function deve ler (variações e simples vinculados), mais antigos primeiro
create or replace function api.svc_bling_saldos_pendentes(p_empresa uuid, p_limite int default 500, p_horas int default 12) returns bigint[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(bling_variacao_id), '{}') from (
    select v.bling_variacao_id from catalogo.cad_variacao v
      left join bling.cad_saldo s on s.empresa_id = v.empresa_id and s.bling_id = v.bling_variacao_id
     where v.empresa_id = p_empresa and v.bling_variacao_id is not null
       and (s.lido_em is null or s.lido_em < now() - make_interval(hours => greatest(p_horas, 0)))
     order by s.lido_em nulls first, v.bling_variacao_id
     limit least(greatest(coalesce(p_limite, 500), 1), 2000)) x
$$;

create or replace function api.svc_bling_saldos_registrar(p_empresa uuid, p_dados jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into bling.cad_saldo (empresa_id, bling_id, saldo_fisico, saldo_virtual, depositos, lido_em)
  select p_empresa, (x ->> 'id')::bigint, coalesce((x ->> 'fisico')::numeric, 0), coalesce((x ->> 'virtual')::numeric, 0),
         coalesce(x -> 'depositos', '[]'::jsonb), now()
    from jsonb_array_elements(coalesce(p_dados, '[]'::jsonb)) x where (x ->> 'id') is not null
  on conflict (empresa_id, bling_id) do update set saldo_fisico = excluded.saldo_fisico, saldo_virtual = excluded.saldo_virtual,
    depositos = excluded.depositos, lido_em = excluded.lido_em;
  get diagnostics n = row_count;
  return n;
end $$;

-- unidades a partir do saldo do Bling (só cria o que falta; nunca apaga)
create or replace function catalogo.gerar_unidades_bling(p_empresa uuid, p_local uuid, p_limite int default 5000) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n int; v_sem int;
begin
  if not exists (select 1 from catalogo.cad_local where id = p_local and empresa_id = p_empresa and ativo) then
    raise exception 'local de estoque não encontrado' using errcode = 'P0002';
  end if;
  with alvo as (
    select v.id as variacao_id, v.codigo, floor(s.saldo_fisico)::int as saldo,
           (select count(*) from catalogo.cad_unidade u where u.variacao_id = v.id and u.estado <> 'baixada')::int as tem,
           (select count(*) from catalogo.cad_unidade u where u.variacao_id = v.id)::int as todas
      from catalogo.cad_variacao v
      join bling.cad_saldo s on s.empresa_id = v.empresa_id and s.bling_id = v.bling_variacao_id
     where v.empresa_id = p_empresa and s.saldo_fisico >= 1),
  faltam as (
    select a.*, g.k from alvo a cross join lateral generate_series(1, greatest(a.saldo - a.tem, 0)) g(k)
     where a.saldo > a.tem
     limit least(greatest(coalesce(p_limite, 5000), 1), 50000))
  insert into catalogo.cad_unidade (empresa_id, variacao_id, codigo, local_id, estado, observacao)
  select p_empresa, f.variacao_id,
         case when f.saldo = 1 and f.todas = 0 then f.codigo else f.codigo || '-' || lpad((f.todas + f.k)::text, 3, '0') end,
         p_local, 'disponivel', 'saldo do Bling'
    from faltam f
  on conflict do nothing;
  get diagnostics n = row_count;
  select count(*) into v_sem from catalogo.cad_variacao v where v.empresa_id = p_empresa and v.bling_variacao_id is not null
     and not exists (select 1 from bling.cad_saldo s where s.empresa_id = v.empresa_id and s.bling_id = v.bling_variacao_id);
  return jsonb_build_object('unidades_criadas', n, 'variacoes_sem_saldo_lido', v_sem);
end $$;

-- painel: importar, ver situação e gerar unidades
create or replace function api.bling_pecas_importar(p_empresa uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  return catalogo.importar_produtos_bling(p_empresa);
end $$;

create or replace function api.bling_pecas_situacao(p_empresa uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte']);
  return jsonb_build_object(
    'produtos_bling', (select count(*) from bling.cad_produto where empresa_id = p_empresa and situacao = 'A' and pai_id is null),
    'variacoes_bling', (select count(*) from bling.cad_produto b where b.empresa_id = p_empresa and b.situacao = 'A'
                          and (b.pai_id is not null or not exists (select 1 from bling.cad_produto f where f.empresa_id = b.empresa_id and f.pai_id = b.bling_id and f.situacao = 'A'))),
    'pecas', (select count(*) from catalogo.cad_peca where empresa_id = p_empresa and bling_produto_id is not null),
    'variacoes', (select count(*) from catalogo.cad_variacao where empresa_id = p_empresa and bling_variacao_id is not null),
    'saldos_lidos', (select count(*) from bling.cad_saldo where empresa_id = p_empresa),
    'saldo_lido_em', (select max(lido_em) from bling.cad_saldo where empresa_id = p_empresa),
    'com_saldo', (select count(*) from bling.cad_saldo where empresa_id = p_empresa and saldo_fisico >= 1),
    'unidades_disponiveis', (select count(*) from catalogo.cad_unidade where empresa_id = p_empresa and estado = 'disponivel'));
end $$;

create or replace function api.bling_gerar_unidades(p_empresa uuid, p_local uuid, p_limite int default 5000) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform api._exigir(p_empresa, array['admin','gestor']);
  return catalogo.gerar_unidades_bling(p_empresa, p_local, p_limite);
end $$;

revoke all on function catalogo.importar_produtos_bling(uuid), catalogo.gerar_unidades_bling(uuid, uuid, int) from public, anon, authenticated;
revoke all on function api.svc_bling_saldos_pendentes(uuid, int, int), api.svc_bling_saldos_registrar(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.svc_bling_saldos_pendentes(uuid, int, int), api.svc_bling_saldos_registrar(uuid, jsonb) to service_role;
revoke all on function api.bling_pecas_importar(uuid), api.bling_pecas_situacao(uuid), api.bling_gerar_unidades(uuid, uuid, int) from public, anon;
grant execute on function api.bling_pecas_importar(uuid), api.bling_pecas_situacao(uuid), api.bling_gerar_unidades(uuid, uuid, int) to authenticated;
