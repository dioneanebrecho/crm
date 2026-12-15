-- 0100f: tela "Pedidos" no menu e na matriz de permissões.
insert into crm.cad_tela (tela, rotulo, grupo, ordem, situacao, nivel_max, aplicacao, descricao)
values ('pedidos', 'Pedidos', 'Vendas e expedição', 125, 'ativa', 'editar', 'tela',
        'Pedidos nascidos no CRM (live, link, WhatsApp e manual): status, financeiro, peças reservadas e pedido manual')
on conflict (tela) do nothing;
insert into crm.cfg_permissao_tela (empresa_id, tela, papel, nivel)
select e.id, 'pedidos', x.papel, x.nivel from crm.cad_empresa e
cross join (values ('gestor','editar'), ('suporte','editar'), ('apresentadora','editar'), ('financeiro','editar'),
                   ('expedicao','ver'), ('leitura','ver')) x(papel, nivel)
on conflict do nothing;
