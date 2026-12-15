-- 0099f: manter fresca a nota (e o vendedor) dos pedidos que aguardam despacho.
-- Causa do problema (14/12): bling.cad_pedido.nfe_bling_id e vendedor_id vêm só do DETALHE do pedido, e o detalhe era lido
-- uma vez só (quando o pedido aparecia). A lista do Bling não traz a nota. Assim, um pedido faturado depois continuava
-- "sem nota" no CRM e entrava na fila de consolidação (ex.: #45376 e #45433 da Daiane).
-- Correção: a cada 5 minutos, reenfileira (até 60) a releitura do detalhe dos candidatos a despacho com detalhe com mais de 2 h
-- (lote do pedido é 3 a cada 5 s e o Bling devolve 429 quando passa do limite, por isso o teto).
-- O job_vendas já processa a fila (prioridade 2: depois das listas, antes dos detalhes novos) e o processar_vendas
-- atualiza cad_pedido a cada 3 minutos.
create or replace function bling.job_redetalhar_despacho(p_limite int default 60) returns int
language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; v_k int; e record;
begin
  for e in select l.empresa_id from bling.cfg_leitura l where l.recurso = 'pedido' loop
    insert into bling.fila_leitura (empresa_id, recurso, tipo, chave, prioridade)
    select e.empresa_id, 'pedido', 'detalhe', p.bling_id, 2
      from bling.cad_pedido p
      left join bling.cfg_consolidacao c on c.empresa_id = p.empresa_id
      left join bling.raw_pedido d on d.empresa_id = p.empresa_id and d.bling_id = p.bling_id and d.nivel = 'detalhe'
     where p.empresa_id = e.empresa_id and coalesce(p.nfe_bling_id, 0) = 0
       and p.situacao_id = any(coalesce(c.situacoes_origem, array[9,79542,79543]::bigint[]))
       and p.data >= current_date - coalesce(c.dias, 30)
       and (d.lido_em is null or d.lido_em < now() - interval '2 hours')
     order by d.lido_em nulls first
     limit p_limite
    on conflict (empresa_id, recurso, tipo, chave) do update
      set status = 'pendente', tentativas = 0, erro = null, prioridade = 2
      where bling.fila_leitura.status in ('ok', 'erro');
    get diagnostics v_k = row_count;
    v_n := v_n + v_k;
  end loop;
  return v_n;
end $$;
revoke all on function bling.job_redetalhar_despacho(int) from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'bling-redetalhar-despacho';
select cron.schedule('bling-redetalhar-despacho', '*/5 * * * *', 'select bling.job_redetalhar_despacho()');
