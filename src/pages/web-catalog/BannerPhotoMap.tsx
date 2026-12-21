import { useEffect, useState } from 'react'
import type { WebProduct } from '../../types/ipc'
import { webCatalog } from '../../lib/ipc'

/**
 * Posición de cada foto en el banner, en un lienzo de 520 × 236. Copia de SPOTS
 * (components/occasions.tsx de pandorabox-web): cambiar las dos juntas.
 */
const SPOTS = [
  { x: 250, y: 66, size: 118 },
  { x: 100, y: 96, size: 88 },
  { x: 400, y: 46, size: 96 },
  { x: 478, y: 130, size: 72 },
  { x: 175, y: 34, size: 58 },
  { x: 330, y: 158, size: 62 },
  { x: 35, y: 42, size: 56 },
]
export const MAX_PHOTOS = SPOTS.length

interface Props {
  /** Productos que pueden salir con foto, en orden: los primeros ocupan las bolas */
  candidates: WebProduct[]
  /** Intercambia el lugar de dos productos */
  onSwap: (productId: number, otherId: number) => void
}

/** Dibujo del banner para elegir qué producto va en cada bola. */
export default function BannerPhotoMap({ candidates, onSwap }: Props) {
  const [selected, setSelected] = useState<number | null>(null)
  const [urls, setUrls] = useState<Record<string, string | null>>({})

  const shown = candidates.slice(0, MAX_PHOTOS)
  const files = shown.map(p => p.images[0].filename)
  const filesKey = files.join('|')

  useEffect(() => {
    let cancelled = false
    for (const f of filesKey ? filesKey.split('|') : []) {
      if (f in urls) continue
      void webCatalog.getImageDataUrl(f).then(url => {
        if (!cancelled) setUrls(prev => ({ ...prev, [f]: url }))
      })
    }
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- urls es la caché: no tiene que volver a disparar la carga
  }, [filesKey])

  if (shown.length === 0) return null
  const current = selected !== null ? shown[selected] : undefined

  return (
    <div style={{ margin: '0 0 10px' }}>
      <label className="label">Posición de las fotos en el banner</label>
      <div style={{ position: 'relative', width: '100%', maxWidth: 420, margin: '0 auto', aspectRatio: '520 / 236', background: '#fff', border: '1px solid #e8d5b0', borderRadius: 10, overflow: 'hidden' }}>
        {shown.map((p, i) => {
          const { x, y, size } = SPOTS[i]
          const url = urls[p.images[0].filename]
          const active = i === selected
          return (
            <button key={p.productId} type="button" title={p.productName} aria-pressed={active}
              aria-label={`Bola ${i + 1}: ${p.productName}`}
              onClick={() => setSelected(active ? null : i)}
              style={{
                position: 'absolute', padding: 0, cursor: 'pointer', borderRadius: '50%',
                left: `${(x - size / 2) / 5.2}%`, top: `${y / 2.36}%`, width: `${size / 5.2}%`, aspectRatio: '1',
                border: active ? '3px solid #2563eb' : '1.5px solid #e8a020',
                background: url ? `#fff url("${url}") center / cover` : '#fff',
              }}>
              <span style={{
                position: 'absolute', left: '50%', bottom: -6, transform: 'translateX(-50%)', minWidth: 17, height: 17, lineHeight: '17px', borderRadius: 9,
                fontSize: 11, fontWeight: 700, background: active ? '#2563eb' : '#e8a020', color: active ? '#fff' : '#23487f',
              }}>{i + 1}</span>
            </button>
          )
        })}
      </div>
      {current ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
          <strong style={{ fontSize: 13, whiteSpace: 'nowrap' }}>En la bola {selected! + 1} va:</strong>
          <select className="select" style={{ flex: 1, minWidth: 0 }} value={current.productId}
            onChange={e => onSwap(current.productId, parseInt(e.target.value))}>
            {candidates.map((p, i) => (
              <option key={p.productId} value={p.productId}>
                {p.productName}{i < MAX_PHOTOS ? ` (bola ${i + 1})` : ''}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="field-hint" style={{ margin: '6px 0 0' }}>Tocá una bola para elegir qué producto va ahí.</p>
      )}
    </div>
  )
}
