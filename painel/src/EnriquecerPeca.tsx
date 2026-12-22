// "Enriquecer com o fornecedor" na ficha da peça: busca no site e na planilha do fornecedor (mesmo diálogo do recebimento),
// mostra o que muda (vazio → novo; já preenchido → manter ou trocar) e aplica com api.peca_enriquecer (0107a).
import { useMemo, useState } from 'react'
import { brl } from './api'
import { apiRecebimento, type DadosPecaFornecedor, type EnriquecerPeca as Dados } from './apiRecebimento'
import { ModalSite, tamanhoDoSite, type EscolhaSite } from './pages/Recebimento'
import { tamLabel } from './tamanhos'
import { Modal, useCarregar } from './ui'
import type { Contexto } from './App'

type Escolha = 'aplicar' | 'manter' | 'trocar'
interface Linha { chave: string; rotulo: string; atual: string | null; novo: string; escolha: Escolha; longo?: boolean }

const CSS = `
.enr { display: grid; gap: .6rem; }
.enr .ln { border: 1px solid var(--borda); border-radius: 12px; padding: .6rem .7rem; display: grid; gap: .35rem; background: var(--card); }
.enr .ln .cab { display: flex; justify-content: space-between; align-items: center; gap: .5rem; flex-wrap: wrap; }
.enr .ln .cab strong { font-size: .95rem; }
.enr .ln .val { font-size: .88rem; white-space: pre-line; overflow-wrap: anywhere; }
.enr .ln .val.longo { max-height: 9rem; overflow: auto; }
.enr .ln .antes { color: var(--mudo); text-decoration: line-through; }
.enr .tag { font-size: .72rem; padding: .1rem .5rem; border-radius: 999px; background: rgba(92,201,138,.16); color: var(--ok); font-weight: 700; }
.enr .seg { display: inline-flex; border: 1px solid var(--borda); border-radius: 999px; overflow: hidden; }
.enr .seg button { border: 0; border-radius: 0; padding: .35rem .8rem; min-height: 40px; background: transparent; color: var(--txt); }
.enr .seg button.sel { background: var(--marca); color: #fff; }
.enr .fotos { display: flex; gap: .4rem; flex-wrap: wrap; }
.enr .fotos img { width: 64px; height: 84px; object-fit: cover; border-radius: 6px; }
.enr .acoes { position: sticky; bottom: 0; background: var(--fundo, var(--card)); padding: .6rem 0 .2rem; display: flex; gap: .5rem; justify-content: flex-end; }
.enr .acoes button { min-height: 48px; }
@media (max-width: 480px) { .enr .acoes { flex-direction: column-reverse; } .enr .acoes button { width: 100%; } }
`

export default function EnriquecerPeca({ ctx, peca, onFechar, onFeito }: { ctx: Contexto; peca: string; onFechar: () => void; onFeito: () => void }) {
  const { dados, erro } = useCarregar(() => apiRecebimento.pecaDadosFornecedor(ctx.empresa, peca), [ctx.empresa, peca])
  const [escolha, setEscolha] = useState<EscolhaSite | null>(null)
  if (erro) return <Modal titulo="Enriquecer com o fornecedor" onFechar={onFechar}><div className="erro">{erro}</div></Modal>
  if (!dados) return <Modal titulo="Enriquecer com o fornecedor" onFechar={onFechar}><p className="mudo">Carregando…</p></Modal>
  if (!escolha) {
    const ean = dados.variacoes.flatMap((v) => v.eans).find((c) => /^\d{8,14}$/.test(c)) ?? ''
    return <ModalSite ctx={ctx} destino={{ peca }} titulo={`Enriquecer: ${dados.nome}`} parceiro={dados.fornecedores.length === 1 ? dados.fornecedores[0].id : null}
      termoInicial={dados.referencia_fabricante || dados.nome} codigo={ean} onEscolher={setEscolha} onFechar={onFechar} />
  }
  return <Previa ctx={ctx} dados={dados} escolha={escolha} onVoltar={() => setEscolha(null)} onFechar={onFechar} onFeito={onFeito} />
}

function Previa({ ctx, dados, escolha, onVoltar, onFechar, onFeito }: {
  ctx: Contexto; dados: DadosPecaFornecedor; escolha: EscolhaSite; onVoltar: () => void; onFechar: () => void; onFeito: () => void
}) {
  const c = escolha.candidato
  const link = c.url.startsWith('planilha:') ? '' : c.url
  const orig = escolha.preco_original
  const inicial = useMemo(() => {
    const l: Linha[] = []
    const campo = (chave: string, rotulo: string, atual: string | null, novo: string | null | undefined, longo = false) => {
      const n = (novo ?? '').trim()
      if (!n || n === (atual ?? '').trim()) return
      l.push({ chave, rotulo, atual: atual?.trim() || null, novo: n, escolha: atual?.trim() ? 'manter' : 'aplicar', longo })
    }
    campo('descricao', 'Descrição', dados.descricao, c.descricao, true)
    campo('referencia_fabricante', 'Referência do fabricante', dados.referencia_fabricante, c.referencia)
    campo('url_fabricante', 'Página do produto', dados.url_fabricante, link)
    for (const v of dados.variacoes) {
      const sku = c.skus.find((k) => tamanhoDoSite(k.tamanho) === tamanhoDoSite(v.tamanho))
      if (orig != null && orig !== v.preco_original)
        l.push({ chave: `preco:${v.tamanho}`, rotulo: `Preço original · ${tamLabel(v.tamanho)}`, atual: v.preco_original != null ? brl(v.preco_original) : null,
          novo: brl(orig), escolha: v.preco_original != null ? 'manter' : 'aplicar' })
      if (sku?.ean && !v.eans.includes(sku.ean))
        l.push({ chave: `ean:${v.tamanho}`, rotulo: `Código de barras · ${tamLabel(v.tamanho)}`, atual: null, novo: sku.ean, escolha: 'aplicar' })
    }
    return l
  }, [dados, c, link, orig])
  const [linhas, setLinhas] = useState<Linha[]>(inicial)
  const copiadas = escolha.fotos.filter((f) => f.catalogo).map((f) => ({ url: f.path, path: f.catalogo }))
  const [comFotos, setComFotos] = useState(copiadas.length > 0)
  const [gravando, setGravando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [feito, setFeito] = useState<string | null>(null)
  const mudar = (chave: string, e: Escolha) => setLinhas((l) => l.map((x) => (x.chave === chave ? { ...x, escolha: e } : x)))
  const vao = linhas.filter((x) => x.escolha !== 'manter')

  async function aplicar() {
    setGravando(true); setErro(null)
    const sel = (k: string) => vao.find((x) => x.chave === k)
    const d: Dados = { fornecedor_parceiro_id: escolha.parceiro, preco_original_fonte: escolha.fonte }
    if (sel('descricao')) d.descricao = sel('descricao')!.novo
    if (sel('referencia_fabricante')) d.referencia_fabricante = sel('referencia_fabricante')!.novo
    if (sel('url_fabricante')) d.url_fabricante = sel('url_fabricante')!.novo
    if (comFotos && copiadas.length) d.fotos = copiadas
    d.variacoes = dados.variacoes.map((v) => ({ tamanho: v.tamanho, preco_original: sel(`preco:${v.tamanho}`) ? orig : null, ean: sel(`ean:${v.tamanho}`)?.novo ?? null }))
      .filter((v) => v.preco_original != null || v.ean)
    // trocar algo já preenchido (ou acrescentar fotos a quem já tem) pede sobrescrever; o que ficou em "manter" nem é enviado
    const sobrescrever = vao.some((x) => x.escolha === 'trocar') || (!!d.fotos && dados.fotos.length > 0)
    try {
      const r = await apiRecebimento.pecaEnriquecer(ctx.empresa, dados.id, d, sobrescrever)
      const n = r.alterados.length
      setFeito(n ? `Peça atualizada: ${r.alterados.map((a) => NOMES[a] ?? a).join(', ')}.` : 'Nada mudou: a peça já tinha esses dados.')
      onFeito()
    } catch (e) { setErro((e as Error).message) } finally { setGravando(false) }
  }

  return (
    <Modal titulo={`Enriquecer: ${dados.nome}`} larga onFechar={onFechar}>
      <style>{CSS}</style>
      <div className="enr">
        <p className="sub" style={{ margin: 0 }}>{c.origem === 'planilha' ? 'Da planilha' : 'Do site'} do fornecedor: <strong>{c.nome}</strong>{c.referencia ? ` · ref. ${c.referencia}` : ''}.
          O que está vazio na peça é preenchido; o que já existe fica como está, a não ser que você escolha trocar.</p>
        {feito ? <div className="aviso ok" role="status">{feito}</div> : (
          <>
            {linhas.length === 0 && copiadas.length === 0 && <div className="aviso">O fornecedor não tem nada além do que a peça já tem.</div>}
            {linhas.map((x) => (
              <div key={x.chave} className="ln">
                <div className="cab"><strong>{x.rotulo}</strong>
                  {x.atual == null
                    ? <label className="chk"><input type="checkbox" checked={x.escolha === 'aplicar'} onChange={(e) => mudar(x.chave, e.target.checked ? 'aplicar' : 'manter')} /> <span className="tag">novo</span></label>
                    : <span className="seg" role="group" aria-label={x.rotulo}>
                        <button type="button" className={x.escolha === 'manter' ? 'sel' : ''} onClick={() => mudar(x.chave, 'manter')}>Manter</button>
                        <button type="button" className={x.escolha === 'trocar' ? 'sel' : ''} onClick={() => mudar(x.chave, 'trocar')}>Trocar</button></span>}
                </div>
                {x.atual != null && <div className={`val antes${x.longo ? ' longo' : ''}`}>{x.atual}</div>}
                <div className={`val${x.longo ? ' longo' : ''}`}>{x.novo}</div>
              </div>))}
            {copiadas.length > 0 && (
              <div className="ln">
                <div className="cab"><strong>Fotos ({copiadas.length})</strong>
                  <label className="chk"><input type="checkbox" checked={comFotos} onChange={(e) => setComFotos(e.target.checked)} /> {dados.fotos.length ? `acrescentar às ${dados.fotos.length} da peça` : <span className="tag">novo</span>}</label></div>
                <div className="fotos">{copiadas.map((f) => <img key={f.url} src={f.url} alt="" loading="lazy" />)}</div>
              </div>)}
            {escolha.aviso && <div className="aviso">{escolha.aviso}</div>}
            {erro && <div className="erro" role="alert">{erro}</div>}
          </>)}
        <div className="acoes">
          {feito ? <button type="button" onClick={onFechar}>Fechar</button> : <>
            <button type="button" className="sec" onClick={onVoltar} disabled={gravando}>← Escolher outro produto</button>
            <button type="button" onClick={() => void aplicar()} disabled={gravando || (vao.length === 0 && !(comFotos && copiadas.length))}>
              {gravando ? 'Aplicando…' : `Aplicar${vao.length + (comFotos && copiadas.length ? 1 : 0) ? ` (${vao.length + (comFotos && copiadas.length ? 1 : 0)})` : ''}`}</button></>}
        </div>
      </div>
    </Modal>
  )
}

const NOMES: Record<string, string> = {
  descricao: 'descrição', referencia_fabricante: 'referência', url_fabricante: 'página do produto', fotos: 'fotos',
  preco_original: 'preço original', codigos_barras: 'códigos de barras',
}
