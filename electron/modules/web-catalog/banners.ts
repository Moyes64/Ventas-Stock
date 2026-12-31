import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { Database } from 'better-sqlite3'
import type {
  WebBanner, SaveWebBannerInput, WebBannersConfig, WebBannerOccasion, WebBannerProductOffer,
} from './types'
import { EXTRAS_TABLE } from './campaign-prices'
import { compressImage, compressImageBuffer } from './service'
import { removeImage, writeImage } from './image-store'
import { usesSharedDb } from '../principal/service'
import { sqlLocalNow } from '../../lib/date'

// Interruptor general de los banners (mismo esquema de archivo de config que
// "Acceso remoto", ver web-catalog-server/service.ts).
const CONFIG_FILENAME = 'web-banners-config.json'
const KEY_BANNERS_ENABLED = 'web_banners_enabled'

interface WebBannerRow {
  id: number
  title: string
  subtitle: string
  badge: string
  fine_print: string
  theme: 'gold' | 'navy'
  image_filename: string | null
  link_type: 'none' | 'product' | 'category' | 'url'
  link_product_id: number | null
  link_category_id: number | null
  link_url: string
  button_text: string
  date_from: string | null
  date_to: string | null
  active: number
  sort_order: number
  created_at: string
  updated_at: string
  link_product_name: string | null
  link_product_visible: number | null
  link_product_price: number | null
  link_product_web_price: number | null
  link_product_offer_price: number | null
  link_product_compare_at_price: number | null
  link_product_image: string | null
  link_category_name: string | null
  occasion: string | null
  product_offers: string | null
  in_store: number | null
}

const OCCASIONS: WebBannerOccasion[] = ['', 'navidad', 'reyes', 'nino', 'madre', 'padre', 'verano', 'ofertas']

// Ocasión y productos de la promoción van en una tabla aparte (EXTRAS_TABLE), que se crea la
// primera vez que se guarda uno (no en una migración: una migración nueva haría
// que las PCs con la versión anterior no arranquen hasta actualizarlas, ver
// migrate.ts). En web_banners el banner queda como link_type 'url' a
// /catalogo?oferta=<id>, así una versión anterior lo sigue publicando bien.
// La lee también el catálogo para el precio del mostrador (catalog/repository.ts).

function parseOffers(raw: string | null): WebBannerProductOffer[] {
  if (!raw) return []
  try {
    return JSON.parse(raw) as WebBannerProductOffer[]
  } catch {
    return []
  }
}

function mapBanner(r: WebBannerRow): WebBanner {
  return {
    id: r.id,
    title: r.title,
    subtitle: r.subtitle,
    badge: r.badge,
    finePrint: r.fine_print,
    theme: r.theme,
    imageFilename: r.image_filename,
    linkType: r.product_offers !== null ? 'products' : r.link_type,
    linkProductId: r.link_product_id,
    linkCategoryId: r.link_category_id,
    linkUrl: r.product_offers !== null ? '' : r.link_url,
    buttonText: r.button_text,
    dateFrom: r.date_from,
    dateTo: r.date_to,
    active: r.active === 1,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    linkProductName: r.link_product_name,
    linkProductUnavailable: r.link_type === 'product' && r.link_product_visible !== 1,
    linkProductPrice: r.link_product_price,
    linkProductWebPrice: r.link_product_web_price,
    linkProductOfferPrice: r.link_product_offer_price,
    linkProductCompareAtPrice: r.link_product_compare_at_price,
    linkProductImageFilename: r.link_type === 'product' ? r.link_product_image : null,
    linkCategoryName: r.link_category_name,
    occasion: (r.occasion ?? '') as WebBannerOccasion,
    productOffers: parseOffers(r.product_offers),
    inStore: r.in_store === 1,
  }
}

const selectBanners = (hasExtras: boolean) => `
  SELECT b.*,
         ${hasExtras ? 'x.occasion, x.product_offers, x.in_store' : 'NULL AS occasion, NULL AS product_offers, NULL AS in_store'},
         p.name AS link_product_name, wp.visible AS link_product_visible,
         p.price AS link_product_price, wp.web_price AS link_product_web_price,
         wp.offer_price AS link_product_offer_price,
         wp.compare_at_price AS link_product_compare_at_price,
         (SELECT filename FROM web_product_images
           WHERE product_id = b.link_product_id ORDER BY sort_order ASC LIMIT 1) AS link_product_image,
         c.name AS link_category_name
  FROM web_banners b
  LEFT JOIN products p        ON p.id = b.link_product_id
  LEFT JOIN web_products wp   ON wp.product_id = b.link_product_id
  LEFT JOIN web_categories c  ON c.id = b.link_category_id
  ${hasExtras ? `LEFT JOIN ${EXTRAS_TABLE} x ON x.banner_id = b.id` : ''}
`

/** Página de la tienda con los productos de la promoción (pandorabox-web/app/catalogo/page.tsx). */
export function campaignUrl(bannerId: number): string {
  return `/catalogo?oferta=${bannerId}`
}

export class WebBannersService {
  constructor(private readonly db: Database) {}

  private hasExtras(): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(EXTRAS_TABLE))
  }

  private ensureExtras(): void {
    if (this.hasExtras()) return
    this.db.exec(`CREATE TABLE IF NOT EXISTS ${EXTRAS_TABLE} (
      banner_id      INTEGER PRIMARY KEY,
      occasion       TEXT NOT NULL DEFAULT '',
      product_offers TEXT,
      in_store       INTEGER NOT NULL DEFAULT 0
    )`)
  }

  private get configPath(): string {
    return path.join(app.getPath('userData'), CONFIG_FILENAME)
  }

  getConfig(): WebBannersConfig {
    // Con la base compartida el interruptor vale para todas las PCs (cualquiera
    // puede subir a la web). Hasta que alguien lo cambie, rige el archivo de
    // esta PC.
    if (usesSharedDb()) {
      const row = this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(KEY_BANNERS_ENABLED) as
        | { value: string }
        | undefined
      if (row) return { enabled: row.value === '1' }
    }
    try {
      if (fs.existsSync(this.configPath)) {
        return { enabled: true, ...(JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<WebBannersConfig>) }
      }
    } catch {
      // fall through
    }
    return { enabled: true }
  }

  /** La PC principal deja su interruptor en la base compartida si todavía no está. */
  seedSharedConfig(): void {
    if (!usesSharedDb()) return
    const exists = this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get(KEY_BANNERS_ENABLED)
    if (!exists) this.setEnabled(this.getConfig().enabled)
  }

  setEnabled(enabled: boolean): WebBannersConfig {
    if (usesSharedDb()) {
      this.db.prepare(
        `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(KEY_BANNERS_ENABLED, enabled ? '1' : '0')
    }
    const config = { ...this.getConfig(), enabled }
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf-8')
    return config
  }

  list(): WebBanner[] {
    const rows = this.db
      .prepare(`${selectBanners(this.hasExtras())} ORDER BY b.sort_order ASC, b.id ASC`)
      .all() as WebBannerRow[]
    return rows.map(mapBanner)
  }

  get(id: number): WebBanner | null {
    const row = this.db.prepare(`${selectBanners(this.hasExtras())} WHERE b.id = ?`).get(id) as WebBannerRow | undefined
    return row ? mapBanner(row) : null
  }

  save(id: number | null, input: SaveWebBannerInput): WebBanner {
    if (!input.title.trim()) throw new Error('El título es obligatorio.')
    if (input.linkType === 'product' && !input.linkProductId) throw new Error('Elegí el producto al que lleva el banner.')
    if (input.linkType === 'category' && !input.linkCategoryId) throw new Error('Elegí la categoría a la que lleva el banner.')
    if (input.linkType === 'url' && !input.linkUrl.trim()) throw new Error('Completá el link del banner.')
    if (input.dateFrom && input.dateTo && input.dateFrom > input.dateTo) {
      throw new Error('La fecha "desde" no puede ser posterior a la fecha "hasta".')
    }

    const previous = id ? this.get(id) : null
    const occasion = input.occasion ?? previous?.occasion ?? ''
    if (!OCCASIONS.includes(occasion)) throw new Error('La ocasión del banner no es válida.')
    const productOffers = input.linkType === 'products'
      ? (input.productOffers ?? previous?.productOffers ?? [])
          .map(o => ({
            productId: o.productId, offerPrice: o.offerPrice,
            ...(typeof o.pct === 'number' ? { pct: o.pct } : {}),
            ...(o.general ? { general: true } : {}),
          }))
      : null
    if (productOffers) this.validateOffers(productOffers)

    // Solo se guarda el destino que corresponde al tipo de link elegido, y sin
    // link no hay botón.
    const values = [
      input.title.trim(), input.subtitle.trim(), input.badge.trim(), input.finePrint.trim(), input.theme,
      input.linkType === 'products' ? 'url' : input.linkType,
      input.linkType === 'product' ? input.linkProductId : null,
      input.linkType === 'category' ? input.linkCategoryId : null,
      input.linkType === 'url' ? input.linkUrl.trim() : productOffers && id ? campaignUrl(id) : '',
      input.linkType === 'none' ? '' : input.buttonText.trim(),
      input.dateFrom || null, input.dateTo || null,
      input.active ? 1 : 0, input.sortOrder,
    ]

    const offer = input.linkType === 'product' && input.linkProductId ? input.productOffer : undefined
    if (offer && offer.compareAtPrice !== null) {
      // Contra el precio de oferta, o el precio web normal si no hay oferta
      const row = this.db.prepare(`
        SELECT COALESCE(wp.web_price, p.price) AS regular FROM products p
        LEFT JOIN web_products wp ON wp.product_id = p.id WHERE p.id=?
      `).get(input.linkProductId) as { regular: number } | undefined
      const now = offer.offerPrice ?? row?.regular ?? 0
      if (offer.compareAtPrice <= now) {
        throw new Error(`El precio anterior tiene que ser mayor al precio de oferta ($ ${Math.round(now).toLocaleString('es-AR')}).`)
      }
    }

    const inStore = (input.linkType === 'product' || input.linkType === 'products')
      && (input.inStore ?? previous?.inStore ?? false)
    const needsExtras = occasion !== '' || inStore || productOffers !== null || this.hasExtras()
    if (needsExtras) this.ensureExtras()

    const savedId = this.db.transaction(() => {
      // Primero se sacan los descuentos que había puesto este banner (productos
      // que se quitaron, fechas cambiadas, banner desactivado) y después se ponen
      // los nuevos: los precios de la promoción rigen solo con el banner activo.
      if (previous) this.clearCampaignOffers(previous)
      if (offer) {
        // La oferta vence junto con el banner: se copia su vigencia al producto.
        this.db.prepare(`
          UPDATE web_products SET offer_price=?, compare_at_price=?, offer_from=?, offer_to=?,
            updated_at=${sqlLocalNow()}
          WHERE product_id=?
        `).run(offer.offerPrice, offer.compareAtPrice, input.dateFrom || null, input.dateTo || null, input.linkProductId)
      }
      const rowId = this.saveRow(id, values)
      if (productOffers) {
        if (!id) this.db.prepare('UPDATE web_banners SET link_url=? WHERE id=?').run(campaignUrl(rowId), rowId)
        if (input.active) this.applyCampaignOffers(productOffers, input.dateFrom || null, input.dateTo || null)
      }
      if (needsExtras) {
        this.db.prepare(`
          INSERT INTO ${EXTRAS_TABLE} (banner_id, occasion, product_offers, in_store) VALUES (?,?,?,?)
          ON CONFLICT(banner_id) DO UPDATE SET occasion=excluded.occasion, product_offers=excluded.product_offers,
            in_store=excluded.in_store
        `).run(rowId, occasion, productOffers ? JSON.stringify(productOffers) : null, inStore ? 1 : 0)
      }
      return rowId
    })()
    // Se lee después del COMMIT (con la base compartida, recién ahí la copia
    // local de esta PC tiene el banner grabado).
    const banner = this.get(savedId)
    if (!banner) throw new Error('El banner se grabó, pero no se pudo volver a leer. Cerrá y abrí Banners web.')
    return banner
  }

  private validateOffers(offers: WebBannerProductOffer[]): void {
    if (offers.length === 0) throw new Error('Elegí al menos un producto para la promoción.')
    const rows = this.db.prepare(`
      SELECT p.id, p.name, COALESCE(wp.web_price, p.price) AS regular
      FROM products p JOIN web_products wp ON wp.product_id = p.id
      WHERE p.id IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(offers.map(o => o.productId))) as Array<{ id: number; name: string; regular: number }>
    const byId = new Map(rows.map(r => [r.id, r]))
    for (const o of offers) {
      const p = byId.get(o.productId)
      if (!p || o.offerPrice === null) continue
      if (!(o.offerPrice > 0) || o.offerPrice >= p.regular) {
        throw new Error(`El precio de oferta de "${p.name}" tiene que ser mayor a 0 y menor a su precio normal ($ ${Math.round(p.regular).toLocaleString('es-AR')}).`)
      }
    }
  }

  // Una sola sentencia para todos los productos: con la base en Turso cada
  // escritura es un viaje al servidor.
  private applyCampaignOffers(offers: WebBannerProductOffer[], from: string | null, to: string | null): void {
    const priced = JSON.stringify(offers.filter(o => o.offerPrice !== null))
    this.db.prepare(`
      UPDATE web_products SET
        offer_price = (SELECT json_extract(j.value, '$.offerPrice') FROM json_each(?) j
                        WHERE json_extract(j.value, '$.productId') = web_products.product_id),
        offer_from=?, offer_to=?, updated_at=${sqlLocalNow()}
      WHERE product_id IN (SELECT json_extract(j.value, '$.productId') FROM json_each(?) j)
    `).run(priced, from, to, priced)
  }

  /** Saca solo las ofertas que siguen tal cual las puso el banner (no pisa una cargada después a mano). */
  private clearCampaignOffers(banner: WebBanner): void {
    const priced = banner.productOffers.filter(o => o.offerPrice !== null)
    if (priced.length === 0) return
    this.db.prepare(`
      UPDATE web_products SET offer_price=NULL, offer_from=NULL, offer_to=NULL, updated_at=${sqlLocalNow()}
      WHERE offer_from IS ? AND offer_to IS ?
        AND EXISTS (SELECT 1 FROM json_each(?) j
                     WHERE json_extract(j.value, '$.productId') = web_products.product_id
                       AND json_extract(j.value, '$.offerPrice') = web_products.offer_price)
    `).run(banner.dateFrom, banner.dateTo, JSON.stringify(priced))
  }

  private saveRow(id: number | null, values: unknown[]): number {
    if (id) {
      this.db.prepare(`
        UPDATE web_banners SET
          title=?, subtitle=?, badge=?, fine_print=?, theme=?,
          link_type=?, link_product_id=?, link_category_id=?, link_url=?, button_text=?,
          date_from=?, date_to=?, active=?, sort_order=?,
          updated_at=${sqlLocalNow()}
        WHERE id=?
      `).run(...values, id)
      return id
    }
    const result = this.db.prepare(`
      INSERT INTO web_banners (
        title, subtitle, badge, fine_print, theme,
        link_type, link_product_id, link_category_id, link_url, button_text,
        date_from, date_to, active, sort_order, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,${sqlLocalNow()},${sqlLocalNow()})
    `).run(...values)
    return Number(result.lastInsertRowid)
  }

  delete(id: number): void {
    const banner = this.get(id)
    this.removeImageFile(id)
    this.db.transaction(() => {
      if (banner) this.clearCampaignOffers(banner)
      if (this.hasExtras()) this.db.prepare(`DELETE FROM ${EXTRAS_TABLE} WHERE banner_id=?`).run(id)
      this.db.prepare('DELETE FROM web_banners WHERE id=?').run(id)
    })()
  }

  setImage(id: number, sourcePath: string): WebBanner {
    return this.persistImage(id, compressImage(sourcePath))
  }

  // Usado por el servidor LAN (carga desde la Mac): la imagen llega como bytes.
  setImageFromBuffer(id: number, buffer: Buffer): WebBanner {
    return this.persistImage(id, compressImageBuffer(buffer))
  }

  private persistImage(id: number, jpeg: Buffer): WebBanner {
    if (!this.get(id)) throw new Error('El banner no existe.')
    this.removeImageFile(id)
    // Nombre nuevo en cada carga: el hosting lo trata como un archivo nuevo y
    // la web no muestra una versión cacheada de la imagen anterior.
    const filename = `banner_${id}_${Date.now()}.jpg`
    writeImage(filename, jpeg)
    this.db.prepare(`UPDATE web_banners SET image_filename=?, updated_at=${sqlLocalNow()} WHERE id=?`)
      .run(filename, id)
    return this.get(id)!
  }

  removeImage(id: number): WebBanner {
    this.removeImageFile(id)
    this.db.prepare(`UPDATE web_banners SET image_filename=NULL, updated_at=${sqlLocalNow()} WHERE id=?`)
      .run(id)
    return this.get(id)!
  }

  getNextSortOrder(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS mx FROM web_banners').get() as { mx: number }
    return row.mx + 1
  }

  private removeImageFile(id: number): void {
    const row = this.db.prepare('SELECT image_filename FROM web_banners WHERE id=?').get(id) as
      { image_filename: string | null } | undefined
    if (!row?.image_filename) return
    removeImage(row.image_filename)
  }
}
