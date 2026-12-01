-- 0098b (pedido 049, fase 4): compra da etiqueta no provedor, com o remetente da loja e o
-- payload do carrinho montado aqui no banco — o worker só assina e envia.
-- (A mensagem de erro de integração desligada foi corrigida logo depois de aplicar: este arquivo já traz a versão boa.)

alter table venda.cfg_expedicao
  add column remetente_nome text, add column remetente_documento text, add column remetente_ie text,
  add column remetente_cep text, add column remetente_logradouro text, add column remetente_numero text,
  add column remetente_complemento text, add column remetente_bairro text,
  add column remetente_municipio text, add column remetente_uf text,
  add column remetente_telefone text, add column remetente_email text;

create table venda.mov_etiqueta_envio (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references crm.cad_empresa(id),
  expedicao_id uuid not null unique references venda.mov_expedicao(id) on delete cascade,
  provedor text not null default 'melhor_envio',
  pedido_externo_id text, protocolo text, compra_protocolo text,
  estado text not null default 'solicitada'
    check (estado in ('solicitada','no_carrinho','paga','gerada','impressa','postada','cancelada','erro')),
  custo numeric(12,2) check (custo >= 0),
  etiqueta_url text, codigo_rastreio text, url_rastreio text,
  bruto jsonb, erro text,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
alter table venda.mov_etiqueta_envio enable row level security;
revoke all on venda.mov_etiqueta_envio from anon, authenticated;

-- tudo que o carrinho do Melhor Envio exige, montado a partir do envio conferido
create or replace function venda.etiqueta_payload(p_expedicao uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_expedicao; e crm.cad_parceiro_endereco; v_nome text; v_cpf text; v_fone text;
begin
  select * into x from venda.mov_expedicao where id = p_expedicao;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  select * into c from venda.cfg_expedicao where empresa_id = x.empresa_id;
  select * into e from crm.cad_parceiro_endereco where id = x.endereco_id;
  select nome into v_nome from crm.cad_parceiro where id = x.parceiro_id;
  select d.ultimos_digitos into v_cpf from crm.cad_parceiro_documento d where d.parceiro_id = x.parceiro_id and d.tipo = 'cpf' limit 1;
  select ct.valor into v_fone from crm.cad_parceiro_contato ct
   where ct.parceiro_id = x.parceiro_id and ct.tipo in ('whatsapp','telefone') order by ct.principal desc nulls last limit 1;
  return jsonb_build_object(
    'expedicao_id', x.id, 'numero', x.numero, 'servico', x.servico, 'provedor', x.provedor_frete,
    'servico_id', (select q.servico_id from venda.mov_cotacao_frete q where q.id = x.cotacao_id),
    'from', jsonb_build_object('name', c.remetente_nome, 'document', null, 'company_document', c.remetente_documento,
      'state_register', coalesce(nullif(c.remetente_ie, ''), 'ISENTO'), 'postal_code', c.remetente_cep,
      'address', c.remetente_logradouro, 'number', c.remetente_numero, 'complement', c.remetente_complemento,
      'district', c.remetente_bairro, 'city', c.remetente_municipio, 'state_abbr', c.remetente_uf,
      'country_id', 'BR', 'phone', c.remetente_telefone, 'email', c.remetente_email),
    'to', jsonb_build_object('name', v_nome, 'postal_code', e.cep, 'address', e.logradouro, 'number', e.numero,
      'complement', e.complemento, 'district', e.bairro, 'city', e.municipio, 'state_abbr', e.uf,
      'country_id', 'BR', 'phone', v_fone),
    'to_documento_ultimos', v_cpf,
    'volumes', jsonb_build_array(jsonb_build_object('height', x.altura_cm, 'width', x.largura_cm,
      'length', x.comprimento_cm, 'weight', round(x.peso_g::numeric / 1000, 3))),
    'products', coalesce((select jsonb_agg(jsonb_build_object('name', pi.descricao, 'quantity', '1',
        'unitary_value', to_char(pi.valor_unitario, 'FM999999990.00')))
      from venda.rel_expedicao_pedido rp join venda.mov_pedido_item pi on pi.pedido_id = rp.pedido_id
     where rp.expedicao_id = x.id), '[]'::jsonb),
    'insurance_value', (select coalesce(sum(pi.valor_unitario), 0)
      from venda.rel_expedicao_pedido rp join venda.mov_pedido_item pi on pi.pedido_id = rp.pedido_id where rp.expedicao_id = x.id));
end $$;
revoke all on function venda.etiqueta_payload(uuid) from public, anon, authenticated;

create or replace function api.expedicao_comprar_etiqueta(p_empresa uuid, p_expedicao uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_expedicao; et venda.mov_etiqueta_envio; v_prov text; v_modo text;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  select * into x from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa for update;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  -- a regra do pedido 048 vale também para gastar na carteira: só compra etiqueta com o frete resolvido
  if x.estado <> 'pronta' then
    raise exception 'a etiqueta só é comprada depois do frete pago ou marcado como grátis (situação: %)', x.estado using errcode = '22023';
  end if;
  if x.peso_g is null then raise exception 'o envio está sem peso conferido' using errcode = '22023'; end if;
  if x.endereco_id is null then raise exception 'a cliente está sem endereço de entrega' using errcode = '22023'; end if;
  if not exists (select 1 from crm.cad_parceiro_documento d where d.parceiro_id = x.parceiro_id and d.tipo = 'cpf') then
    raise exception 'o Melhor Envio exige o CPF da destinatária: cadastre em Parceiros antes de comprar a etiqueta' using errcode = '22023';
  end if;
  select * into c from venda.cfg_expedicao where empresa_id = p_empresa;
  if coalesce(c.remetente_cep, '') = '' or coalesce(c.remetente_nome, '') = '' then
    raise exception 'informe o remetente da loja em Expedição → Configuração' using errcode = '22023';
  end if;
  select p.provedor into v_prov from venda.cfg_frete_provedor p
   where p.empresa_id = p_empresa and p.emitir and p.provedor = coalesce(x.provedor_frete, 'melhor_envio') limit 1;
  if v_prov is null then raise exception 'nenhum provedor habilitado a emitir etiqueta para este envio' using errcode = '22023'; end if;
  select modo into v_modo from engine.cfg_integracao where empresa_id = p_empresa and integracao = v_prov;
  if coalesce(v_modo, 'desligado') = 'desligado' then
    raise exception 'ligue a integração % em Integrações → Fretes antes de comprar a etiqueta', v_prov using errcode = '22023';
  end if;
  select * into et from venda.mov_etiqueta_envio where expedicao_id = x.id;
  if et.id is not null and et.estado not in ('cancelada','erro') then
    raise exception 'este envio já tem etiqueta (situação: %)', et.estado using errcode = '22023';
  end if;
  insert into venda.mov_etiqueta_envio (empresa_id, expedicao_id, provedor, estado)
  values (p_empresa, x.id, v_prov, 'solicitada')
  on conflict (expedicao_id) do update set provedor = excluded.provedor, estado = 'solicitada', erro = null, atualizado_em = now();
  perform engine.enfileirar(p_empresa, v_prov, 'comprar_etiqueta',
    'etiqueta:' || x.id || ':' || extract(epoch from now())::bigint, 'expedicao', x.id::text,
    jsonb_build_object('expedicao_id', x.id), 0);
  return jsonb_build_object('estado', 'solicitada');
end $$;

create or replace function api.expedicao_etiqueta(p_empresa uuid, p_expedicao uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare et venda.mov_etiqueta_envio;
begin
  perform api._exigir(p_empresa, array['admin','gestor','suporte','expedicao','financeiro','leitura']);
  select e.* into et from venda.mov_etiqueta_envio e join venda.mov_expedicao x on x.id = e.expedicao_id
   where e.expedicao_id = p_expedicao and x.empresa_id = p_empresa;
  if et.id is null then return 'null'::jsonb; end if;
  return jsonb_build_object('estado', et.estado, 'provedor', et.provedor, 'protocolo', et.protocolo,
    'custo', et.custo, 'etiqueta_url', et.etiqueta_url, 'codigo_rastreio', et.codigo_rastreio,
    'url_rastreio', et.url_rastreio, 'erro', et.erro, 'atualizado_em', et.atualizado_em);
end $$;

create or replace function api.expedicao_cancelar_etiqueta(p_empresa uuid, p_expedicao uuid, p_motivo text) returns void
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; et venda.mov_etiqueta_envio;
begin
  perform api._exigir(p_empresa, array['admin','gestor','expedicao']);
  select * into x from venda.mov_expedicao where id = p_expedicao and empresa_id = p_empresa;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  if length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'informe o motivo' using errcode = '22023'; end if;
  select * into et from venda.mov_etiqueta_envio where expedicao_id = x.id;
  if et.id is null then raise exception 'este envio não tem etiqueta' using errcode = 'P0002'; end if;
  if et.estado in ('postada','cancelada') then
    raise exception 'etiqueta % não pode ser cancelada', et.estado using errcode = '22023';
  end if;
  perform engine.enfileirar(p_empresa, et.provedor, 'cancelar_etiqueta',
    'etiqueta-cancelar:' || x.id || ':' || extract(epoch from now())::bigint, 'expedicao', x.id::text,
    jsonb_build_object('expedicao_id', x.id, 'motivo', btrim(p_motivo)), 0);
end $$;

-- o worker escreve aqui o que o provedor devolveu; quando a etiqueta é paga, o custo vira contas a pagar
create or replace function api.svc_etiqueta_registrar(p_expedicao uuid, p_dados jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; c venda.cfg_expedicao; et venda.mov_etiqueta_envio;
  v_custo numeric; v_estado text; v_tit uuid; v_cr uuid;
begin
  select * into x from venda.mov_expedicao where id = p_expedicao for update;
  if x.id is null then raise exception 'envio não encontrado' using errcode = 'P0002'; end if;
  v_estado := coalesce(nullif(p_dados ->> 'estado', ''), 'erro');
  v_custo := nullif(p_dados ->> 'custo', '')::numeric;
  update venda.mov_etiqueta_envio set
    estado = v_estado,
    pedido_externo_id = coalesce(nullif(p_dados ->> 'pedido_externo_id', ''), pedido_externo_id),
    protocolo = coalesce(nullif(p_dados ->> 'protocolo', ''), protocolo),
    compra_protocolo = coalesce(nullif(p_dados ->> 'compra_protocolo', ''), compra_protocolo),
    custo = coalesce(v_custo, custo),
    etiqueta_url = coalesce(nullif(p_dados ->> 'etiqueta_url', ''), etiqueta_url),
    codigo_rastreio = coalesce(nullif(p_dados ->> 'codigo_rastreio', ''), codigo_rastreio),
    url_rastreio = coalesce(nullif(p_dados ->> 'url_rastreio', ''), url_rastreio),
    erro = nullif(p_dados ->> 'erro', ''), bruto = coalesce(p_dados -> 'bruto', bruto), atualizado_em = now()
   where expedicao_id = x.id
   returning * into et;
  if et.id is null then raise exception 'etiqueta não encontrada para este envio' using errcode = 'P0002'; end if;

  -- custo confirmado e ainda sem título a pagar: lança a despesa, já baixada (a carteira do provedor pagou)
  if v_custo is not null and v_custo > 0 and x.titulo_pagar_id is null and v_estado in ('paga','gerada','impressa','postada') then
    select * into c from venda.cfg_expedicao where empresa_id = x.empresa_id;
    v_cr := coalesce(c.cr_custo_frete_id, (select r.id from financeiro.cad_centro_resultado r where r.empresa_id = x.empresa_id and r.codigo = '2.03'));
    if c.natureza_custo_frete_id is not null and v_cr is not null and c.parceiro_transportadora_id is not null then
      v_tit := financeiro._novo_titulo(x.empresa_id,
        jsonb_build_object('tipo', 'D', 'parceiro_id', c.parceiro_transportadora_id, 'vencimento', financeiro._hoje(),
          'valor_original', v_custo, 'origem_tipo', 'expedicao', 'documento', et.protocolo,
          'historico', 'Postagem do envio ' || coalesce(x.numero::text, '') || coalesce(' · ' || et.codigo_rastreio, '')),
        jsonb_build_array(jsonb_build_object('natureza_id', c.natureza_custo_frete_id, 'cr_id', v_cr, 'percentual', 100)));
      insert into financeiro.mov_baixa (empresa_id, titulo_id, tipo, data, valor_principal, conta_id, historico)
      values (x.empresa_id, v_tit, 'normal', financeiro._hoje(), v_custo, c.conta_frete_id,
              'Etiqueta do envio ' || coalesce(x.numero::text, '') || ' debitada na carteira ' || et.provedor);
      update venda.mov_expedicao set titulo_pagar_id = v_tit where id = x.id;
    else
      perform engine.abrir_revisao(x.empresa_id, 'custo_frete_sem_configuracao', 'expedicao', x.id::text,
        'etiqueta paga sem natureza, centro de resultado ou transportadora configurados', 'media',
        jsonb_build_object('custo', v_custo));
    end if;
  end if;
  update venda.mov_expedicao set custo_frete = coalesce(v_custo, custo_frete),
         transportadora = coalesce(transportadora, et.bruto ->> 'transportadora'), atualizado_em = now() where id = x.id;
  return jsonb_build_object('estado', v_estado, 'titulo_pagar_id', v_tit);
end $$;

insert into engine.cfg_politica_acao (empresa_id, integracao, tipo, modo, limite_por_hora)
select id, 'melhor_envio', 'comprar_etiqueta', 'automatico', 60 from crm.cad_empresa
on conflict (empresa_id, integracao, tipo) do nothing;
insert into engine.cfg_politica_acao (empresa_id, integracao, tipo, modo, limite_por_hora)
select id, 'melhor_envio', 'cancelar_etiqueta', 'automatico', 60 from crm.cad_empresa
on conflict (empresa_id, integracao, tipo) do nothing;

revoke all on function api.expedicao_comprar_etiqueta(uuid, uuid), api.expedicao_etiqueta(uuid, uuid),
  api.expedicao_cancelar_etiqueta(uuid, uuid, text), api.svc_etiqueta_registrar(uuid, jsonb) from public, anon, authenticated;
grant execute on function api.expedicao_comprar_etiqueta(uuid, uuid), api.expedicao_etiqueta(uuid, uuid),
  api.expedicao_cancelar_etiqueta(uuid, uuid, text) to authenticated;
