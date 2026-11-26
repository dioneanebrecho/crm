-- Recebimento físico (captura por foto/código de barras) - fase 1
-- 1) novo estado de unidade: em_recebimento (tem código curto e etiqueta, mas não é vendável)
alter table catalogo.cad_unidade drop constraint cad_unidade_estado_check;
alter table catalogo.cad_unidade add constraint cad_unidade_estado_check
  check (estado = any (array['disponivel','reservada','vendida','devolvida','baixada','em_recebimento']));

create or replace function catalogo.gerencia_codigo_curto()
 returns trigger language plpgsql security definer set search_path to '' as $function$
begin
  if tg_op = 'INSERT' then
    if new.estado in ('disponivel','reservada','em_recebimento') then perform catalogo._alocar_codigo_curto(new.empresa_id, new.id); end if;
    perform impressao._sincronizar_etiqueta(new.id);
  elsif new.estado is distinct from old.estado then
    if new.estado in ('vendida','baixada','devolvida') then
      perform catalogo._liberar_codigo_curto(new.id, new.estado);
    elsif new.estado in ('disponivel','reservada','em_recebimento') then
      perform catalogo._alocar_codigo_curto(new.empresa_id, new.id);
    end if;
    perform impressao._sincronizar_etiqueta(new.id);
  end if;
  return new;
end $function$;

-- 2) preço original (de fábrica) e dados do fabricante
alter table catalogo.cad_variacao
  add column if not exists preco_original numeric check (preco_original is null or preco_original > 0),
  add column if not exists preco_original_fonte text check (preco_original_fonte is null or preco_original_fonte in ('etiqueta','planilha','site','manual')),
  add column if not exists preco_original_em timestamptz;
alter table catalogo.cad_peca
  add column if not exists referencia_fabricante text,
  add column if not exists url_fabricante text,
  add column if not exists exibir_preco_original boolean not null default true;
alter table compra.mov_entrada_peca
  add column if not exists preco_original numeric,
  add column if not exists captura_id uuid;

-- 3) configuração de recebimento por fornecedor (aba Recebimento do parceiro)
create table if not exists compra.cfg_fornecedor (
  empresa_id uuid not null references crm.cad_empresa(id),
  parceiro_id uuid not null references crm.cad_parceiro(id),
  marca_padrao text,
  site_url text,
  plataforma text check (plataforma is null or plataforma in ('tray','vtex','shopify','nuvemshop','outra')),
  busca_por text not null default 'modelo' check (busca_por in ('modelo','referencia')),
  padrao_etiqueta text,
  planilha_colunas jsonb,
  planilha_importada_em timestamptz,
  planilha_linhas integer,
  regra_preco text not null default 'margem' check (regra_preco in ('margem','desconto_original')),
  pct_desconto_original numeric check (pct_desconto_original is null or (pct_desconto_original >= 0 and pct_desconto_original < 100)),
  exibir_preco_original boolean not null default true,
  cenario_padrao text not null default 'xml' check (cenario_padrao in ('xml','simbolica','sem_nota')),
  atualizado_em timestamptz not null default now(),
  atualizado_por text,
  primary key (empresa_id, parceiro_id)
);
alter table compra.cfg_fornecedor enable row level security;

-- 4) catálogo (planilha auxiliar) do fornecedor
create table if not exists compra.cad_catalogo_fornecedor (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references crm.cad_empresa(id),
  parceiro_id uuid not null references crm.cad_parceiro(id),
  referencia text,
  codigo_barras text,
  nome text,
  cor text,
  tamanho text,
  preco numeric check (preco is null or preco > 0),
  url text,
  importado_em timestamptz not null default now()
);
create index if not exists cad_catalogo_fornecedor_cb on compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, codigo_barras);
create index if not exists cad_catalogo_fornecedor_ref on compra.cad_catalogo_fornecedor (empresa_id, parceiro_id, referencia);
alter table compra.cad_catalogo_fornecedor enable row level security;

-- 5) base de códigos de barras que aprende a cada peça revisada
create table if not exists catalogo.cad_codigo_barras (
  empresa_id uuid not null references crm.cad_empresa(id),
  codigo text not null,
  tipo text,
  variacao_id uuid not null references catalogo.cad_variacao(id),
  referencia_fabricante text,
  fornecedor_parceiro_id uuid references crm.cad_parceiro(id),
  origem text not null default 'captura' check (origem in ('captura','xml','catalogo_fornecedor')),
  confirmado_em timestamptz not null default now(),
  primary key (empresa_id, codigo)
);
create index if not exists cad_codigo_barras_var on catalogo.cad_codigo_barras (variacao_id);
alter table catalogo.cad_codigo_barras enable row level security;

-- 6) sessão de recebimento e capturas
create table if not exists compra.mov_recebimento (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references crm.cad_empresa(id),
  numero bigint generated always as identity,
  fornecedor_parceiro_id uuid references crm.cad_parceiro(id),
  fornecedor_nome text,
  cenario text not null default 'xml' check (cenario in ('xml','simbolica','sem_nota')),
  local_id uuid not null references catalogo.cad_local(id),
  entrada_id uuid references compra.mov_entrada(id),
  status text not null default 'aberta' check (status in ('aberta','capturada','conciliada','cancelada')),
  qtd_caixas integer check (qtd_caixas is null or qtd_caixas >= 0),
  observacao text,
  liberar_venda_antes_conciliar boolean not null default false,
  liberado_por text,
  liberado_em timestamptz,
  criado_por text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists mov_recebimento_emp on compra.mov_recebimento (empresa_id, status, criado_em desc);
alter table compra.mov_recebimento enable row level security;

create table if not exists compra.mov_recebimento_captura (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references crm.cad_empresa(id),
  recebimento_id uuid not null references compra.mov_recebimento(id) on delete cascade,
  seq integer not null,
  codigo_barras text,
  tipo_codigo text,
  fotos jsonb not null default '[]'::jsonb,
  leitura jsonb not null default '{}'::jsonb,
  referencia_fabricante text,
  nome text,
  marca text,
  grupo_id uuid references catalogo.cad_grupo_produto(id),
  tipo_grade_id uuid references catalogo.cfg_tipo_grade(id),
  tamanho text,
  cor text,
  atributos jsonb not null default '{}'::jsonb,
  condicao text not null default 'nova' check (condicao in ('nova','usada')),
  qtd integer not null default 1 check (qtd between 1 and 200),
  preco_original numeric check (preco_original is null or preco_original > 0),
  preco_original_fonte text check (preco_original_fonte is null or preco_original_fonte in ('etiqueta','planilha','site','manual')),
  preco_original_url text,
  custo_unit numeric check (custo_unit is null or custo_unit >= 0),
  custo_provisorio boolean not null default true,
  preco_venda numeric check (preco_venda is null or preco_venda > 0),
  exibir_preco_original boolean not null default true,
  origem_sugestao text,
  status text not null default 'capturada' check (status in ('capturada','revisada','etiquetada','conciliada','descartada')),
  peca_id uuid references catalogo.cad_peca(id),
  variacao_id uuid references catalogo.cad_variacao(id),
  item_id uuid references compra.mov_entrada_item(id),
  criado_por text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (recebimento_id, seq)
);
create index if not exists mov_recebimento_captura_cb on compra.mov_recebimento_captura (empresa_id, codigo_barras);
alter table compra.mov_recebimento_captura enable row level security;

create table if not exists compra.rel_captura_unidade (
  captura_id uuid not null references compra.mov_recebimento_captura(id),
  unidade_id uuid not null unique references catalogo.cad_unidade(id),
  primary key (captura_id, unidade_id)
);
alter table compra.rel_captura_unidade enable row level security;

-- 7) fotos de etiqueta: bucket PRIVADO (mostram preço de fábrica)
insert into storage.buckets (id, name, public) values ('recebimento-fotos', 'recebimento-fotos', false)
on conflict (id) do nothing;

create policy recebimento_fotos_inserir on storage.objects for insert to authenticated
  with check (bucket_id = 'recebimento-fotos' and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and (select api.tem_papel(((storage.foldername(name))[1])::uuid, array['admin','gestor','rentabilidade','expedicao'])));
create policy recebimento_fotos_ler on storage.objects for select to authenticated
  using (bucket_id = 'recebimento-fotos' and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and (select api.tem_papel(((storage.foldername(name))[1])::uuid, array['admin','gestor','rentabilidade','expedicao'])));
create policy recebimento_fotos_apagar on storage.objects for delete to authenticated
  using (bucket_id = 'recebimento-fotos' and (storage.foldername(name))[1] ~ '^[0-9a-f-]{36}$'
    and (select api.tem_papel(((storage.foldername(name))[1])::uuid, array['admin','gestor'])));
;
