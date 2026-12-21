import fs from 'fs'
import path from 'path'
import https from 'https'
import http from 'http'
import { URL } from 'url'

const httpsAgent = new https.Agent({ rejectUnauthorized: false })

// Registro local de qué imagen ya está subida a Hostinger en cada lugar
// ("p:<productId>:<sortOrder>" / "b:<bannerId>" → "<archivo local>|<bytes>").
// Antes cada sync re-subía todas las imágenes de productos (~1000, ~160 MB cada
// 5 minutos); ahora solo las nuevas o cambiadas.
const UPLOADED_IMAGES_FILENAME = 'web-images-uploaded.json'
import type { Database } from 'better-sqlite3'
import { app } from 'electron'
import { refreshReplicaAsync } from '../../../database/db'
import { localToday, sqlLocalNow, utcToLocalDate } from '../../lib/date'
import type {
  SyncConfig, SyncPayload, SyncResult, SyncStockItem, SyncVentasHoy, SyncSaleHistory, SyncCaja,
  SyncWebCategory, SyncWebProduct, SyncWebImage, SyncWebBanner, WebOrder, PullResult, SyncFinance,
  SyncFinanceAccountStatement, SyncFinanceAccountMovement, SyncRotation,
} from './types'
import type { FinanceAccount } from '../finance/types'
import { SystemParamsService } from '../system-params/service'
import { FinanceService } from '../finance/service'
import { WebBannersService, campaignUrl } from '../web-catalog/banners'
import { refreshCampaignPrices } from '../web-catalog/campaign-prices'
import { runAsSystem } from '../auth/actor'
import { isPrincipalPc, principalName, usesSharedDb } from '../principal/service'
import { imagePath } from '../web-catalog/image-store'
import { computeRotation } from '../reporting/rotation'
import type { RotationItem } from '../reporting/types'

function addDaysToToday(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const CONFIG_FILENAME = 'sync-config.json'

// Parámetros de la web que viven en el system-params.json de cada PC. Valen los
// de la PC principal: los deja en la base compartida cada vez que sincroniza, y
// las demás PCs los toman de ahí al subir a la web.
const KEY_WEB_PARAMS = 'web_sync_params'

// Después de un cambio en catálogo, catálogo web, precios o stock, la PC que lo
// hizo sube la web sola pasados estos segundos (los cambios seguidos, como un
// markup masivo, se juntan en una sola subida).
const AUTO_PUSH_DELAY_MS = 20 * 1000
const DEFAULT_CONFIG: SyncConfig = {
  enabled: false,
  apiUrl: '',
  apiKey: '',
  intervalMinutes: 15,
}

// Mismo slug que usa la web para la ficha del producto (/catalogo/<slug>).
function webProductSlug(productName: string, productId: number): string {
  return productName.toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    + '-' + productId
}

export class SyncService {
  private configPath: string
  private lastResult: SyncResult | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private timerActive = false
  // Una subida de imágenes completa tarda varios minutos (re-sube todas las de
  // productos); sin esto cada sync arrancaba otra tanda encima de la anterior.
  private imagesSyncRunning = false
  private autoPushTimer: ReturnType<typeof setTimeout> | null = null
  private pushQueue: Promise<void> = Promise.resolve()
  private uploadsTableReady = false
  private readonly financeService: FinanceService

  constructor(private readonly db: Database) {
    this.configPath = path.join(app.getPath('userData'), CONFIG_FILENAME)
    this.financeService = new FinanceService(db)
  }

  // ── Config ────────────────────────────────────────────────────────────────

  getConfig(): SyncConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf-8')
        return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<SyncConfig>) }
      }
    } catch {
      // fall through to default
    }
    return { ...DEFAULT_CONFIG }
  }

  saveConfig(config: SyncConfig): void {
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf-8')
    this.restartTimer()
  }

  getLastResult(): SyncResult | null {
    return this.lastResult
  }

  // La app de desarrollo (`npm run dev`) comparte userData — y por lo tanto
  // sync-config.json — con la instalada, pero trabaja sobre data/ventas.db (una
  // copia vieja). Sin este bloqueo pisaba cada 5 minutos el stock/precios de la
  // tienda y el dashboard con esos datos, y además podía bajarse pedidos web y
  // marcarlos procesados en el servidor, así la app real nunca los recibía
  // (detectado 2026-10-23). Para probar contra producción a propósito:
  // SYNC_IN_DEV=1 en .env.
  private devBlockReason(): string | null {
    if (app.isPackaged || process.env.SYNC_IN_DEV === '1') return null
    return 'Sincronización desactivada en la app de desarrollo (usa otra base que la real). Para habilitarla: SYNC_IN_DEV=1 en .env'
  }

  // Bajar órdenes web: una sola PC (la principal). Dos a la vez competirían
  // por los mismos pedidos y podrían cargar una venta dos veces.
  private pullBlockReason(): string | null {
    if (!isPrincipalPc()) {
      const principal = principalName()
      return principal
        ? `Las órdenes web las baja la PC principal (${principal})`
        : 'No hay PC principal: elegila en Parámetros del sistema para bajar las órdenes web'
    }
    return this.devBlockReason()
  }

  // Subir a la web lo puede hacer cualquier PC: con la base compartida todas
  // mandan la misma foto de la base, así que no se pisan con datos distintos.
  // (El timer periódico igual corre solo en la principal.)
  private pushBlockReason(): string | null {
    return this.devBlockReason()
  }

  // ── Timer ─────────────────────────────────────────────────────────────────

  /** Lo llama el control de PC principal: el timer solo corre en esa PC. */
  startTimer(): void {
    this.timerActive = true
    this.restartTimer()
  }

  stopTimer(): void {
    this.timerActive = false
    this.restartTimer()
  }

  private restartTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (!this.timerActive) return

    const config = this.getConfig()
    if (!config.enabled || !config.apiUrl || !config.apiKey) return
    const blocked = this.pushBlockReason()
    if (blocked) {
      console.log(`[sync] Timer no iniciado: ${blocked}`)
      return
    }

    const intervalMs = Math.max(config.intervalMinutes, 1) * 60 * 1000
    this.timer = setInterval(() => {
      void this.sync()
    }, intervalMs)
  }

  // ── Sync ──────────────────────────────────────────────────────────────────

  /**
   * Programa una subida a la web después de un cambio hecho en esta PC (ver
   * electron/ipc/web-auto-push.ts). Si llegan más cambios antes de que salga,
   * se vuelve a esperar y sale una sola.
   */
  scheduleAutoPush(): void {
    const config = this.getConfig()
    if (!config.enabled || !config.apiUrl || !config.apiKey) return
    if (this.pushBlockReason()) return
    if (this.autoPushTimer) clearTimeout(this.autoPushTimer)
    this.autoPushTimer = setTimeout(() => {
      this.autoPushTimer = null
      void this.sync().then(r => {
        console.log(r.success ? '[sync] Subida automática OK' : `[sync] Subida automática falló: ${r.error ?? ''}`)
      })
    }, AUTO_PUSH_DELAY_MS)
  }

  /** De a una subida por vez en esta PC (manual, timer o automática). */
  sync(): Promise<SyncResult> {
    const run = this.pushQueue.then(() => this.syncOnce())
    this.pushQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private async syncOnce(): Promise<SyncResult> {
    const config = this.getConfig()

    const blocked = this.pushBlockReason()
    if (blocked) {
      const result: SyncResult = { success: false, timestamp: new Date().toISOString(), error: blocked }
      this.lastResult = result
      return result
    }

    if (!config.apiUrl || !config.apiKey) {
      const result: SyncResult = {
        success: false,
        timestamp: new Date().toISOString(),
        error: 'URL o API key no configurados',
      }
      this.lastResult = result
      return result
    }

    try {
      // Antes de armar la foto de la base, traer lo último de Turso (la réplica
      // se actualiza sola cada pocos segundos; así sale también lo recién
      // grabado en otra PC).
      await refreshReplicaAsync()
      const payload = this.buildPayload()
      await this.postPayload(config, payload)
      // Subir imágenes después del sync principal (en segundo plano, no bloquea el resultado)
      setTimeout(() => { void this.syncImages(config).catch(() => {}) }, 2000)
      const result: SyncResult = {
        success: true,
        timestamp: new Date().toISOString(),
      }
      this.lastResult = result
      return result
    } catch (err) {
      const result: SyncResult = {
        success: false,
        timestamp: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      }
      this.lastResult = result
      return result
    }
  }

  // ── Payload builder ───────────────────────────────────────────────────────

  private buildPayload(): SyncPayload {
    refreshCampaignPrices(this.db)
    const today = localToday()
    const empresa = process.env.VITE_EMPRESA_RAZON_SOCIAL ?? 'Empresa'

    const { costoEnvioWeb, recargoTarjetaCreditoWeb } = this.webParams()

    return {
      timestamp: new Date().toISOString(),
      empresa,
      stock: this.buildStock(),
      ventasHoy: this.buildVentasHoy(today),
      salesHistory: this.buildSalesHistory(),
      caja: this.buildCaja(today),
      webCategories: this.buildWebCategories(),
      webProducts: this.buildWebProducts(),
      webBanners: this.buildWebBanners(),
      webParams: { costoEnvioWeb, recargoTarjetaCreditoWeb },
      finance: this.buildFinance(today),
      rotation: this.buildRotation(),
    }
  }

  /**
   * Costo de envío y recargo con tarjeta de la web. Valen los de la PC
   * principal: ella los lee de su system-params.json y los deja en la base
   * compartida; las demás PCs los toman de ahí.
   */
  private webParams(): { costoEnvioWeb: number; recargoTarjetaCreditoWeb: number } {
    const getShared = () =>
      this.db.prepare('SELECT value FROM system_settings WHERE key = ?').get(KEY_WEB_PARAMS) as
        | { value: string }
        | undefined
    if (!usesSharedDb() || isPrincipalPc()) {
      const p = new SystemParamsService().get()
      const params = {
        costoEnvioWeb: p.costoEnvioWeb ?? 0,
        recargoTarjetaCreditoWeb: p.recargoTarjetaCreditoWeb ?? 0,
      }
      if (usesSharedDb()) {
        new WebBannersService(this.db).seedSharedConfig()
        const value = JSON.stringify(params)
        if (getShared()?.value !== value) {
          this.db.prepare(
            `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
          ).run(KEY_WEB_PARAMS, value)
        }
      }
      return params
    }
    const row = getShared()
    if (!row) {
      throw new Error(
        `Falta que la PC principal (${principalName() ?? 'sin elegir'}) sincronice una vez con esta versión para que este equipo pueda subir a la web`
      )
    }
    return JSON.parse(row.value) as { costoEnvioWeb: number; recargoTarjetaCreditoWeb: number }
  }

  // ── Finanzas builder ──────────────────────────────────────────────────────

  private buildFinance(today: string): SyncFinance {
    const firstOfMonth = `${today.slice(0, 7)}-01`
    const balances = this.financeService.getAccountBalances()
    const [cashFlow] = this.financeService.getCashFlowSummary(firstOfMonth, today, 'month')
    const expenses = this.financeService.getExpensesByCategory(firstOfMonth, today)
    const incomes = this.financeService.getIncomesByCategory(firstOfMonth, today)
    const offBooks = this.financeService.getOffBooksCashFlow(firstOfMonth, today)
    const equity = this.financeService.getPartnersEquity()
    const pending = this.financeService.getPendingAccreditations()
    const transfers = this.financeService.listTransfers({ dateFrom: firstOfMonth, dateTo: today })
    const accounts = this.financeService.listAccounts()
    const accountName = (id: number) => accounts.find(a => a.id === id)?.name ?? '—'

    return {
      accountBalances: balances.map(b => ({
        accountId: b.accountId,
        accountName: b.accountName,
        accountType: b.accountType,
        balance: b.balance,
        pendingAmount: b.pendingAmount,
        nextAccreditationDate: b.nextAccreditationDate,
      })),
      cashFlowMonth: {
        ingresos: cashFlow?.ingresos ?? 0,
        egresos: cashFlow?.egresos ?? 0,
        neto: cashFlow?.neto ?? 0,
        offBooksIngresos: offBooks.ingresos,
        offBooksEgresos: offBooks.egresos,
      },
      expensesByCategoryMonth: expenses.map(e => ({
        categoriaName: e.categoriaName,
        total: e.total,
      })),
      incomesByCategoryMonth: incomes.map(e => ({
        categoriaName: e.categoriaName,
        total: e.total,
      })),
      partnersEquity: equity.map(p => ({
        partnerName: p.partnerName,
        ownershipPct: p.ownershipPct,
        utilidadAcumulada: p.utilidadAcumulada,
        retirosRealizados: p.retirosRealizados,
        saldoPendiente: p.saldoPendiente,
        prestamosPendientes: p.prestamosPendientes,
        aportesPendientes: p.aportesPendientes,
      })),
      pendingAccreditations: pending.map(p => ({
        accountName: p.accountName,
        monto: p.monto,
        fecha: p.fecha,
        fechaAcreditacion: p.fechaAcreditacion,
        descripcion: p.descripcion,
      })),
      recentTransfers: transfers.map(t => ({
        fecha: t.fecha,
        fromAccountName: accountName(t.fromAccountId),
        toAccountName: accountName(t.toAccountId),
        monto: t.monto,
        descripcion: t.descripcion,
      })),
      mpArielStatement: this.buildAccountStatement(
        accounts.find(a => a.type === 'mercadopago' && /ariel/i.test(a.name)),
        today,
      ),
    }
  }

  /** Movimientos + transferencias de una cuenta, desde el inicio de Finanzas, más nuevos primero. */
  private buildAccountStatement(account: FinanceAccount | undefined, today: string): SyncFinanceAccountStatement | null {
    if (!account) return null
    const accounts = this.financeService.listAccounts()
    const accountName = (id: number) => accounts.find(a => a.id === id)?.name ?? '—'
    const categories = this.financeService.listCategories()
    const categoryName = (id: number | null) => categories.find(c => c.id === id)?.name ?? null

    const movements: SyncFinanceAccountMovement[] = this.financeService
      .listMovements({ accountId: account.id })
      .map(m => ({
        fecha: m.fecha,
        kind: m.tipo,
        concepto: categoryName(m.categoriaId) ?? (m.tipo === 'ingreso' ? 'Ingreso' : 'Egreso'),
        descripcion: m.descripcion || null,
        monto: m.tipo === 'ingreso' ? m.monto : -m.monto,
        fechaAcreditacion: m.fechaAcreditacion && m.fechaAcreditacion > today ? m.fechaAcreditacion : null,
      }))

    for (const t of this.financeService.listTransfers({ accountId: account.id })) {
      const isOut = t.fromAccountId === account.id
      movements.push({
        fecha: t.fecha,
        kind: 'transferencia',
        concepto: isOut ? `Transferencia a ${accountName(t.toAccountId)}` : `Transferencia de ${accountName(t.fromAccountId)}`,
        descripcion: t.descripcion,
        monto: isOut ? -t.monto : t.monto,
        fechaAcreditacion: null,
      })
    }

    movements.sort((a, b) => b.fecha.localeCompare(a.fecha))
    return { accountName: account.name, movements }
  }

  // ── Web catalog builders ──────────────────────────────────────────────────

  private buildWebCategories(): SyncWebCategory[] {
    const rows = this.db.prepare(
      `SELECT id, name, slug, description, sort_order FROM web_categories WHERE active=1 ORDER BY sort_order ASC`
    ).all() as Array<{ id: number; name: string; slug: string; description: string; sort_order: number }>
    return rows.map(r => ({ id: r.id, name: r.name, slug: r.slug, description: r.description, sortOrder: r.sort_order }))
  }

  private buildWebProducts(): SyncWebProduct[] {
    const rows = this.db.prepare(`
      SELECT wp.*, p.name AS product_name, p.price AS product_price, p.stock_quantity AS product_stock
      FROM web_products wp
      JOIN products p ON p.id = wp.product_id
      ORDER BY wp.sort_order ASC, p.name ASC
    `).all() as Array<{
      product_id: number; product_name: string; product_price: number; product_stock: number
      web_category_id: number | null; featured: number; featured_order: number; gift_categories: string; web_price: number | null; compare_at_price: number | null
      offer_price: number | null; offer_from: string | null; offer_to: string | null; visible: number
      short_description: string; long_description: string; age_min: number | null
      players_min: number | null; players_max: number | null; play_time_min: number | null
      difficulty: number | null; video_url: string; tags: string; sort_order: number
    }>

    const imagesDir = path.join(app.getPath('userData'), 'web-images')

    return rows.map(r => {
      const imgRows = this.db.prepare(
        `SELECT filename, sort_order FROM web_product_images WHERE product_id=? ORDER BY sort_order ASC`
      ).all(r.product_id) as Array<{ filename: string; sort_order: number }>

      const images: SyncWebImage[] = imgRows.map(img => ({
        sortOrder: img.sort_order,
        filename: img.filename,
      }))

      const slug = webProductSlug(r.product_name, r.product_id)
      const price = r.web_price ?? r.product_price

      return {
        productId: r.product_id,
        name: r.product_name,
        slug,
        visible: r.visible === 1,
        featured: r.featured === 1,
        featuredOrder: r.featured_order,
        giftCategories: r.gift_categories,
        price,
        compareAtPrice: r.compare_at_price,
        offerPrice: r.offer_price,
        offerFrom: r.offer_from,
        offerTo: r.offer_to,
        stock: r.product_stock,
        webCategoryId: r.web_category_id,
        shortDescription: r.short_description,
        longDescription: r.long_description,
        ageMin: r.age_min,
        playersMin: r.players_min,
        playersMax: r.players_max,
        playTimeMin: r.play_time_min,
        difficulty: r.difficulty,
        videoUrl: r.video_url,
        tags: r.tags,
        sortOrder: r.sort_order,
        images,
      }
    })
  }

  private buildWebBanners(): SyncWebBanner[] {
    const bannersService = new WebBannersService(this.db)
    if (!bannersService.getConfig().enabled) return []

    const categorySlug = (id: number | null) => id === null ? null
      : (this.db.prepare('SELECT slug FROM web_categories WHERE id=? AND active=1').get(id) as { slug: string } | undefined)?.slug ?? null

    const result: SyncWebBanner[] = []
    for (const b of bannersService.list()) {
      if (!b.active) continue
      let linkHref: string | null = null
      if (b.linkType === 'product') {
        // Un banner que lleva a un producto que no está publicado en la web no se muestra.
        if (b.linkProductUnavailable || b.linkProductId === null || b.linkProductName === null) continue
        linkHref = `/catalogo/${webProductSlug(b.linkProductName, b.linkProductId)}`
      } else if (b.linkType === 'category') {
        const slug = categorySlug(b.linkCategoryId)
        if (!slug) continue
        linkHref = `/catalogo?categoria=${encodeURIComponent(slug)}`
      } else if (b.linkType === 'url') {
        linkHref = b.linkUrl
      } else if (b.linkType === 'products') {
        if (b.productOffers.length === 0) continue
        linkHref = campaignUrl(b.id)
      }
      result.push({
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        badge: b.badge,
        finePrint: b.finePrint,
        theme: b.theme,
        imageFilename: b.imageFilename,
        linkHref,
        linkProductId: b.linkType === 'product' ? b.linkProductId : null,
        buttonText: linkHref ? b.buttonText : '',
        dateFrom: b.dateFrom,
        dateTo: b.dateTo,
        sortOrder: b.sortOrder,
        occasion: b.occasion,
        productIds: b.linkType === 'products' ? b.productOffers.map(o => o.productId) : null,
      })
    }
    return result
  }

  // ── Listar órdenes web locales ────────────────────────────────────────────

  listWebOrders(status?: string): unknown[] {
    // Se incluye 'AUTHORIZED' para que un pedido ya facturado siga apareciendo acá
    // (pestaña "Procesadas") en vez de desaparecer por completo -- su origen sigue
    // siendo un pedido web independientemente de si ya se le generó la factura AFIP
    // o no, así que buscarlo acá tiene que funcionar en los dos casos.
    // OJO: 'AUTHORIZED' por sí solo NO alcanza para identificar un pedido web --
    // es el mismo estado final de CUALQUIER venta facturada, incluidas las de
    // mostrador. El filtro real de "esto vino de la tienda web" es tener una fila
    // en web_orders_processed (se inserta ahí para TODO pedido importado, apenas
    // se procesa -- ver processWebOrder), no el status por sí solo.
    const where = status
      ? `WHERE s.status = ? AND w.sale_id IS NOT NULL`
      : `WHERE w.sale_id IS NOT NULL AND s.status IN ('WEB_ORDER', 'PROCESSED', 'AUTHORIZED')`
    const rows = this.db.prepare(`
      SELECT s.id, s.sale_date, s.total, s.payment_method, s.status, s.created_at,
             s.invoice_number, s.punto_venta,
             c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
             c.doc_type AS customer_doc_type, c.cuit_dni AS customer_doc_number,
             c.address AS customer_address,
             w.external_id, w.processed_at, w.delivery_type, w.delivery_address,
             w.fulfillment_status, w.notified_at, w.delivered_at
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN web_orders_processed w ON w.sale_id = s.id
      ${where}
      ORDER BY s.created_at DESC
      LIMIT 100
    `).all(...(status ? [status] : [])) as Array<Record<string, unknown>>

    return rows.map(r => {
      const items = this.db.prepare(`
        SELECT si.quantity, si.unit_price, p.name AS product_name, si.product_id
        FROM sale_items si
        JOIN products p ON p.id = si.product_id
        WHERE si.sale_id = ?
      `).all(r['id']) as Array<Record<string, unknown>>

      return {
        id: r['id'],
        externalId: r['external_id'] ?? '',
        customerName: r['customer_name'] ?? 'Sin nombre',
        customerEmail: r['customer_email'] ?? '',
        customerPhone: r['customer_phone'] ?? '',
        customerDocType: r['customer_doc_type'] ?? undefined,
        customerDocNumber: r['customer_doc_number'] !== '0' ? r['customer_doc_number'] ?? undefined : undefined,
        // Pedidos importados antes de la migración 049 no tienen delivery_type:
        // se deduce de la dirección del cliente, como se hacía antes.
        deliveryType: r['delivery_type'] ?? (r['customer_address'] ? 'shipping' : 'pickup'),
        deliveryAddress: (r['delivery_type'] ? r['delivery_address'] : r['customer_address']) ?? '',
        fulfillmentStatus: r['fulfillment_status'] ?? 'pending',
        notifiedAt: r['notified_at'] ?? null,
        deliveredAt: r['delivered_at'] ?? null,
        total: r['total'],
        paymentMethod: r['payment_method'],
        status: r['status'],
        invoiceNumber: r['invoice_number'] ?? null,
        puntoVenta: r['punto_venta'] ?? null,
        processedAt: r['processed_at'],
        createdAt: r['created_at'],
        items: items.map(i => ({
          productId: i['product_id'],
          productName: i['product_name'],
          quantity: i['quantity'],
          unitPrice: i['unit_price'],
        })),
      }
    })
  }

  // ── Pull de órdenes web ───────────────────────────────────────────────────

  async pullOrders(): Promise<PullResult> {
    const config = this.getConfig()
    const result: PullResult = { success: false, ordersProcessed: 0, errors: [], timestamp: new Date().toISOString() }

    const blocked = this.pullBlockReason()
    if (blocked) {
      result.errors.push(blocked)
      return result
    }

    if (!config.apiUrl || !config.apiKey) {
      result.errors.push('URL o API key no configurados')
      return result
    }

    try {
      const baseUrl = config.apiUrl.replace(/\/api\/sync\.php$/, '').replace(/\/sync\/?$/, '')
      const orders = await this.fetchOrders(config, baseUrl)

      for (const order of orders) {
        try {
          // La venta la generó la web: no queda a nombre de quien apretó "Sincronizar".
          runAsSystem(() => this.processWebOrder(order))
          await this.markOrderProcessed(config, baseUrl, order.externalId)
          result.ordersProcessed++
        } catch (err) {
          result.errors.push(`Orden ${order.externalId}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      result.success = true
    } catch (err) {
      result.errors.push(err instanceof Error ? err.message : String(err))
    }

    return result
  }

  private fetchOrders(config: SyncConfig, baseUrl: string): Promise<WebOrder[]> {
    return new Promise((resolve, reject) => {
      const url = new URL(`${baseUrl}/api/orders/pending`)
      const isHttps = url.protocol === 'https:'
      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'GET',
        headers: { 'X-Api-Key': config.apiKey },
        agent: isHttps ? httpsAgent : undefined,
      }
      const req = (isHttps ? https : http).request(options, res => {
        let data = ''
        res.on('data', chunk => { data += chunk })
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(JSON.parse(data) as WebOrder[])
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`))
          }
        })
      })
      req.on('error', reject)
      req.setTimeout(15000, () => { req.destroy(); reject(new Error('Timeout')) })
      req.end()
    })
  }

  private processWebOrder(order: WebOrder): void {
    // Idempotencia: si esta orden ya fue importada (p. ej. el servidor la
    // volvió a marcar 'paid' por un reenvío de webhook de MercadoPago),
    // no crear una venta ni descontar stock por segunda vez.
    const already = this.db.prepare(`SELECT 1 FROM web_orders_processed WHERE external_id=?`).get(order.externalId)
    if (already) return

    this.db.transaction(() => {
      // Crear o actualizar cliente
      let customerId: number | null = null
      if (order.customerEmail) {
        const existing = this.db.prepare(`SELECT id, address FROM customers WHERE email=?`).get(order.customerEmail) as { id: number; address: string | null } | undefined
        if (existing) {
          customerId = existing.id
          // Actualizar doc y dirección si hay datos nuevos
          const updates: string[] = []
          const params: unknown[] = []
          if (order.customerDocType && order.customerDocNumber) {
            updates.push('doc_type=?', 'cuit_dni=?')
            params.push(order.customerDocType, order.customerDocNumber)
          }
          if (order.deliveryAddress && order.deliveryAddress !== existing.address) {
            updates.push('address=?')
            params.push(order.deliveryAddress)
          }
          if (order.customerPhone) { updates.push('phone=?'); params.push(order.customerPhone) }
          if (updates.length > 0) {
            params.push(customerId)
            this.db.prepare(`UPDATE customers SET ${updates.join(',')} WHERE id=?`).run(...params)
          }
        } else {
          const docType = order.customerDocType ?? 'DNI'
          const docNumber = order.customerDocNumber ?? '0'
          const res = this.db.prepare(
            `INSERT INTO customers (name, email, phone, doc_type, cuit_dni, condicion_iva, address)
             VALUES (?,?,?,?,?,'Consumidor Final',?)`
          ).run(order.customerName, order.customerEmail, order.customerPhone, docType, docNumber, order.deliveryAddress)
          customerId = res.lastInsertRowid as number
        }
      }

      // Crear venta. Todo pedido web pagado por Checkout Pro se clasifica como
      // 'mercadopago' (nunca 'transferencia' ni 'credito'/'debito'): MP le cobra
      // al vendedor la misma comisión sin importar cómo pagó el comprador dentro
      // del checkout (tarjeta / saldo en cuenta / transferencia propia de MP) —
      // confirmado con el dueño del negocio; el recargo del 10% por tarjeta es un
      // mecanismo de precio aparte, ya incluido en order.total vía otherChargesAmount
      // más abajo, no una comisión distinta. Necesita su propia tasa en Comisiones
      // MP, ver FinanceService.registerSaleIncome / migración 024.
      // Hostinger graba 'mercadopago' en payment_method al crear la orden y ya no
      // lo pisa después con el payment_type_id interno de MP (ver hostinger/api/
      // webhook.php) — pero se ignora `order.paymentMethod` en vez de asumirlo por
      // si queda algún pedido sin procesar de antes de ese fix.
      // order.createdAt viene del servidor de Hostinger en UTC — convertir a fecha
      // local (ART) en vez de tomar el día calendario UTC (ver utcToLocalDate).
      const saleDate = utcToLocalDate(order.createdAt)
      const localPaymentMethod = 'mercadopago'

      // El total del pedido ya incluye envío y/o recargo por tarjeta de crédito,
      // pero sale_items solo tiene los productos — sin esto, el comprobante
      // impreso/emailado muestra un TOTAL más alto que la suma de los ítems sin
      // ninguna explicación (ver conversación: recargo de $2 sobre $20 invisible).
      const chargeLabels: string[] = []
      if (order.shippingAmount > 0) chargeLabels.push('Envío a domicilio')
      if (order.surchargeAmount > 0) chargeLabels.push(`Recargo tarjeta de crédito (${order.surchargePct}%)`)
      const otherChargesAmount = order.shippingAmount + order.surchargeAmount
      const otherChargesLabel = chargeLabels.join(' + ')

      const saleRes = this.db.prepare(`
        INSERT INTO sales (customer_id, sale_date, status, payment_method, total, other_charges_amount, other_charges_label, is_black_sale, created_at)
        VALUES (?,?,'WEB_ORDER',?,?,?,?,0,${sqlLocalNow()})
      `).run(customerId, saleDate, localPaymentMethod, order.total, otherChargesAmount, otherChargesLabel)
      const saleId = saleRes.lastInsertRowid as number

      // Fila espejo en sale_payments -- toda venta tiene al menos una pierna de
      // pago; los pedidos web siempre son de un solo medio (ver split de pago
      // combinado en NewSalePage, que no aplica acá).
      const salePaymentRes = this.db.prepare(`
        INSERT INTO sale_payments (sale_id, payment_method, amount)
        VALUES (?,?,?)
      `).run(saleId, localPaymentMethod, order.total)
      const salePaymentId = salePaymentRes.lastInsertRowid as number

      // Insertar items y descontar stock
      for (const item of order.items) {
        this.db.prepare(`
          INSERT INTO sale_items (sale_id, product_id, quantity, unit_price, tax_rate, subtotal)
          VALUES (?,?,?,?,0,?)
        `).run(saleId, item.productId, item.quantity, item.unitPrice, item.quantity * item.unitPrice)

        this.db.prepare(`
          UPDATE products SET stock_quantity = MAX(0, stock_quantity - ?) WHERE id=?
        `).run(item.quantity, item.productId)

        this.db.prepare(`
          INSERT INTO stock_movements (product_id, type, quantity, reference_type, reference_id, notes)
          VALUES (?,'OUT',?,'WEB_ORDER',?,?)
        `).run(item.productId, item.quantity, saleId, `Venta web ${order.externalId}`)
      }

      // Guardar el external_id para no reprocesar
      this.db.prepare(`
        INSERT OR IGNORE INTO web_orders_processed (external_id, sale_id, processed_at, delivery_type, delivery_address, fulfillment_status)
        VALUES (?,?,${sqlLocalNow()},?,?,'pending')
      `).run(order.externalId, saleId, order.deliveryType === 'shipping' ? 'shipping' : 'pickup', order.deliveryAddress ?? '')

      // Auto-registrar el ingreso a MP-Anabella si corresponde (no bloquea la importación si falla)
      try {
        this.financeService.registerSaleIncome({
          saleId, salePaymentId, paymentMethod: localPaymentMethod, monto: order.total, fecha: saleDate,
        })
      } catch (err) {
        console.error('[sync] Error registrando ingreso financiero automático:', err)
      }
    })()
  }

  async markWebOrderProcessed(externalId: string): Promise<void> {
    const config = this.getConfig()
    const blocked = this.pullBlockReason()
    if (blocked) throw new Error(blocked)
    if (!config.apiUrl || !config.apiKey) throw new Error('Sync no configurado')
    const baseUrl = config.apiUrl.replace(/\/api\/sync\.php$/, '').replace(/\/sync\/?$/, '')
    await this.markOrderProcessed(config, baseUrl, externalId)
    // Actualizar estado local en SQLite
    this.db.prepare(`UPDATE sales SET status='PROCESSED' WHERE id IN (
      SELECT sale_id FROM web_orders_processed WHERE external_id=?
    )`).run(externalId)
  }

  private markOrderProcessed(config: SyncConfig, baseUrl: string, externalId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ status: 'processed' })
      const url = new URL(`${baseUrl}/api/orders/${externalId}/status`)
      const isHttps = url.protocol === 'https:'
      const options = {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Api-Key': config.apiKey },
        agent: isHttps ? httpsAgent : undefined,
      }
      const req = (isHttps ? https : http).request(options, res => {
        res.resume()
        res.on('end', () => resolve())
      })
      req.on('error', reject)
      req.setTimeout(10000, () => { req.destroy(); reject(new Error('Timeout')) })
      req.write(body)
      req.end()
    })
  }

  /**
   * Rotación de los últimos 90 días para el dashboard del celular: promedios y
   * las listas de REPONER y CLAVOS. Si falla, el resto del sync sigue igual.
   */
  private buildRotation(): SyncRotation | null {
    try {
      const r = computeRotation(this.db, addDaysToToday(-89), localToday())
      const item = (i: RotationItem) => ({
        name: i.productName,
        supplier: i.supplierName,
        stock: i.currentStock,
        unitsPerMonth: Math.round(i.unitsPerMonth * 10) / 10,
        daysOfStock: i.daysOfStock === null ? null : Math.round(i.daysOfStock),
        daysWithoutSales: i.daysWithoutSales,
        stockValue: Math.round(i.stockValue),
      })
      return {
        dateFrom: r.dateFrom,
        dateTo: r.dateTo,
        overall: r.overall,
        bySupplier: r.bySupplier,
        byCategory: r.byCategory,
        reponer: r.items.filter(i => i.status === 'reponer')
          .sort((a, b) => (a.daysOfStock ?? 0) - (b.daysOfStock ?? 0) || b.unitsPerMonth - a.unitsPerMonth)
          .map(item),
        clavos: r.items.filter(i => i.status === 'clavo')
          .sort((a, b) => b.stockValue - a.stockValue)
          .map(item),
      }
    } catch (err) {
      console.error('[sync] rotación:', err)
      return null
    }
  }

  private buildStock(): SyncStockItem[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.price, p.cost, p.stock_quantity AS currentStock, p.stock_min AS stockMin,
                COALESCE(tr.percentage, 0) AS taxRate
         FROM products p
         LEFT JOIN tax_rates tr ON tr.id = p.tax_rate_id
         WHERE p.active = 1 ORDER BY p.name ASC`
      )
      .all() as Array<{
        id: number
        name: string
        price: number
        cost: number
        currentStock: number
        stockMin: number
        taxRate: number
      }>

    return rows.map(r => {
      const taxMult    = 1 + r.taxRate / 100
      const precioSinIva = r.taxRate > 0 ? r.price / taxMult : r.price
      const costo      = Math.round(r.cost * taxMult * 100) / 100  // costo + IVA
      const margen     = r.cost > 0 ? Math.round(((precioSinIva / r.cost) - 1) * 10000) / 100 : 0
      return {
        id: r.id,
        name: r.name,
        precio: r.price,
        costo,
        margen,
        currentStock: r.currentStock,
        stockMin: r.stockMin,
        isLow: r.stockMin > 0 && r.currentStock <= r.stockMin,
      }
    })
  }

  private buildVentasHoy(date: string): SyncVentasHoy {
    const summary = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
         FROM sales WHERE sale_date = ? AND status != 'CANCELLED'`
      )
      .get(date) as { count: number; total: number }

    const byMethod = this.db
      .prepare(
        `SELECT payment_method, COALESCE(SUM(total), 0) AS total_amount
         FROM sales WHERE sale_date = ? AND status != 'CANCELLED'
         GROUP BY payment_method`
      )
      .all(date) as Array<{ payment_method: string; total_amount: number }>

    const byPaymentMethod: Record<string, number> = {
      contado_efectivo: 0,
      transferencia: 0,
      debito: 0,
      credito: 0,
    }
    for (const r of byMethod) {
      byPaymentMethod[r.payment_method] = r.total_amount
    }

    const recentRows = this.db
      .prepare(
        `SELECT id, created_at, total, payment_method, status
         FROM sales WHERE sale_date = ? AND status != 'CANCELLED'
         ORDER BY created_at DESC LIMIT 20`
      )
      .all(date) as Array<{
        id: number
        created_at: string
        total: number
        payment_method: string
        status: string
      }>

    return {
      count: summary.count,
      total: summary.total,
      byPaymentMethod,
      recentSales: recentRows.map(r => ({
        id: r.id,
        time: r.created_at.slice(11, 16),
        total: r.total,
        paymentMethod: r.payment_method,
        status: r.status,
        items: this.getSaleItems(r.id),
      })),
    }
  }

  private getSaleItems(saleId: number): Array<{ productName: string; quantity: number }> {
    const items = this.db.prepare(`
      SELECT si.quantity, p.name AS product_name
      FROM sale_items si
      JOIN products p ON p.id = si.product_id
      WHERE si.sale_id = ?
    `).all(saleId) as Array<{ quantity: number; product_name: string }>

    return items.map(i => ({ productName: i.product_name, quantity: i.quantity }))
  }

  private buildSalesHistory(): SyncSaleHistory[] {
    const rows = this.db
      .prepare(
        `SELECT id, sale_date, created_at, total, payment_method, status
         FROM sales WHERE status != 'CANCELLED'
         ORDER BY created_at DESC`
      )
      .all() as Array<{
        id: number
        sale_date: string
        created_at: string
        total: number
        payment_method: string
        status: string
      }>

    return rows.map(r => ({
      id: r.id,
      date: r.sale_date,
      time: r.created_at.slice(11, 16),
      total: r.total,
      paymentMethod: r.payment_method,
      status: r.status,
      items: this.getSaleItems(r.id),
    }))
  }

  private buildCaja(date: string): SyncCaja {
    const session = this.db
      .prepare(`SELECT * FROM cash_register_sessions WHERE session_date = ?`)
      .get(date) as {
        id: number
        session_date: string
        apertura_amount: number
        cierre_amount: number | null
        status: string
      } | undefined

    if (!session) {
      return {
        status: 'no_session',
        sessionDate: null,
        aperturaAmount: 0,
        efectivoVentas: 0,
        ingresosTotal: 0,
        egresosTotal: 0,
        expectedTotal: 0,
      }
    }

    const cajaAccount = this.financeService.getCashAccount()
    const allMovements = cajaAccount
      ? this.financeService.listMovements({ accountId: cajaAccount.id, dateFrom: date, dateTo: date })
      : []
    // Los movimientos generados automáticamente por una venta ya están contados
    // en efectivoVentas — solo los manuales entran en ingresos/egresos.
    const movements = allMovements.filter(m => m.saleId === null)

    const ingresosTotal = movements
      .filter(m => m.tipo === 'ingreso')
      .reduce((s, m) => s + m.monto, 0)
    const egresosTotal = movements
      .filter(m => m.tipo === 'egreso')
      .reduce((s, m) => s + m.monto, 0)

    const efectivoRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(total), 0) AS total
         FROM sales WHERE sale_date = ? AND payment_method = 'contado_efectivo' AND status != 'CANCELLED'`
      )
      .get(date) as { total: number }

    const efectivoVentas = efectivoRow.total
    const expectedTotal =
      session.apertura_amount + efectivoVentas + ingresosTotal - egresosTotal

    return {
      status: session.status as 'open' | 'closed',
      sessionDate: session.session_date,
      aperturaAmount: session.apertura_amount,
      efectivoVentas,
      ingresosTotal,
      egresosTotal,
      expectedTotal,
    }
  }

  // ── HTTP POST ─────────────────────────────────────────────────────────────

  private postPayload(config: SyncConfig, payload: SyncPayload): Promise<void> {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify(payload)
      const parsed = new URL(config.apiUrl)
      const isHttps = parsed.protocol === 'https:'
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Api-Key': config.apiKey,
        },
        agent: isHttps ? httpsAgent : undefined,
      }

      const req = (isHttps ? https : http).request(options, res => {
        let data = ''
        res.on('data', chunk => { data += chunk })
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve()
          } else {
            reject(new Error(`HTTP ${res.statusCode ?? '?'}: ${data.slice(0, 200)}`))
          }
        })
      })

      req.on('error', reject)
      req.setTimeout(30000, () => {
        req.destroy()
        reject(new Error('Timeout al conectar con el servidor'))
      })
      req.write(body)
      req.end()
    })
  }

  // ── Subida de imágenes (separada del payload principal) ───────────────────

  private async syncImages(config: SyncConfig): Promise<void> {
    if (this.imagesSyncRunning) return
    this.imagesSyncRunning = true
    try {
      await this.uploadAllImages(config)
    } finally {
      this.imagesSyncRunning = false
    }
  }

  private uploadedImagesPath(): string {
    return path.join(app.getPath('userData'), UPLOADED_IMAGES_FILENAME)
  }

  private readLocalUploadedImages(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.uploadedImagesPath(), 'utf-8')) as Record<string, string>
    } catch {
      return {}
    }
  }

  /**
   * Qué foto ya está subida en cada lugar de la web. Con la base compartida el
   * registro está en web_image_uploads (lo comparten todas las PCs); la primera
   * vez la PC principal lo carga con su registro local, que ya tenía todo.
   * null: todavía no hay registro compartido y esta PC no es la que lo arma —
   * no se sube nada, para no volver a subir las ~1000 fotos.
   */
  private readUploadedImages(): Record<string, string> | null {
    if (!usesSharedDb()) return this.readLocalUploadedImages()
    // Se crea acá y no en una migración: una migración nueva haría que las PCs
    // con la versión anterior no arranquen hasta actualizarlas (ver migrate.ts),
    // y esta tabla esas versiones ni la miran.
    // key: "p:<productId>:<sortOrder>" / "b:<bannerId>"; signature: "<archivo>|<bytes>".
    if (!this.uploadsTableReady) this.db.exec(`CREATE TABLE IF NOT EXISTS web_image_uploads (
      key         TEXT PRIMARY KEY,
      signature   TEXT NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    this.uploadsTableReady = true
    const rows =this.db.prepare('SELECT key, signature FROM web_image_uploads').all() as
      Array<{ key: string; signature: string }>
    if (rows.length > 0) return Object.fromEntries(rows.map(r => [r.key, r.signature]))
    if (!isPrincipalPc()) return null
    const local = this.readLocalUploadedImages()
    const entries = Object.entries(local)
    if (entries.length > 0) {
      const insert = this.db.prepare(
        `INSERT INTO web_image_uploads (key, signature) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET signature = excluded.signature, uploaded_at = datetime('now')`
      )
      this.db.transaction(() => { for (const [k, v] of entries) insert.run(k, v) })()
      console.log(`[sync] Registro de fotos subidas pasado a la base compartida (${entries.length})`)
    }
    return local
  }

  private saveUploadedImages(uploaded: Record<string, string>, changedKeys: string[]): void {
    if (!usesSharedDb()) {
      fs.writeFileSync(this.uploadedImagesPath(), JSON.stringify(uploaded), 'utf-8')
      return
    }
    const upsert = this.db.prepare(
      `INSERT INTO web_image_uploads (key, signature) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET signature = excluded.signature, uploaded_at = datetime('now')`
    )
    this.db.transaction(() => { for (const k of changedKeys) upsert.run(k, uploaded[k]) })()
  }

  private async uploadAllImages(config: SyncConfig): Promise<void> {
    const baseUrl = config.apiUrl.replace(/\/api\/sync\.php$/, '')
    const uploadUrl = new URL(`${baseUrl}/api/upload-image.php`)
    const uploaded = this.readUploadedImages()
    if (!uploaded) {
      console.log('[sync] Fotos sin subir: falta que la PC principal sincronice una vez con esta versión')
      return
    }
    let changed: string[] = []
    let pending = 0

    const save = () => {
      if (changed.length === 0) return
      try {
        this.saveUploadedImages(uploaded, changed)
        changed = []
      } catch {
        // si no se puede guardar, en el próximo sync se vuelven a subir
      }
    }

    // Sube una imagen solo si cambió desde la última vez que se subió a ese lugar.
    // (No se puede verificar contra lo publicado: la CDN de Hostinger cachea y
    // recomprime las imágenes, así que el tamaño servido no coincide con el real.)
    const ensure = async (
      key: string,
      filename: string,
      target: { productId: number; sortOrder: number } | { bannerId: number },
    ) => {
      // Con la base compartida la foto pudo cargarse en otra PC: se trae de la base.
      const filePath = imagePath(filename)
      if (!fs.existsSync(filePath)) return
      const signature = `${filename}|${fs.statSync(filePath).size}`
      if (uploaded[key] === signature) return
      if (await this.postImage(config, uploadUrl, filePath, target)) {
        uploaded[key] = signature
        changed.push(key)
        pending++
      }
    }

    try {
      // Primero las imágenes propias de los banners (son pocas): antes iban al
      // final y el banner se veía con la imagen rota hasta que terminaban de
      // subirse todas las de productos. upload-image.php las guarda con el
      // nombre que ya recibió en el payload del sync.
      for (const banner of this.buildWebBanners()) {
        if (!banner.imageFilename) continue
        await ensure(`b:${banner.id}`, banner.imageFilename, { bannerId: banner.id })
      }
      save()

      const rows = this.db.prepare(`
        SELECT wp.product_id, wpi.filename, wpi.sort_order
        FROM web_product_images wpi
        JOIN web_products wp ON wp.product_id = wpi.product_id
        WHERE wp.visible = 1
        ORDER BY wp.product_id, wpi.sort_order
      `).all() as Array<{ product_id: number; filename: string; sort_order: number }>

      for (const row of rows) {
        // Clave = lugar en el servidor (upload-image.php la guarda como img_<orden> del producto)
        await ensure(`p:${row.product_id}:${row.sort_order}`, row.filename,
          { productId: row.product_id, sortOrder: row.sort_order })
        // Se guarda de a tandas para no perder lo avanzado si la app se cierra a mitad.
        if (pending >= 25) { save(); pending = 0 }
      }
    } finally {
      save()
    }
  }

  private async postImage(
    config: SyncConfig,
    uploadUrl: URL,
    filePath: string,
    target: { productId: number; sortOrder: number } | { bannerId: number },
  ): Promise<boolean> {
    if (!fs.existsSync(filePath)) return false
    const isHttps = uploadUrl.protocol === 'https:'
    const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'jpeg'
    const mime = ext === 'jpg' ? 'jpeg' : ext
    const base64 = fs.readFileSync(filePath).toString('base64')
    const body = JSON.stringify({
      ...target,
      base64: `data:image/${mime};base64,${base64}`,
    })

    // true solo si upload-image.php confirmó { ok: true }
    return new Promise<boolean>((resolve) => {
      const options = {
        hostname: uploadUrl.hostname,
        port: uploadUrl.port || (isHttps ? 443 : 80),
        path: uploadUrl.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Api-Key': config.apiKey,
        },
        agent: isHttps ? httpsAgent : undefined,
      }
      const req = (isHttps ? https : http).request(options, res => {
        let data = ''
        res.on('data', chunk => { data += chunk })
        res.on('end', () => {
          try {
            resolve(res.statusCode === 200 && (JSON.parse(data) as { ok?: boolean }).ok === true)
          } catch {
            resolve(false)
          }
        })
      })
      req.on('error', () => resolve(false))
      req.setTimeout(30000, () => { req.destroy(); resolve(false) })
      req.write(body)
      req.end()
    })
  }
}
