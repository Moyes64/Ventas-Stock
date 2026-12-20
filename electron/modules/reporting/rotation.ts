import type { Database } from 'better-sqlite3'
import { localToday } from '../../lib/date'
import type { RotationGroup, RotationItem, RotationReport, RotationStatus } from './types'

/** Antes de esta fecha los datos de ventas no son confiables (hueco 10/05–23/06/2026). */
export const ROTATION_MIN_DATE = '2026-06-24'
/** REPONER: con el ritmo de venta actual, el stock alcanza para esta cantidad de días o menos. */
export const REPONER_MAX_DAYS = 15
/** CLAVO: tiene stock y no se vendió ninguno en esta cantidad de días... */
export const CLAVO_DAYS_WITHOUT_SALES = 90
/** ...o se vende tan lento que el stock actual dura más que esto. */
export const CLAVO_MAX_DAYS_OF_STOCK = 180
/** Artículos con su primer movimiento hace menos de esto: "nuevo", fuera de los promedios. */
export const NEW_PRODUCT_DAYS = 30

/**
 * Efecto real de un movimiento sobre el stock. Las cantidades no se graban con
 * signo homogéneo: SALE/EXIT/OUT (pedidos web) se guardan positivas y restan;
 * ADJUSTMENT lleva su signo; el resto (ENTRY, IN de cambios) suma.
 */
export function movementDelta(type: string, quantity: number): number {
  if (type === 'EXIT' || type === 'SALE' || type === 'OUT') return -Math.abs(quantity)
  if (type === 'ADJUSTMENT') return quantity
  return Math.abs(quantity)
}

/**
 * Movimientos que cuentan como venta (o su reversión): ventas del local y Venta N,
 * pedidos web, ventas anuladas, cambios y devoluciones. Los ajustes, roturas y
 * los ingresos de mercadería no cuentan como rotación.
 */
function isSaleMovement(type: string, referenceType: string | null): boolean {
  if (type === 'SALE') return true
  return referenceType === 'WEB_ORDER' || referenceType === 'SALE_CANCEL'
    || referenceType === 'CAMBIO' || referenceType === 'DEVOLUCION_SIN_TICKET'
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T12:00:00`).getTime() - new Date(`${from}T12:00:00`).getTime()) / 86_400_000)
}

interface ProductRow {
  id: number
  sku: string
  name: string
  cost: number
  stock: number
  supplierId: number | null
  supplierName: string | null
  categoryId: number | null
  categoryName: string | null
}

interface MovementRow {
  productId: number
  type: string
  quantity: number
  referenceType: string | null
  day: string
}

/**
 * Reporte de rotación. El stock de cada día se reconstruye hacia atrás desde el
 * stock actual con el kardex (stock_movements), que cuadra con products.stock_quantity.
 *
 * Por artículo, sobre los días del período en que hubo stock (o hubo venta):
 * - vendido = ventas netas de devoluciones/cambios/anulaciones
 * - stock promedio = promedio del stock al cierre de esos días
 * - veces que rota = vendido ÷ stock promedio
 * - venta diaria = vendido ÷ días con stock → unidades/mes = × 30
 * - días para venderse = stock promedio ÷ venta diaria
 * - días de stock = stock actual ÷ venta diaria
 */
export function computeRotation(db: Database, dateFromInput?: string, dateToInput?: string): RotationReport {
  const today = localToday()
  const clamp = (d: string) => (d < ROTATION_MIN_DATE ? ROTATION_MIN_DATE : d > today ? today : d)
  let dateFrom = clamp(dateFromInput || ROTATION_MIN_DATE)
  let dateTo = clamp(dateToInput || today)
  if (dateFrom > dateTo) [dateFrom, dateTo] = [dateTo, dateFrom]
  const periodDays = daysBetween(dateFrom, dateTo) + 1

  const products = db.prepare(
    `SELECT p.id, p.sku, p.name, p.cost, p.stock_quantity AS stock,
            p.supplier_id AS supplierId, s.name AS supplierName,
            wc.id AS categoryId, wc.name AS categoryName
     FROM products p
     LEFT JOIN suppliers s ON s.id = p.supplier_id
     LEFT JOIN web_products wp ON wp.product_id = p.id
     LEFT JOIN web_categories wc ON wc.id = wp.web_category_id
     WHERE p.active = 1`
  ).all() as ProductRow[]

  const movements = db.prepare(
    `SELECT product_id AS productId, type, quantity, reference_type AS referenceType,
            substr(created_at, 1, 10) AS day
     FROM stock_movements
     ORDER BY created_at, id`
  ).all() as MovementRow[]

  const byProduct = new Map<number, MovementRow[]>()
  for (const m of movements) {
    let list = byProduct.get(m.productId)
    if (!list) { list = []; byProduct.set(m.productId, list) }
    list.push(m)
  }

  const items: RotationItem[] = []
  for (const p of products) {
    const mvts = byProduct.get(p.id) ?? []

    // Cambios de stock y ventas netas por día, y datos de toda la historia
    const deltaByDay = new Map<string, number>()
    const soldByDay = new Map<string, number>()
    let firstMovement: string | null = null
    let lastSale: string | null = null
    for (const m of mvts) {
      const delta = movementDelta(m.type, m.quantity)
      deltaByDay.set(m.day, (deltaByDay.get(m.day) ?? 0) + delta)
      if (firstMovement === null || m.day < firstMovement) firstMovement = m.day
      if (isSaleMovement(m.type, m.referenceType)) {
        soldByDay.set(m.day, (soldByDay.get(m.day) ?? 0) - delta)
        if (m.type === 'SALE' || (m.referenceType === 'WEB_ORDER' && delta < 0)) {
          if (lastSale === null || m.day > lastSale) lastSale = m.day
        }
      }
    }

    // Stock al cierre de dateTo = stock actual − movimientos posteriores
    let closing = p.stock
    for (const [day, delta] of deltaByDay) if (day > dateTo) closing -= delta

    // Recorrido hacia atrás: stock al cierre de cada día del período
    let sold = 0
    let daysAvailable = 0
    let stockSumAvailable = 0
    let endOfDay = closing
    for (let i = 0, day = dateTo; i < periodDays; i++, day = addDays(day, -1)) {
      const dayDelta = deltaByDay.get(day) ?? 0
      const opening = endOfDay - dayDelta
      const daySold = soldByDay.get(day) ?? 0
      sold += daySold
      if (opening > 0 || endOfDay > 0 || daySold > 0) {
        daysAvailable++
        // Si se vendió todo en el día, el cierre es 0: se toma el mayor entre apertura y cierre
        stockSumAvailable += Math.max(endOfDay, opening, 0)
      }
      endOfDay = opening
    }

    if (daysAvailable === 0 && sold <= 0) continue // ni stock ni ventas en el período

    const avgStock = daysAvailable > 0 ? stockSumAvailable / daysAvailable : 0
    const dailyRate = daysAvailable > 0 && sold > 0 ? sold / daysAvailable : 0
    const turns = avgStock > 0 ? Math.max(sold, 0) / avgStock : null
    const daysToSell = dailyRate > 0 ? avgStock / dailyRate : null
    const daysOfStock = dailyRate > 0 ? p.stock / dailyRate : (p.stock > 0 ? null : 0)
    const isNew = firstMovement !== null && daysBetween(firstMovement, today) < NEW_PRODUCT_DAYS

    // Desde cuándo está sin venderse: última venta, o el primer ingreso si nunca se vendió
    const idleSince = lastSale ?? firstMovement
    const daysWithoutSales = idleSince ? daysBetween(idleSince, today) : null

    let status: RotationStatus = 'ok'
    if (isNew) status = 'nuevo'
    else if (dailyRate > 0 && p.stock / dailyRate <= REPONER_MAX_DAYS) status = 'reponer'
    else if (p.stock > 0 && (
      (daysWithoutSales !== null && daysWithoutSales >= CLAVO_DAYS_WITHOUT_SALES)
      || (dailyRate > 0 && p.stock / dailyRate > CLAVO_MAX_DAYS_OF_STOCK)
    )) status = 'clavo'

    items.push({
      productId: p.id,
      sku: p.sku,
      productName: p.name,
      supplierId: p.supplierId,
      supplierName: p.supplierName ?? 'Sin proveedor',
      categoryId: p.categoryId,
      categoryName: p.categoryName ?? 'Sin categoría',
      unitCost: p.cost,
      currentStock: p.stock,
      stockValue: p.stock * p.cost,
      sold: Math.max(sold, 0),
      daysAvailable,
      avgStock,
      turns,
      unitsPerMonth: dailyRate * 30,
      daysToSell,
      daysOfStock,
      lastSaleDate: lastSale,
      daysWithoutSales,
      isNew,
      status,
    })
  }

  items.sort((a, b) => (b.turns ?? -1) - (a.turns ?? -1) || b.sold - a.sold)

  const counted = items.filter(i => !i.isNew)
  const group = (key: (i: RotationItem) => string, label: (i: RotationItem) => string): RotationGroup[] => {
    const map = new Map<string, RotationItem[]>()
    for (const i of counted) {
      const k = key(i)
      const list = map.get(k)
      if (list) list.push(i); else map.set(k, [i])
    }
    return [...map.entries()]
      .map(([k, list]) => aggregate(k, label(list[0]), list))
      .sort((a, b) => (b.turns ?? -1) - (a.turns ?? -1))
  }

  return {
    dateFrom,
    dateTo,
    periodDays,
    thresholds: {
      reponerMaxDays: REPONER_MAX_DAYS,
      clavoDaysWithoutSales: CLAVO_DAYS_WITHOUT_SALES,
      clavoMaxDaysOfStock: CLAVO_MAX_DAYS_OF_STOCK,
      newProductDays: NEW_PRODUCT_DAYS,
    },
    overall: aggregate('all', 'Total del negocio', counted),
    bySupplier: group(i => String(i.supplierId ?? 'none'), i => i.supplierName),
    byCategory: group(i => String(i.categoryId ?? 'none'), i => i.categoryName),
    items,
  }
}

/**
 * Promedios de un grupo ponderados por valor a costo: un artículo caro pesa más
 * que uno barato. Los artículos sin costo cargado no pesan en los promedios.
 */
function aggregate(key: string, name: string, list: RotationItem[]): RotationGroup {
  let soldCost = 0
  let avgStockCost = 0
  let dailyCost = 0
  let unitsPerMonth = 0
  let stockValue = 0
  let clavoValue = 0
  let reponer = 0
  let clavos = 0
  let withoutCost = 0
  for (const i of list) {
    const dailyRate = i.unitsPerMonth / 30
    soldCost += i.sold * i.unitCost
    avgStockCost += i.avgStock * i.unitCost
    dailyCost += dailyRate * i.unitCost
    unitsPerMonth += i.unitsPerMonth
    stockValue += i.stockValue
    if (i.status === 'reponer') reponer++
    if (i.status === 'clavo') { clavos++; clavoValue += i.stockValue }
    if (!(i.unitCost > 0)) withoutCost++
  }
  return {
    key,
    name,
    productCount: list.length,
    turns: avgStockCost > 0 ? soldCost / avgStockCost : null,
    daysToSell: dailyCost > 0 ? avgStockCost / dailyCost : null,
    daysOfStock: dailyCost > 0 ? stockValue / dailyCost : null,
    unitsPerMonth,
    unitsSold: list.reduce((s, i) => s + i.sold, 0),
    stockValue,
    reponerCount: reponer,
    clavoCount: clavos,
    clavoValue,
    withoutCostCount: withoutCost,
  }
}
