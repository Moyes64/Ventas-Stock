import type { Database } from 'better-sqlite3'
import { readOffers } from '../../../src/lib/banner-discounts'
import { sqlLocalNow } from '../../lib/date'
import type { WebBannerProductOffer } from './types'

/** Ocasión y productos de las promociones (la crea WebBannersService, ver banners.ts) */
export const EXTRAS_TABLE = 'web_banner_extras'

/**
 * Recalcula los precios de oferta de las promociones con el precio normal
 * actual: vale el % cargado, no el precio que daba ese día. Los que se
 * cargaron con un precio a mano no cambian. Solo escribe si algo cambió.
 *
 * Se llama después de cada cambio de precio y antes de cada sincronización
 * (por si el precio se cambió desde una PC con una versión anterior). No lanza:
 * el cambio de precio ya está grabado y la próxima sincronización reintenta.
 */
export function refreshCampaignPrices(db: Database): void {
  try {
    refresh(db)
  } catch (err) {
    console.error('[banners] No se pudieron recalcular los precios de las promociones:', err)
  }
}

function refresh(db: Database): void {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(EXTRAS_TABLE)) return
  const banners = db.prepare(`
    SELECT x.banner_id AS id, x.product_offers AS raw, b.active, b.date_from, b.date_to
    FROM ${EXTRAS_TABLE} x JOIN web_banners b ON b.id = x.banner_id
    WHERE x.product_offers IS NOT NULL
  `).all() as Array<{ id: number; raw: string; active: number; date_from: string | null; date_to: string | null }>
  if (banners.length === 0) return

  const regular = new Map((db.prepare(`
    SELECT p.id, COALESCE(wp.web_price, p.price) AS price
    FROM products p JOIN web_products wp ON wp.product_id = p.id
  `).all() as Array<{ id: number; price: number }>).map(r => [r.id, r.price]))

  for (const b of banners) {
    const before = JSON.parse(b.raw) as WebBannerProductOffer[]
    const { offers: after } = readOffers(before, id => regular.get(id))
    const raw = JSON.stringify(after)
    if (raw === b.raw) continue

    const changed = JSON.stringify(after.flatMap((o, i) => o.offerPrice === before[i].offerPrice ? []
      : [{ productId: o.productId, before: before[i].offerPrice, after: o.offerPrice }]))
    db.transaction(() => {
      // Si otra PC guardó el banner mientras tanto, no se pisa
      const { changes } = db.prepare(`UPDATE ${EXTRAS_TABLE} SET product_offers=? WHERE banner_id=? AND product_offers=?`)
        .run(raw, b.id, b.raw)
      if (changes === 0 || b.active !== 1 || changed === '[]') return
      // Solo las ofertas que siguen tal cual las puso el banner (no una cargada después a mano)
      db.prepare(`
        UPDATE web_products SET
          offer_price = json_extract(j.value, '$.after'),
          offer_from = CASE WHEN json_extract(j.value, '$.after') IS NULL THEN NULL ELSE ? END,
          offer_to = CASE WHEN json_extract(j.value, '$.after') IS NULL THEN NULL ELSE ? END,
          updated_at = ${sqlLocalNow()}
        FROM json_each(?) j
        WHERE json_extract(j.value, '$.productId') = web_products.product_id
          AND json_extract(j.value, '$.before') IS web_products.offer_price
          AND (web_products.offer_price IS NULL OR (web_products.offer_from IS ? AND web_products.offer_to IS ?))
      `).run(b.date_from, b.date_to, changed, b.date_from, b.date_to)
    })()
  }
}
