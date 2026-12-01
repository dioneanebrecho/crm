-- 0098d (pedido 049, fase 4): variante de serviço do "entregue", para o webhook da transportadora.
-- O webhook não tem usuário logado, então não pode passar por api._exigir; a regra de negócio é a mesma.
create or replace function api.svc_expedicao_entregue(p_expedicao uuid, p_em timestamptz default null) returns text
language plpgsql security definer set search_path = '' as $$
declare x venda.mov_expedicao; v_em timestamptz;
begin
  select * into x from venda.mov_expedicao where id = p_expedicao for update;
  if x.id is null then return 'envio_desconhecido'; end if;
  if x.estado <> 'enviada' then return 'ignorado_situacao_' || x.estado; end if;
  v_em := least(coalesce(p_em, now()), now());
  if v_em < x.enviada_em then v_em := x.enviada_em; end if;
  update venda.mov_expedicao set estado = 'entregue', entregue_em = v_em, atualizado_em = now() where id = x.id;
  update venda.mov_envio set estado = 'entregue', entregue_em = v_em where expedicao_id = x.id;
  insert into venda.mov_evento_rastreio (envio_id, estado, descricao, ocorrido_em, fonte)
  select e.id, 'entregue', 'Entrega confirmada pela transportadora', v_em, 'transportadora'
    from venda.mov_envio e where e.expedicao_id = x.id
  on conflict do nothing;
  update venda.mov_pedido set estado = 'entregue', atualizado_em = now()
   where id in (select pedido_id from venda.rel_expedicao_pedido where expedicao_id = x.id) and estado <> 'cancelado';
  return 'ok';
end $$;
revoke all on function api.svc_expedicao_entregue(uuid, timestamptz) from public, anon, authenticated;
