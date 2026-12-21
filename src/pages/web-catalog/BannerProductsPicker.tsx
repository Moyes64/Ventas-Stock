import { useMemo, useState, type InputHTMLAttributes } from 'react'
import type { WebBannerProductOffer, WebCategory, WebProduct } from '../../types/ipc'
import { formatDate } from '../../lib/date'
import { changeGeneral, isValidPct, shownPct, withGeneral, withPct, withPrice } from '../../lib/banner-discounts'
import BannerPhotoMap, { MAX_PHOTOS } from './BannerPhotoMap'

interface Props {
  products: WebProduct[]
  categories: WebCategory[]
  value: WebBannerProductOffer[]
  /** Con ocasión y sin imagen propia: el banner lleva las fotos de los primeros productos */
  showPhotos: boolean
  /** Descuento general: lo toman los productos nuevos y los que no tienen uno propio */
  general: number | null
  onChange: (value: WebBannerProductOffer[], general: number | null) => void
}

export const regularPrice = (p: WebProduct) => p.webPrice ?? p.productPrice
const money = (n: number) => `$ ${Math.round(n).toLocaleString('es-AR')}`

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Número que se puede escribir de a poco: `live` avisa en cada tecla; si no, al salir o con Enter. */
function NumberField({ value, onCommit, live, ...props }: {
  value: number | null
  onCommit: (value: number | null) => void
  live?: boolean
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>) {
  const [text, setText] = useState<string | null>(null) // null = no se está escribiendo
  const parse = (t: string) => { const n = parseFloat(t); return Number.isFinite(n) ? n : null }
  return (
    <input className="input" type="number" {...props} value={text ?? value ?? ''}
      onChange={e => { setText(e.target.value); if (live) onCommit(parse(e.target.value)) }}
      onBlur={() => { if (text !== null && !live) onCommit(parse(text)); setText(null) }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
  )
}

/** Productos de una promoción: buscador para elegirlos y precio de oferta de cada uno. */
export default function BannerProductsPicker({ products, categories, value, showPhotos, general, onChange: onChangeAll }: Props) {
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState<number | null>(null)

  const byId = useMemo(() => new Map(products.map(p => [p.productId, p])), [products])
  const regularOf = (id: number) => { const p = byId.get(id); return p && regularPrice(p) }
  const onChange = (offers: WebBannerProductOffer[]) => onChangeAll(offers, general)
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
    onChange([...value, ...list.map(p => {
      const o = { productId: p.productId, offerPrice: null }
      return general !== null ? withGeneral(o, general, regularPrice(p)) : o
    })])
  }

  function toggle(p: WebProduct) {
    if (selected.has(p.productId)) onChange(value.filter(o => o.productId !== p.productId))
    else add([p])
  }

  function setGeneral(n: number | null) {
    if (isValidPct(n)) onChangeAll(changeGeneral(value, general, n, regularOf), n)
  }

  const replace = (offer: WebBannerProductOffer) =>
    onChange(value.map(o => o.productId === offer.productId ? offer : o))

  // Los que ya no están publicados no cuentan: no se ven en la promoción
  const pending = value.filter(o => o.offerPrice === null && byId.has(o.productId))

  function applyToPending(pct: number) {
    onChange(value.map(o => pending.includes(o) ? withGeneral(o, pct, regularOf(o.productId)!) : o))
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
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '10px 0 4px' }}>
            <label className="label" htmlFor="banner-general-pct" style={{ margin: 0 }}>Descuento general</label>
            <NumberField id="banner-general-pct" min={1} max={99} style={{ width: 76 }} placeholder="Ej: 20" value={general} onCommit={setGeneral} />
            <span>%</span>
            {value.some(o => o.offerPrice !== null) && (
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => onChangeAll(value.map(o => ({ productId: o.productId, offerPrice: null })), null)}>
                Quitar todos
              </button>
            )}
          </div>
          <p className="field-hint" style={{ margin: '0 0 8px' }}>
            Lo toman solos los productos que agregues. Si le ponés otro % o precio a uno en la lista, ese queda con el suyo.
            Cuando cambia el precio normal, la oferta se recalcula sola (salvo que hayas puesto el precio a mano).
          </p>
          <div role="status" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, fontWeight: 600, marginBottom: 10, color: pending.length > 0 ? 'var(--color-danger)' : 'var(--color-success, #15803d)' }}>
            {pending.length > 0
              ? `⚠️ ${pending.length} de ${value.length} sin descuento`
              : `✅ ${value.length === 1 ? 'El producto tiene' : `Los ${value.length} productos tienen`} descuento`}
            {pending.some(o => !o.general) && general !== null && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => applyToPending(general)}>
                Aplicar el {general}%
              </button>
            )}
          </div>
          {showPhotos && <BannerPhotoMap candidates={candidates} onSwap={swap} />}
          {showPhotos && (
            <p className="field-hint" style={{ margin: '0 0 6px' }}>
              Los que tienen 📷 salen con foto en el banner (hasta {MAX_PHOTOS}), con el número de su bola.
              Con ⬆ el producto pasa a la bola grande. Todos aparecen en la página de la promoción.
            </p>
          )}
          <div style={{ maxHeight: 340, overflowY: 'auto' }}>
            {value.map(o => {
              const p = byId.get(o.productId)
              const regular = p ? regularPrice(p) : 0
              const index = candidates.findIndex(c => c.productId === o.productId)
              const photo = index < MAX_PHOTOS ? index + 1 : 0
              const invalid = p !== undefined && o.offerPrice !== null && !(o.offerPrice > 0 && o.offerPrice < regular)
              return (
                <div key={o.productId} style={{ padding: '6px 0 6px 6px', borderTop: '1px solid var(--color-border)', borderLeft: `3px solid ${p && o.offerPrice === null ? 'var(--color-danger)' : 'transparent'}` }}>
                  <div style={{ fontSize: 13, lineHeight: 1.25 }}>
                    {photo > 0 && <strong title="Sale con foto en el banner">📷 {photo} · </strong>}
                    {p?.productName ?? `Producto #${o.productId} (ya no está publicado)`}
                    {p && (
                      <small className="muted" style={{ display: 'block' }}>
                        Normal {money(regular)}
                        {p.offerPrice !== null && p.offerPrice !== o.offerPrice &&
                          ` · hoy tiene oferta a ${money(p.offerPrice)}${p.offerTo ? ` hasta el ${formatDate(p.offerTo)}` : ''}`}
                      </small>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 4 }}>
                    {p && (
                      <>
                        <NumberField live min={1} max={99} style={{ width: 66 }} placeholder="%" aria-label={`Descuento de ${p.productName}`}
                          value={shownPct(o, regular)} onCommit={n => replace(withPct(o, n, general, regular))} />
                        <span style={{ fontSize: 13 }}>% &nbsp;$</span>
                        <NumberField live min={0} step={100} style={{ width: 92 }} placeholder="Precio" aria-label={`Precio de oferta de ${p.productName}`}
                          value={o.offerPrice} onCommit={n => replace(withPrice(o, n, general, regular))} />
                        {general !== null && !o.general && (
                          <button type="button" className="btn btn-ghost btn-sm" title={`Volver al descuento general (${general}%)`}
                            onClick={() => replace(withGeneral(o, general, regular))}>↺ {general}%</button>
                        )}
                      </>
                    )}
                    <span style={{ flex: 1 }} />
                    {o.productId !== firstId && (!showPhotos || index >= 0) && (
                      <button type="button" className="btn btn-ghost btn-sm" title="Poner en la bola grande (cambia de lugar con el que está ahí)"
                        onClick={() => swap(o.productId, firstId)}>⬆</button>
                    )}
                    <button type="button" className="btn btn-ghost btn-sm" title="Quitar de la promoción"
                      onClick={() => onChange(value.filter(x => x.productId !== o.productId))}>✕</button>
                  </div>
                  {invalid && <small style={{ color: 'var(--color-danger)' }}>Tiene que ser menor al precio normal.</small>}
                  {p && o.offerPrice === null && (
                    <small style={{ color: 'var(--color-danger)' }}>
                      {o.pct != null ? `Con ${o.pct}% y el redondeo a centenas queda igual: poné el precio a mano.` : 'Sin descuento'}
                    </small>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
