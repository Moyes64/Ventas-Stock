/**
 * TypeScript types for the IPC bridge exposed by preload.ts
 * These mirror the shapes returned by the main process modules.
 */

export interface LoginResult {
  success: boolean
  user?: AuthenticatedUser
  error?: string
}

export interface AuthenticatedUser {
  id: number
  username: string
  name: string
  role: Role
  permissions: Permission[]
}

export interface Role {
  id: number
  name: string
  description: string
}

export interface Permission {
  id: number
  roleId: number
  module: string
  action: string
}

/** Sección a la que se le puede dar acceso por rol (lista fija del sistema). */
export interface PermissionAreaInfo {
  key: string
  label: string
  description: string
}

export interface RoleWithPermissions extends Role {
  permissions: Permission[]
  userCount: number
}

export interface PrincipalStatus {
  /** true = base compartida en la nube (Turso); false = archivo local, una sola PC. */
  sharedDb: boolean
  machineName: string
  isPrincipal: boolean
  /** Nombre de la PC principal (null: todavía no se eligió ninguna). */
  principalName: string | null
  principalSince: string | null
  /** Versión instalada de la app (la pone el empaquetado: 1.1.<commits>). */
  appVersion?: string
}

export interface RoleInput {
  name: string
  description: string
  /** Claves de PermissionAreaInfo a las que accede el rol. */
  areas: string[]
}

export interface User {
  id: number
  username: string
  name: string
  roleId: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface TaxRate {
  id: number
  name: string
  percentage: number
  afipCode: number
}

export interface Category {
  id: number
  name: string
  description: string
}

export interface Product {
  id: number
  sku: string
  barcode: string | null
  name: string
  description: string
  categoryId: number | null
  supplierId: number | null
  supplierCode: string
  price: number
  /** Precio de oferta vigente hoy en el mostrador (banners con "Vale también en el mostrador"); null = sin oferta. `price` es siempre el de lista. */
  offerPrice: number | null
  cost: number
  taxRateId: number
  gainPercent: number
  active: boolean
  stockQuantity: number
  stockMin: number
  createdAt: string
  updatedAt: string
}

export interface Customer {
  id: number
  name: string
  cuitDni: string
  docType: string
  condicionIva: string
  address: string
  email: string
  phone: string
  notes: string
  createdAt: string
  updatedAt: string
}

export interface Supplier {
  id: number
  name: string
  cuit: string
  address: string
  email: string
  phone: string
  contact: string
  notes: string
  active: boolean
  createdAt: string
  updatedAt: string
}

// Actualización de precios por proveedor (planilla excel)
export interface ExcelPriceRow {
  sku: string
  barcode: string
  description: string
  price: number
  rowNumber: number
}

export interface ParseExcelResult {
  rows: ExcelPriceRow[]
  warnings: string[]
  detectedColumns: {
    sku: string | null
    barcode: string | null
    description: string | null
    price: string | null
  }
}

export interface PriceUpdateItem {
  productId: number
  cost: number
  price: number
  gainPercent: number
  supplierCode?: string
}

export interface StockItem {
  productId: number
  productName: string
  sku: string
  barcode: string | null
  supplierId: number | null
  currentStock: number
  stockMin: number
  isLow: boolean
}

export interface StockMovement {
  id: number
  productId: number
  productName?: string
  /** Quién lo registró (null: el sistema o anterior al login). */
  userName: string | null
  type: string
  quantity: number
  referenceType: string | null
  referenceId: number | null
  notes: string
  userId: number | null
  createdAt: string
  voucherType: string | null
  voucherNumber: string | null
  voucherDate: string | null
  supplierId: number | null
  supplierName: string | null
}

export type SaleStatus =
  | 'PENDING_CAE'
  | 'AUTHORIZED'
  | 'REJECTED'
  | 'INTERNAL_RECEIPT'
  | 'WEB_ORDER'
  | 'PROCESSED'
  | 'CANCELLED'
export type PaymentMethod =
  | 'contado_efectivo'
  | 'transferencia'
  | 'debito'
  | 'credito'
  | 'credito_cliente'
  | 'WEB_ORDER'
  | 'mercadopago'
  | 'qr'
  | 'mixto'
  | 'fiserv_qr'
  | 'fiserv_debito'
  | 'fiserv_credito_1'
  | 'fiserv_credito_2'
  | 'fiserv_credito_3'
  | 'mp_ariel'

export interface SalePayment {
  id: number
  saleId: number
  paymentMethod: PaymentMethod
  amount: number
  createdAt: string
}

export interface SaleItem {
  id?: number
  saleId?: number
  productId: number
  productName?: string
  quantity: number
  unitPrice: number
  taxRate: number
  subtotal: number
}

export interface AppliedParameter {
  id?: number
  parameterId?: number | null
  descripcion: string
  porcentaje: number
  tipo: '+' | '-'
}

export interface Sale {
  id: number
  customerId: number | null
  customerName?: string
  customerEmail?: string
  userId: number | null
  /** Quién la cargó (null: la generó el sistema o es anterior al login). */
  userName: string | null
  status: SaleStatus
  subtotal: number        // Adjusted subtotal without IVA (after parameters)
  taxAmount: number       // IVA on adjusted subtotal
  total: number           // subtotal + taxAmount
  discountAmount: number  // Net reduction in subtotal (positive = money saved)
  otherChargesAmount: number  // Envío / recargo tarjeta (ventas web) — ya incluido en `total`
  otherChargesLabel: string
  paymentMethod: PaymentMethod
  saleDate: string
  invoiceType: number | null
  invoiceNumber: number | null
  puntoVenta: number | null
  cae: string | null
  caeVto: string | null
  afipError: string | null
  isBlackSale: boolean
  createdAt: string
  updatedAt: string
  items?: SaleItem[]
  appliedParameters?: AppliedParameter[]
  payments?: SalePayment[]
  // Último envío de la factura por email (ver sale_email_log / mail.handlers.ts) — null si nunca se envió
  lastEmailTo: string | null
  lastEmailStatus: 'sent' | 'error' | null
  lastEmailSentAt: string | null
  /** Nota de crédito que anuló la factura (null si no tiene). */
  creditNote: SaleCreditNote | null
}

export interface SaleCreditNote {
  invoiceType: number   // 13 = NC C
  puntoVenta: number
  number: number
  cae: string
  caeVto: string | null
  issueDate: string     // YYYY-MM-DD
}

export interface SaleEmailLogEntry {
  id: number
  saleId: number
  toEmail: string
  bccEmail: string | null
  subject: string
  status: 'sent' | 'error'
  error: string | null
  sentAt: string
}

export interface BackupInfo {
  filename: string
  path: string
  sizeBytes: number
  createdAt: string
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

export interface SalesSummary {
  date: string
  salesCount: number
  totalAmount: number
  authorizedCount: number
  internalReceiptCount: number
  processedCount: number
}

/** Diferencia a favor del comercio cobrada en un cambio (con o sin ticket). No es una venta. */
export interface ExchangeDifference {
  source: 'sin_ticket' | 'con_ticket'
  exchangeId: number
  saleId: number | null
  date: string
  createdAt: string
  amount: number
  paymentMethod: string
}

export interface SearchBucketCount {
  value: string
  label: string
  count: number
}

export interface SearchAnalyticsReport {
  totalSearches: number
  priceBuckets: SearchBucketCount[]
  /** Estampillas de categoría de regalo; ausente si search-logs.php es anterior a esa versión */
  giftBuckets?: SearchBucketCount[]
}

/** Juego del catálogo sugerido por clientes en la web */
export interface GameSuggestion {
  productId: number
  game: string
  count: number
  lastAt: string
}

export interface RankingItem {
  productId: number
  productName: string
  sku: string
  value: number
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

export interface Parameter {
  id: number
  descripcion: string
  porcentaje: number
  tipo: '+' | '-'
  createdAt: string
  updatedAt: string
}

export type SessionStatus = 'open' | 'closed'

export interface CashSession {
  id: number
  sessionDate: string
  aperturaAmount: number
  cierreAmount: number | null
  status: SessionStatus
  createdAt: string
  updatedAt: string
  /** Nombre de quien abrió / cerró la caja (null: anterior al login). */
  openedBy: string | null
  closedBy: string | null
}

// ── System Params ─────────────────────────────────────────────────────────

export interface SystemParams {
  denominacion: string
  calle: string
  numero: string
  codigoPostal: string
  contactoNombre: string
  contactoEmail: string
  telefonoContacto: string
  categoriaIva: 'Monotributo' | 'Responsable Inscripto'
  cuitCuil: string
  inicioActividades: string
  condicionIIBB: 'Exento' | 'Inscripto'
  nroIIBB: string
  anthropicApiKey: string
  ambienteArca: 'homologacion' | 'produccion'
  puntoVenta: string
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpPass: string
  smtpFromName: string
  smtpBcc: string                    // Copia oculta de cada factura enviada (registro propio, ver sale_email_log)
  costoEnvioWeb: number
  recargoTarjetaCreditoWeb: number
  diasCambio: number
}

// ── Crédito de clientes ──────────────────────────────────────────────────

export interface CreditRecord {
  id: number
  amount: number
  type: 'CAMBIO' | 'DEVOLUCION' | 'USO' | 'AJUSTE'
  reference_id: number | null
  notes: string | null
  created_at: string
}

// ── Cambios y Devoluciones ───────────────────────────────────────────────

export interface ExchangePreview {
  ok: boolean
  error?: string
  saleId?: number
  saleDate?: string
  productId?: number
  productName?: string
  customerId?: number | null
  customerName?: string
  qty?: number
  amount?: number
  alreadyExchanged?: boolean
  expired?: boolean
  diasCambio?: number
  vencimiento?: string
}

export interface ExchangeNewItemInput {
  productId: number
  quantity: number
  unitPrice: number
}

export interface ConfirmExchangeInput {
  rawQr: string
  notes?: string
  newItem?: ExchangeNewItemInput | null
  settlementMethod?: string
}

export interface ConfirmExchangeResult {
  ok: boolean
  error?: string
  creditId?: number
  difference?: number
}

export interface ExchangeRecord {
  id: number
  sale_id: number
  quantity: number
  amount: number
  notes: string | null
  created_at: string
  product_name: string
  customer_name: string | null
  new_quantity: number | null
  new_unit_price: number | null
  new_total: number | null
  difference: number
  settlement_method: string | null
  new_product_name: string | null
}

// ── Devolución sin ticket de cambio ────────────────────────────────────────

export interface FreeExchangeItemInput {
  productId: number
  quantity: number
  unitPrice: number
}

export interface ConfirmFreeExchangeInput {
  customerId?: number | null
  returnedItems: FreeExchangeItemInput[]
  newItems: FreeExchangeItemInput[]
  settlementMethod?: string
  notes?: string
}

export interface ConfirmFreeExchangeResult {
  ok: boolean
  error?: string
  id?: number
  returnedTotal?: number
  newTotal?: number
  difference?: number
}

export interface FreeExchangeItemRecord {
  free_exchange_id: number
  direction: 'RETURN' | 'NEW'
  quantity: number
  unit_price: number
  subtotal: number
  product_name: string
}

export interface FreeExchangeRecord {
  id: number
  customer_id: number | null
  customer_name: string | null
  returned_total: number
  new_total: number
  difference: number
  settlement_method: string | null
  notes: string | null
  created_at: string
  items: FreeExchangeItemRecord[]
}

// ── Web Catalog ──────────────────────────────────────────────────────────

export interface WebCategory {
  id: number
  name: string
  slug: string
  description: string
  sortOrder: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface WebProductImage {
  id: number
  productId: number
  filename: string
  sortOrder: number
  createdAt: string
}

export interface WebProduct {
  id: number
  productId: number
  webCategoryId: number | null
  visible: boolean
  featured: boolean
  featuredOrder: number
  giftCategories: string[]
  webPrice: number | null
  compareAtPrice: number | null
  offerPrice: number | null
  offerFrom: string | null
  offerTo: string | null
  shortDescription: string
  longDescription: string
  ageMin: number | null
  playersMin: number | null
  playersMax: number | null
  playTimeMin: number | null
  difficulty: number | null
  videoUrl: string
  tags: string
  sortOrder: number
  createdAt: string
  updatedAt: string
  productName: string
  productPrice: number
  productStock: number
  productSku: string
  supplierName: string | null
  images: WebProductImage[]
}

export type WebBannerTheme = 'gold' | 'navy'
export type WebBannerLinkType = 'none' | 'product' | 'products' | 'category' | 'url'
/** Ocasión del banner: define colores y adornos en la web ('' = banner común) */
export type WebBannerOccasion = '' | 'navidad' | 'reyes' | 'nino' | 'madre' | 'padre' | 'verano' | 'ofertas'

/** Producto elegido para un banner de campaña; offerPrice null = va a su precio actual */
export interface WebBannerProductOffer {
  productId: number
  offerPrice: number | null
  /** % de descuento cargado; sin valor si se cargó el precio a mano */
  pct?: number
  /** Sigue el descuento general del banner (pct es el general) */
  general?: boolean
}

export interface WebBanner {
  id: number
  title: string
  subtitle: string
  badge: string
  finePrint: string
  theme: WebBannerTheme
  imageFilename: string | null
  linkType: WebBannerLinkType
  linkProductId: number | null
  linkCategoryId: number | null
  linkUrl: string
  buttonText: string
  dateFrom: string | null
  dateTo: string | null
  active: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
  linkProductName: string | null
  linkProductUnavailable: boolean
  linkProductPrice: number | null
  linkProductWebPrice: number | null
  linkProductOfferPrice: number | null
  linkProductCompareAtPrice: number | null
  linkProductImageFilename: string | null
  linkCategoryName: string | null
  occasion: WebBannerOccasion
  /** Los precios de oferta de este banner valen también en el mostrador (si no, solo en la web) */
  inStore: boolean
  /** Solo con linkType 'products': los productos de la promoción */
  productOffers: WebBannerProductOffer[]
}

export interface SaveWebBannerInput {
  title: string
  subtitle: string
  badge: string
  finePrint: string
  theme: WebBannerTheme
  linkType: WebBannerLinkType
  linkProductId: number | null
  linkCategoryId: number | null
  linkUrl: string
  buttonText: string
  dateFrom: string | null
  dateTo: string | null
  active: boolean
  sortOrder: number
  productOffer?: { offerPrice: number | null; compareAtPrice: number | null }
  /** undefined = no tocar la que ya tiene */
  occasion?: WebBannerOccasion
  /** undefined = no tocar la que ya tiene (banner nuevo: solo web) */
  inStore?: boolean
  /** Solo con linkType 'products'. undefined = no tocar la selección que ya tiene */
  productOffers?: WebBannerProductOffer[]
}

export interface WebBannersConfig {
  enabled: boolean
}

export interface UnpublishedProduct {
  id: number
  name: string
  sku: string
  price: number
  stock: number
  supplierId: number | null
  supplierName: string | null
}

// ── Remito Scanner ────────────────────────────────────────────────────────

export interface RemitoItem {
  articulo: string
  descripcion: string
  cantidad: number
  codigoBarras: string | null
}

export interface RemitoExtracted {
  numeroRemito: string
  fecha: string
  proveedor: string
  items: RemitoItem[]
}

export interface RemitoScanResult {
  success: boolean
  data?: RemitoExtracted
  error?: string
}

export interface RemitoMapping {
  supplierCode: string
  productId: number
  productName: string
}

export type MatchSource = 'sku' | 'barcode' | 'mapping' | 'name' | 'manual' | null

// ── Printer Config ────────────────────────────────────────────────────────────

export type ConnectionType = 'usb' | 'tcp'

export interface PrinterConfig {
  connectionType: ConnectionType
  ip: string
  port: number
  usbPrinterName: string
  darkness: number   // 1-7
  speed: 'normal' | 'slow'
  enabled: boolean
}

export interface PrinterTestResult {
  success: boolean
  error?: string
}

// ── Pedido de Reposición ──────────────────────────────────────────────────

export interface PedidoProduct {
  id: number
  name: string
  sku: string
  supplierCode: string
  stockQuantity: number
  stockMin: number
  cost: number
  supplierName: string
  isLow: boolean
}

export interface PedidoItem {
  product: PedidoProduct
  cantidad: number
}

// ── Sync ──────────────────────────────────────────────────────────────────

export interface SyncConfig {
  enabled: boolean
  apiUrl: string
  apiKey: string
  intervalMinutes: number
}

/** Resultado de traer las órdenes de la web (igual que en electron/modules/sync/types.ts) */
export interface PullResult {
  success: boolean
  ordersProcessed: number
  errors: string[]
  timestamp: string
}

export interface SyncResult {
  success: boolean
  timestamp: string
  error?: string
}

// ── Label Config ──────────────────────────────────────────────────────────

export type LabelFontSize = 'small' | 'normal' | 'large'
export type LabelAlign = 'left' | 'center' | 'right'

export interface LabelLine {
  text: string
  fontSize: LabelFontSize
  alignment: LabelAlign
  bold: boolean
}

export interface LabelConfig {
  labelWidthMm: number
  labelHeightMm: number
  gapMm: number
  leftMarginChars: number
  lines: LabelLine[]
  defaultCopies: number
}

// ── Caja summary ──────────────────────────────────────────────────────────

export interface CierreSummary {
  session: CashSession
  aperturaAmount: number
  cashSalesTotal: number
  ingresosTotal: number
  egresosTotal: number
  /** Transferencias entre cuentas que ingresaron dinero a Caja ese día. */
  transfersInTotal: number
  /** Transferencias entre cuentas que sacaron dinero de Caja ese día. */
  transfersOutTotal: number
  expectedTotal: number
  salesByPaymentMethod: {
    contado_efectivo: number
    transferencia: number
    debito: number
    credito: number
    qr: number
    mercadopago: number
    fiserv_qr: number
    fiserv_debito: number
    fiserv_credito_1: number
    fiserv_credito_2: number
    fiserv_credito_3: number
  }
  /** Diferencias cobradas en cambios (con/sin ticket) del día, por medio de pago.
   *  Solo los medios con monto; no están incluidas en salesByPaymentMethod. Las
   *  cobradas en efectivo ya cuentan en ingresosTotal (generan un movimiento en Caja). */
  exchangeDifferencesByPaymentMethod: Record<string, number>
  movements: FinanceMovement[]
  transfers: FinanceTransfer[]
}

// ── Finanzas (ingresos/egresos multi-cuenta y patrimonio de socios) ───────

export type FinanceMovementTipo = 'ingreso' | 'egreso'
/** 'socios' = cuenta especial para operaciones de socios fuera de Pandora (siempre suma cero). */
export type FinanceAccountType = 'efectivo' | 'mercadopago' | 'banco' | 'socios'
export type FinanceCategoryAppliesTo = 'ingreso' | 'egreso' | 'ambos'

export interface FinancePartner {
  id: number
  name: string
  ownershipPct: number
  active: boolean
  createdAt: string
}

export interface FinanceAccount {
  id: number
  name: string
  type: FinanceAccountType
  active: boolean
  createdAt: string
}

export interface FinanceCategory {
  id: number
  name: string
  appliesTo: FinanceCategoryAppliesTo
  active: boolean
}

export interface FinanceMovement {
  id: number
  /** Quién lo registró (null: el sistema o anterior al login). */
  userId?: number | null
  userName?: string | null
  accountId: number
  tipo: FinanceMovementTipo
  categoriaId: number | null
  monto: number
  descripcion: string
  fecha: string
  fechaAcreditacion: string | null
  partnerId: number | null
  supplierId: number | null
  saleId: number | null
  salePaymentId: number | null
  /** Solo en devoluciones: el préstamo/aporte original que cancela (total o parcialmente). */
  relatedMovementId: number | null
  /** Solo en operaciones de socios fuera de Pandora: la otra mitad del par (se borran juntas). */
  pairMovementId: number | null
  createdAt: string
}

export interface CreateFinanceMovementInput {
  accountId: number
  tipo: FinanceMovementTipo
  categoriaId?: number | null
  monto: number
  descripcion: string
  fecha?: string
  fechaAcreditacion?: string | null
  partnerId?: number | null
  supplierId?: number | null
  saleId?: number | null
  salePaymentId?: number | null
  relatedMovementId?: number | null
}

export interface FinancePendingAccreditation {
  movementId: number
  accountId: number
  accountName: string
  monto: number
  fecha: string
  fechaAcreditacion: string
  descripcion: string
}

export interface FinanceHoliday {
  id: number
  fecha: string
  descripcion: string
}

export interface CreateHolidayInput {
  fecha: string
  descripcion?: string
}

/** Acreditación pendiente que cae en un día no hábil, con la fecha hábil a la que se corre. */
export interface FinanceAccreditationShift extends FinancePendingAccreditation {
  nuevaFechaAcreditacion: string
}

export interface FinanceTransfer {
  id: number
  fromAccountId: number
  toAccountId: number
  monto: number
  descripcion: string | null
  fecha: string
  createdAt: string
}

export interface CreateFinanceTransferInput {
  fromAccountId: number
  toAccountId: number
  monto: number
  descripcion?: string | null
  fecha?: string
}

export interface FinanceTransferFilters {
  dateFrom?: string
  dateTo?: string
  accountId?: number
}

export interface FinanceMovementFilters {
  accountId?: number
  tipo?: FinanceMovementTipo
  categoriaId?: number
  partnerId?: number
  dateFrom?: string
  dateTo?: string
}

export interface CreateFinanceCategoryInput {
  name: string
  appliesTo: FinanceCategoryAppliesTo
}

export interface FinanceAccountBalance {
  accountId: number
  accountName: string
  accountType: FinanceAccountType
  balance: number
  pendingAmount: number
  nextAccreditationDate: string | null
}

export interface FinanceCashFlowPoint {
  period: string
  ingresos: number
  egresos: number
  neto: number
}

export interface FinanceCategoryExpense {
  categoriaId: number | null
  categoriaName: string
  total: number
}

export interface FinancePartnerEquity {
  partnerId: number
  partnerName: string
  ownershipPct: number
  utilidadAcumulada: number
  retirosRealizados: number
  saldoPendiente: number
  /** Préstamos del negocio al socio todavía no devueltos. */
  prestamosPendientes: number
  aportesRealizados: number
  /** Aportes que el negocio todavía no le devolvió al socio. */
  aportesPendientes: number
}

export type FinancePartnerLoanKind = 'prestamo' | 'aporte'

/** Un préstamo a socio o aporte de socio con lo devuelto hasta ahora (saldo 0 = cancelado). */
/** Un socio paga de su bolsillo un gasto del negocio (típicamente un proveedor). */
export interface CreatePartnerDirectPaymentInput {
  partnerId: number
  categoriaId: number
  supplierId?: number | null
  monto: number
  descripcion: string
  fecha?: string
}

/** Un socio le paga a otro, por fuera de Pandora, parte de un aporte pendiente. */
export interface CreatePartnerCompensationInput {
  aporteMovementId: number
  toPartnerId: number
  monto: number
  descripcion?: string
  fecha?: string
}

export interface FinancePartnerOperationResult {
  ingreso: FinanceMovement
  egreso: FinanceMovement
}

export interface FinancePartnerLoan {
  movementId: number
  kind: FinancePartnerLoanKind
  partnerId: number | null
  partnerName: string | null
  accountId: number
  fecha: string
  descripcion: string
  monto: number
  devuelto: number
  saldo: number
}

// ── Comisiones de Mercado Pago (QR / Débito / Crédito) y conciliación ──────

export type MpFeePaymentMethod = 'qr' | 'debito' | 'credito' | 'mercadopago'

/** Medios del posnet FISERV (se acreditan en MP-Anabella al día hábil siguiente). */
export type FiservPaymentMethod =
  | 'fiserv_qr'
  | 'fiserv_debito'
  | 'fiserv_credito_1'
  | 'fiserv_credito_2'
  | 'fiserv_credito_3'

/** Todo medio de pago con comisión versionada (MP + FISERV). */
export type FeePaymentMethod = MpFeePaymentMethod | FiservPaymentMethod

export interface FinanceMpFeeRate {
  id: number
  paymentMethod: FeePaymentMethod
  pct: number
  ivaPct: number
  vigenteDesde: string
  createdAt: string
}

export interface CreateMpFeeRateInput {
  paymentMethod: FeePaymentMethod
  pct: number
  ivaPct?: number
  vigenteDesde?: string
}

export type MpReconciliationStatus = 'pending' | 'adjusted' | 'ignored'

export interface FinanceMpReconciliation {
  id: number
  saleId: number
  salePaymentId: number
  fecha: string
  paymentMethod: MpFeePaymentMethod
  brutoSistema: number
  comisionSistema: number
  brutoReal: number
  comisionReal: number
  netoReal: number
  diferencia: number
  status: MpReconciliationStatus
  ajusteMovementId: number | null
  createdAt: string
  updatedAt: string
}

export interface SaveMpReconciliationInput {
  salePaymentId: number
  brutoReal: number
  comisionReal: number
  netoReal: number
}

export interface MpReconciliationRow {
  saleId: number
  salePaymentId: number
  paymentMethod: MpFeePaymentMethod
  fecha: string
  customerName: string | null
  invoiceNumber: number | null
  total: number
  brutoSistema: number
  comisionSistema: number
  netoSistema: number
  reconciliation: FinanceMpReconciliation | null
}

// ── Conteo de stock ──────────────────────────────────────────────────────────

export type StockCountSessionStatus = 'open' | 'uploaded' | 'reconciled' | 'cancelled'

export interface StockCountSession {
  id: number
  label: string
  /** Categoría de Catálogo Web (no la de Catálogo base). null = todo el catálogo. */
  webCategoryId: number | null
  webCategoryName: string | null
  status: StockCountSessionStatus
  itemCount: number
  createdAt: string
  uploadedAt: string | null
  reconciledAt: string | null
}

export interface ReconciliationRow {
  itemId: number
  productId: number
  productName: string
  sku: string
  systemQuantity: number
  countedQuantity: number
  diff: number
  note: string
  reconciled: boolean
}

export interface ApplyReconciliationDecision {
  itemId: number
  apply: boolean
}

export interface StockCountServerStatus {
  running: boolean
  enabled: boolean
  port: number
  lanIp: string | null
  token: string
  error: string | null
}

// ── Servidor LAN del catálogo web ────────────────────────────────────────

export interface WebCatalogServerStatus {
  running: boolean
  enabled: boolean
  port: number
  lanIp: string | null
  token: string
  error: string | null
}

export interface WebCatalogPairingInfo {
  url: string | null
  qrDataUrl: string | null
}

// ── Pricing (precio ideal de venta) ─────────────────────────────────────────

export interface FixedCost {
  id: number
  nombre: string
  montoMensual: number
  activo: boolean
  notas: string
  createdAt: string
  updatedAt: string
}

export interface CreateFixedCostInput {
  nombre: string
  montoMensual: number
  activo?: boolean
  notas?: string
}

export interface UpdateFixedCostInput {
  nombre?: string
  montoMensual?: number
  activo?: boolean
  notas?: string
}

export interface PricingSettings {
  margenObjetivoA: number
  margenObjetivoB: number
  margenObjetivoC: number
  paretoCorteAPct: number
  paretoCorteBPct: number
  proveedorPropioId: number | null
  margenObjetivoPropio: number
}

export type PricingSegment = 'A' | 'B' | 'C' | 'P'

export interface ProductPricingRow {
  productId: number
  sku: string
  name: string
  cost: number
  price: number
  taxRatePct: number
  stockQuantity: number
  segmento: PricingSegment
  unidadesVentana: number
  facturadoVentana: number
  diasCobertura: number | null
  markupActualPct: number
  precioSugerido: number
  markupSugeridoPct: number
  deltaVsActualPct: number
  /** Margen objetivo individual de este producto, si tiene uno propio (solo aplica
   *  a fabricación propia). null = usa el margen objetivo del grupo. */
  margenObjetivoIndividual: number | null
}

export interface DeadStockRow {
  productId: number
  sku: string
  name: string
  stockQuantity: number
  cost: number
  valorInmovilizado: number
}

export interface PricingTotals {
  ventanaDias: number
  facturacionVentana: number
  costoFijoMensual: number
  costoFijoVentana: number
  costoFijoPct: number
  comisionFinancieraPromedioPct: number
  margenPonderadoActualPct: number
  margenPonderadoProyectadoPct: number
  gananciaNetaProyectadaVentana: number
}

export interface PricingSimulationParams {
  ventanaDias?: number
  margenObjetivoA: number
  margenObjetivoB: number
  margenObjetivoC: number
  paretoCorteAPct: number
  paretoCorteBPct: number
  proveedorPropioId?: number | null
  margenObjetivoPropio?: number
  segmentOverrides?: Record<number, PricingSegment>
  excludedMovementIds?: number[]
}

export interface OverheadMovementRow {
  movementId: number
  fecha: string
  categoriaId: number | null
  categoriaName: string
  descripcion: string
  monto: number
  included: boolean
}

export interface PricingSimulationResult {
  totals: PricingTotals
  rows: ProductPricingRow[]
  deadStock: DeadStockRow[]
  overheadMovements: OverheadMovementRow[]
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
