export interface SalesSummary {
  date: string
  salesCount: number
  totalAmount: number
  authorizedCount: number
  internalReceiptCount: number
  processedCount: number
}

export interface ProductReport {
  productId: number
  productName: string
  sku: string
  totalSold: number
  totalRevenue: number
}

export interface StockReport {
  productId: number
  productName: string
  sku: string
  barcode: string | null
  currentStock: number
  stockMin: number
  isLow: boolean
  lastMovementDate: string | null
}

export interface DailySummaryReport {
  date: string
  salesCount: number
  authorizedInvoices: number
  internalReceipts: number
  totalGross: number
  totalTax: number
  totalNet: number
  whiteSalesCount: number
  whiteSalesTotal: number
  blackSalesCount: number
  blackSalesTotal: number
}

export interface ReportFilters {
  dateFrom?: string
  dateTo?: string
  productId?: number
  categoryId?: number
  supplierId?: number
}

export interface RankingItem {
  productId: number
  productName: string
  sku: string
  value: number   // cantidad vendida ó ganancia neta según el reporte
}

export interface ProductSalesSummaryItem {
  productId: number
  productName: string
  sku: string
  barcode: string | null
  quantity: number
  revenue: number
  profit: number
}

export interface PurchaseItem {
  movementId: number
  productId: number
  productName: string
  sku: string
  quantity: number
  unitCost: number
  unitPrice: number
  subtotalCost: number
  subtotalPrice: number
}

export interface PurchaseVoucherGroup {
  voucherType: string | null
  voucherNumber: string | null
  voucherDate: string | null
  items: PurchaseItem[]
  totalCost: number
  totalPrice: number
}

export interface PurchaseSupplierGroup {
  supplierId: number | null
  supplierName: string
  vouchers: PurchaseVoucherGroup[]
  totalCost: number
  totalPrice: number
}

export interface PurchasesReport {
  suppliers: PurchaseSupplierGroup[]
  grandTotalCost: number
  grandTotalPrice: number
  incompleteCount: number
}

export interface IncompleteEntry {
  movementId: number
  productId: number
  productName: string
  quantity: number
  createdAt: string
  supplierId: number | null
  supplierName: string | null
  voucherType: string | null
  voucherNumber: string | null
  voucherDate: string | null
  notes: string
}

export interface ExchangeDifference {
  source: 'sin_ticket' | 'con_ticket'
  exchangeId: number
  /** Venta original (solo cambios con ticket). */
  saleId: number | null
  date: string
  createdAt: string
  amount: number
  paymentMethod: string
}

// ── Rotación de artículos ─────────────────────────────────────────────────────

/** reponer: se agota en pocos días · clavo: parado · nuevo: recién ingresado (fuera de promedios) */
export type RotationStatus = 'ok' | 'reponer' | 'clavo' | 'nuevo'

export interface RotationItem {
  productId: number
  sku: string
  productName: string
  supplierId: number | null
  supplierName: string
  categoryId: number | null
  categoryName: string
  unitCost: number
  currentStock: number
  /** Stock actual × costo */
  stockValue: number
  /** Unidades vendidas en el período, netas de devoluciones/cambios/anulaciones */
  sold: number
  /** Días del período con stock (o con alguna venta) */
  daysAvailable: number
  /** Stock promedio en los días con stock */
  avgStock: number
  /** Veces que rota en el período (vendido ÷ stock promedio); null sin stock promedio */
  turns: number | null
  unitsPerMonth: number
  /** Días que tarda en venderse el stock promedio; null si no se vendió */
  daysToSell: number | null
  /** Días que dura el stock actual; null si hay stock pero no se vende (infinito) */
  daysOfStock: number | null
  lastSaleDate: string | null
  /** Días desde la última venta (o desde el primer ingreso si nunca se vendió) */
  daysWithoutSales: number | null
  isNew: boolean
  status: RotationStatus
}

export interface RotationGroup {
  key: string
  name: string
  productCount: number
  /** Ponderado por valor a costo */
  turns: number | null
  daysToSell: number | null
  daysOfStock: number | null
  unitsPerMonth: number
  unitsSold: number
  stockValue: number
  reponerCount: number
  clavoCount: number
  /** Valor a costo inmovilizado en clavos */
  clavoValue: number
  /** Artículos sin costo cargado (no pesan en los promedios) */
  withoutCostCount: number
}

export interface RotationReport {
  dateFrom: string
  dateTo: string
  periodDays: number
  thresholds: {
    reponerMaxDays: number
    clavoDaysWithoutSales: number
    clavoMaxDaysOfStock: number
    newProductDays: number
  }
  overall: RotationGroup
  bySupplier: RotationGroup[]
  byCategory: RotationGroup[]
  items: RotationItem[]
}
