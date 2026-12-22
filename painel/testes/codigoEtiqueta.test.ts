// node --experimental-strip-types --test testes/codigoEtiqueta.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { codigoDoEndereco, codigoLido, linkDaUnidade } from '../src/codigoEtiqueta.ts'

test('o link do QR volta ao código da unidade', () => {
  for (const c of ['305672-42-001', '4043131-P-001', 'VES-014-M-001']) {
    assert.equal(codigoLido(linkDaUnidade(c)), c)
    assert.equal(codigoDoEndereco(new URL(linkDaUnidade(c)).hash), c)
  }
})
test('leitor USB com o teclado trocado e tudo em maiúsculas', () => {
  assert.equal(codigoLido('httpsÇ;;crm.evoconecta.io;#p=305672-42-001'), '305672-42-001')
  assert.equal(codigoLido('HTTPS://CRM.EVOCONECTA.IO/#P=305672-42-001'), '305672-42-001')
})
test('etiqueta antiga, número curto e busca por nome não mudam', () => {
  for (const t of ['305672-42-001', '1234', 'tenis osklen ', 'https://crm.evoconecta.io/vitrine/p/abc123']) assert.equal(codigoLido(t), t)
})
test('outros endereços do painel não abrem a consulta', () => {
  for (const h of ['', '#pecas', '#agenda?c=1', '#convite=abc', '#p=', '#p=<script>']) assert.equal(codigoDoEndereco(h), null)
})
