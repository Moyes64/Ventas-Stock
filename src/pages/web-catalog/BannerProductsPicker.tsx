import { useMemo, useState } from 'react'
import type { WebBannerProductOffer, WebCategory, WebProduct } from '../../types/ipc'
import { formatDate } from '../../lib/date'
import BannerPhotoMap, { MAX_PHOTOS } from './BannerPhotoMap'

interface Props {
  products: WebProduct[]
  categories: WebCategory[]
  value: WebBannerProductOffer[]
  /** Con ocasión y sin imagen propia: el banner lleva las fotos de los primeros productos */
  showPhotos: boolean
  onChange: (value: WebBannerProductOffer[]) => void
}

const regularPrice = (p: WebProduct) => p.webPrice ?? p.productPrice
const money = (n: number) => `$ ${Math.round(n).toLocaleString('es-AR')}`

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Precio con descuento, redondeado hacia arriba a centenas (como el resto de los precios). */
function discounted(regular: number, pct: number): number | null {
  const price = Math.ceil(Math.round(regular * (100 - pct)) / 10000) * 100
  return price > 0 && price < regular ? price : null
}

/** Productos de una promoción: buscador para elegirlos y precio de oferta de cada uno. */
export default function BannerProductsPicker({ products, categories, value, showPhotos, onChange }: Props) {
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState<number | null>(null)
  const [pct, setPct] = useState('')

  const byId = useMemo(() => new Map(products.map(p => [p.productId, p])), [products])
  const selected = new Set(value.map(o => o.productId))

  // Pueden salir con foto en el banner los que tienen stock y foto; salen los primeros
  const candidates = showPhotos
    ? value.flatMap(o => {
        const p = byId.get(o.productId)
        return p && p.productStock > 0 && p.images.length > 0 ? [p] : []
      })
    : []
  const firstId = candidates[0]?.productId ?? value[0]?.productId

  /** Intercambia dos productos; los demás conservan su lugar (y su bola) */
  function swap(id: number, otherId: number) {
    const a = value.find(o => o.productId === id)
    const b = value.find(o => o.productId === otherId)
    if (a && b) onChange(value.map(o => o === a ? b : o === b ? a : o))
  }

  const results = products.filter(p =>
    (categoryId === null || p.webCategoryId === categoryId) &&
    normalize(`${p.productName} ${p.productSku}`).includes(normalize(search.trim()))
  )
  const addable = results.filter(p => !selected.has(p.productId))

  function add(list: WebProduct[]) {
    onChange([...value, ...list.map(p => ({ productId: p.productId, offerPrice: null }))])
  }

  function toggle(p: WebProduct) {
    if (selected.has(p.productId)) onChange(value.filter(o => o.productId !== p.productId))
    else add([p])
  }

  function applyPct() {
    const n = parseFloat(pct)
    if (!(n > 0 && n < 100)) return
    onChange(value.map(o => {
      const p = byId.get(o.productId)
      return p ? { ...o, offerPrice: discounted(regularPrice(p), n) } : o
    }))
  }

  return (
    <div style={{ background: '#f8fafc', border: '1px solid var(--color-border)', borderRadius: 8, padding: 10, marginBottom: 14 }}>
      <label className="label">🎁 Productos de la promoción ({value.length})</label>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <input className="input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar por nombre o SKU" />
        <select className="select" value={categoryId ?? ''} onChange={e => setCategoryId(e.target.value ? parseInt(e.target.value) : null)}>
          <option value="">Todas las categorías</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <div style={{ maxHeight: 190, overflowY: 'auto', margin: '8px 0', background: '#fff', border: '1px solid var(--color-border)', borderRadius: 6 }}>
        {results.map(p => (
          <label key={p.productId} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '5px 8px', fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={selected.has(p.productId)} onChange={() => toggle(p)} />
            <span style={{ flex: 1 }}>{p.productName}</span>
            {p.productStock <= 0 && <small style={{ color: 'var(--color-danger)' }}>sin stock</small>}
            <small className="muted">{money(regularPrice(p))}</small>
          </label>
        ))}
        {results.length === 0 && <p className="field-hint" style={{ padding: 8 }}>No hay productos publicados que coincidan.</p>}
      </div>
      {addable.length > 0 && (search.trim() !== '' || categoryId !== null) && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => add(addable)}>
          + Agregar los {addable.length} que se ven
        </button>
      )}

      {value.length > 0 && (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0 6px' }}>
            <input className="input" type="number" min={1} max={99} style={{ width: 80 }} value={pct}
              onChange={e => setPct(e.target.value)} placeholder="%" />
            <button type="button" className="btn btn-ghost btn-sm" onClick={applyPct}
              disabled={!(parseFloat(pct) > 0 && parseFloat(pct) < 100)}>
              Aplicar % de descuento a todos
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(value.map(o => ({ ...o, offerPrice: null })))}>
              Sin descuento
            </button>
          </div>
          {showPhotos && <BannerPhotoMap candidates={candidates} onSwap={swap} />}
          {showPhotos && (
            <p className="field-hint" style={{ margin: '0 0 6px' }}>
              Los que tienen 📷 salen con foto en el banner (hasta {MAX_PHOTOS}), con el número de su bola.
              Con ⬆ el producto pasa a la bola grande. Todos aparecen en la página de la promoción.
            </p>
          )}
          <div style={{ maxHeight: 260, overflowY: 'auto' }}>
            {value.map(o => {
              const p = byId.get(o.productId)
              const regular = p ? regularPrice(p) : 0
              const index = candidates.findIndex(c => c.productId === o.productId)
              const photo = index < MAX_PHOTOS ? index + 1 : 0
              const invalid = p !== undefined && o.offerPrice !== null && !(o.offerPrice > 0 && o.offerPrice < regular)
              return (
                <div key={o.productId} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', borderTop: '1px solid var(--color-border)' }}>
                  <div style={{ flex: 1, fontSize: 13, lineHeight: 1.25 }}>
                    {photo > 0 && <strong title="Sale con foto en el banner">📷 {photo} · </strong>}
                    {p?.productName ?? `Producto #${o.productId} (ya no está publicado)`}
                    {p && (
                      <small className="muted" style={{ display: 'block' }}>
                        Normal {money(regular)}
                        {o.offerPrice !== null && !invalid && ` · -${Math.round((1 - o.offerPrice / regular) * 100)}%`}
                        {p.offerPrice !== null && p.offerPrice !== o.offerPrice &&
                          ` · hoy tiene oferta a ${money(p.offerPrice)}${p.offerTo ? ` hasta el ${formatDate(p.offerTo)}` : ''}`}
                      </small>
                    )}
                    {invalid && <small style={{ color: 'var(--color-danger)' }}>Tiene que ser menor al precio normal.</small>}
                  </div>
                  <input className="input" type="number" min={0} step={100} style={{ width: 110 }} placeholder="Sin oferta"
                    value={o.offerPrice ?? ''}
                    onChange={e => onChange(value.map(x => x.productId === o.productId
                      ? { ...x, offerPrice: e.target.value !== '' ? parseFloat(e.target.value) : null } : x))} />
                  {o.productId !== firstId && (!showPhotos || index >= 0) && (
                    <button type="button" className="btn btn-ghost btn-sm" title="Poner en la bola grande (cambia de lugar con el que está ahí)"
                      onClick={() => swap(o.productId, firstId)}>⬆</button>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm" title="Quitar de la promoción"
                    onClick={() => onChange(value.filter(x => x.productId !== o.productId))}>✕</button>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
