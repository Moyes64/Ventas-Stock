import type { Database } from 'better-sqlite3'
import { localToday, nextBusinessDay, sameOrNextBusinessDay } from '../../lib/date'
import { FinanceRepository } from './repository'
import type {
  FinancePartner,
  FinanceAccount,
  FinanceCategory,
  FinanceMovement,
  CreateMovementInput,
  CreateCategoryInput,
  MovementFilters,
  FinanceCategoryAppliesTo,
  AccountBalance,
  CashFlowPoint,
  CategoryExpense,
  PartnerEquity,
  PendingAccreditation,
  FinanceHoliday,
  CreateHolidayInput,
  AccreditationShift,
  FinanceTransfer,
  CreateTransferInput,
  TransferFilters,
  MpFeePaymentMethod,
  FiservPaymentMethod,
  FeePaymentMethod,
  FinanceMpFeeRate,
  CreateMpFeeRateInput,
  FinanceMpReconciliation,
  SaveMpReconciliationInput,
  MpReconciliationRow,
  PartnerLoan,
  PartnerLoanKind,
  CreatePartnerDirectPaymentInput,
  CreatePartnerCompensationInput,
  PartnerOperationResult,
} from './types'

const RETIRO_SOCIO_CATEGORIA = 'Retiro de Socio'
const PRESTAMO_SOCIO_CATEGORIA = 'Préstamo a Socio'
const DEVOLUCION_PRESTAMO_CATEGORIA = 'Devolución de Préstamo'
const APORTE_SOCIO_CATEGORIA = 'Aporte de Socio'
const DEVOLUCION_APORTE_CATEGORIA = 'Devolución de Aporte'
/** Categoría de devolución → categoría del movimiento original que cancela. */
const DEVOLUCION_ORIGEN: Record<string, { origen: string; kind: PartnerLoanKind }> = {
  [DEVOLUCION_PRESTAMO_CATEGORIA]: { origen: PRESTAMO_SOCIO_CATEGORIA, kind: 'prestamo' },
  [DEVOLUCION_APORTE_CATEGORIA]: { origen: APORTE_SOCIO_CATEGORIA, kind: 'aporte' },
}
/**
 * Plata que va y viene entre los socios y el negocio: exige indicar el socio y
 * no es resultado del negocio (no suma ni resta a la utilidad del patrimonio).
 */
const SOCIO_CATEGORIAS = [
  RETIRO_SOCIO_CATEGORIA,
  PRESTAMO_SOCIO_CATEGORIA,
  DEVOLUCION_PRESTAMO_CATEGORIA,
  APORTE_SOCIO_CATEGORIA,
  DEVOLUCION_APORTE_CATEGORIA,
]
const VENTA_CATEGORIA = 'Venta'
const COMISION_MP_CATEGORIA = 'Comisión Mercado Pago'
const COMISION_FISERV_CATEGORIA = 'Comisión FISERV'
const AJUSTE_CONCILIACION_CATEGORIA = 'Ajuste Conciliación MP'
const MP_ANABELLA_ACCOUNT_NAME = 'Mercado Pago - Anabella'
const MP_ARIEL_ACCOUNT_NAME = 'Mercado Pago - Ariel'
/** Ventas por Mercado Libre (cajas de escape propias), cobradas en la cuenta MP de
 *  Ariel. Se registran por el neto que liquida MP (sin egreso de comisión) y el
 *  ingreso queda pendiente hasta la fecha de acreditación que indica MP. */
const MP_ARIEL_PAYMENT_METHOD = 'mp_ariel'
/** Medios de pago a los que Mercado Pago les cobra comisión: posnet físico (QR/tarjeta) + tienda web. */
const MP_FEE_METHODS: MpFeePaymentMethod[] = ['qr', 'debito', 'credito', 'mercadopago']
/** Medios del posnet FISERV: el cobro queda en FISERV y se transfiere a mano a
 *  MP-Anabella pasado 1 día hábil -- se registra en MP-Anabella como pendiente
 *  de acreditación hasta ese día. */
const FISERV_METHODS: FiservPaymentMethod[] = [
  'fiserv_qr', 'fiserv_debito', 'fiserv_credito_1', 'fiserv_credito_2', 'fiserv_credito_3',
]
const FISERV_PAYMENT_METHODS = new Set<string>(FISERV_METHODS)
/** Todo medio con comisión versionada (MP + FISERV). */
const FEE_METHODS: FeePaymentMethod[] = [...MP_FEE_METHODS, ...FISERV_METHODS]
const FEE_PAYMENT_METHODS = new Set<string>(FEE_METHODS)
/** Medios de pago cuyo dinero se acredita en la cuenta MP-Anabella (posnet MP y FISERV, transferencias, web). */
const MP_ANABELLA_PAYMENT_METHODS = new Set(['transferencia', ...MP_FEE_METHODS, ...FISERV_METHODS])

const FISERV_LABELS: Record<FiservPaymentMethod, string> = {
  fiserv_qr: 'QR',
  fiserv_debito: 'Débito',
  fiserv_credito_1: 'Crédito 1 pago',
  fiserv_credito_2: 'Crédito 2 cuotas',
  fiserv_credito_3: 'Crédito 3 cuotas',
}

/** Categoría y prefijo de descripción del egreso de comisión según el procesador. */
function feeLabels(paymentMethod: FeePaymentMethod): { categoria: string; prefijo: string } {
  if (FISERV_PAYMENT_METHODS.has(paymentMethod)) {
    return {
      categoria: COMISION_FISERV_CATEGORIA,
      prefijo: `Comisión FISERV (${FISERV_LABELS[paymentMethod as FiservPaymentMethod]})`,
    }
  }
  return { categoria: COMISION_MP_CATEGORIA, prefijo: `Comisión MP (${paymentMethod.toUpperCase()})` }
}

/**
 * FISERV acredita (vía transferencia manual) al día hábil siguiente al lote; el resto, en
 * el momento. Un lote cerrado en sábado, domingo o feriado FISERV lo toma como del primer
 * día hábil y lo paga un día hábil después (ej. sábado → martes; verificado con las
 * acreditaciones reales de las ventas #318 y #336, noviembre 2026).
 */
function accreditationDate(paymentMethod: string, fecha: string, holidays: ReadonlySet<string>): string | null {
  if (!FISERV_PAYMENT_METHODS.has(paymentMethod)) return null
  return nextBusinessDay(sameOrNextBusinessDay(fecha, holidays), holidays)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export class FinanceService {
  private readonly repo: FinanceRepository

  constructor(db: Database) {
    this.repo = new FinanceRepository(db)
  }

  // ── Catálogos ─────────────────────────────────────────────────────────────

  listPartners(): FinancePartner[] {
    return this.repo.listPartners()
  }

  listAccounts(): FinanceAccount[] {
    return this.repo.listAccounts()
  }

  /** La cuenta de tipo "efectivo" (Caja física del local). */
  getCashAccount(): FinanceAccount | undefined {
    return this.repo.findCashAccount()
  }

  /** Fecha a partir de la cual arranca la contabilidad societaria. */
  getFoundingDate(): string {
    return this.repo.getFoundingDate()
  }

  /** Nunca deja que una fecha "desde" quede antes de la fecha fundacional. */
  private clampDateFrom(dateFrom?: string): string {
    const foundingDate = this.repo.getFoundingDate()
    return dateFrom && dateFrom > foundingDate ? dateFrom : foundingDate
  }

  listCategories(appliesTo?: FinanceCategoryAppliesTo): FinanceCategory[] {
    return this.repo.listCategories(appliesTo)
  }

  createCategory(input: CreateCategoryInput): FinanceCategory {
    if (!input.name?.trim()) throw new Error('El nombre de la categoría es obligatorio')
    if (!['ingreso', 'egreso', 'ambos'].includes(input.appliesTo)) {
      throw new Error('El tipo de categoría debe ser "ingreso", "egreso" o "ambos"')
    }
    const id = this.repo.createCategory(input)
    const created = this.repo.findCategoryById(id)
    if (!created) throw new Error('Error al recuperar la categoría creada')
    return created
  }

  // ── Movimientos ───────────────────────────────────────────────────────────

  listMovements(filters?: MovementFilters): FinanceMovement[] {
    return this.repo.listMovements({
      ...filters,
      dateFrom: this.clampDateFrom(filters?.dateFrom),
    })
  }

  /**
   * allowSociosAccount: solo para las operaciones de socios fuera de Pandora
   * (createPartnerDirectPayment / createPartnerCompensation) — esa cuenta tiene que
   * quedar siempre en cero, así que no admite movimientos sueltos.
   */
  createMovement(input: CreateMovementInput, options: { allowSociosAccount?: boolean } = {}): FinanceMovement {
    if (typeof input.monto !== 'number' || input.monto <= 0) {
      throw new Error('El monto debe ser un número mayor a cero')
    }
    if (!input.descripcion?.trim()) throw new Error('La descripción es obligatoria')
    if (input.tipo !== 'ingreso' && input.tipo !== 'egreso') {
      throw new Error('El tipo debe ser "ingreso" o "egreso"')
    }

    const foundingDate = this.repo.getFoundingDate()
    const fecha = input.fecha ?? localToday()
    if (fecha < foundingDate) {
      throw new Error(
        `No se pueden cargar movimientos anteriores al ${foundingDate} — la contabilidad de Finanzas arranca esa fecha.`
      )
    }
    if (input.fechaAcreditacion && input.fechaAcreditacion < fecha) {
      throw new Error('La fecha de acreditación no puede ser anterior a la fecha del movimiento')
    }
    if (input.fechaAcreditacion && input.tipo !== 'ingreso') {
      throw new Error('La fecha de acreditación solo aplica a movimientos de ingreso')
    }

    const account = this.repo.findAccountById(input.accountId)
    if (!account) throw new Error(`La cuenta ${input.accountId} no existe`)
    if (account.type === 'socios' && !options.allowSociosAccount) {
      throw new Error(
        `"${account.name}" no admite movimientos sueltos: usá "Pago directo de un socio" o "Compensación entre socios".`
      )
    }

    let categoria = null as ReturnType<FinanceRepository['findCategoryById']>
    if (input.categoriaId !== undefined && input.categoriaId !== null) {
      categoria = this.repo.findCategoryById(input.categoriaId)
      if (!categoria) throw new Error(`La categoría ${input.categoriaId} no existe`)
      if (categoria.appliesTo !== 'ambos' && categoria.appliesTo !== input.tipo) {
        throw new Error(`La categoría "${categoria.name}" no aplica a movimientos de tipo "${input.tipo}"`)
      }
    }

    let partnerId = input.partnerId ?? null
    const devolucion = categoria ? DEVOLUCION_ORIGEN[categoria.name] : undefined
    if (devolucion) {
      if (!input.relatedMovementId) {
        throw new Error(
          devolucion.kind === 'prestamo'
            ? 'Indicá qué préstamo se está devolviendo'
            : 'Indicá qué aporte se está devolviendo'
        )
      }
      const original = this.repo.findMovementById(input.relatedMovementId)
      const origenCategoria = original?.categoriaId ? this.repo.findCategoryById(original.categoriaId) : undefined
      if (!original || origenCategoria?.name !== devolucion.origen) {
        throw new Error(`El movimiento #${input.relatedMovementId} no es un "${devolucion.origen}"`)
      }
      if (original.partnerId !== null && partnerId !== null && partnerId !== original.partnerId) {
        throw new Error('El socio de la devolución tiene que ser el mismo del movimiento original')
      }
      partnerId = partnerId ?? original.partnerId
      if (fecha < original.fecha) {
        throw new Error('La devolución no puede tener fecha anterior al movimiento original')
      }
      const saldo = round2(original.monto - this.repo.sumRelatedMovements(original.id))
      if (saldo <= 0) {
        throw new Error(`El movimiento #${original.id} ya está totalmente devuelto`)
      }
      if (round2(input.monto) > saldo) {
        throw new Error(`El monto supera el saldo pendiente de devolución ($${saldo.toFixed(2)})`)
      }
    } else if (input.relatedMovementId) {
      throw new Error('Solo las devoluciones de préstamo o de aporte se vinculan a otro movimiento')
    }

    if (categoria && SOCIO_CATEGORIAS.includes(categoria.name) && !partnerId) {
      throw new Error(`Debés indicar el socio para "${categoria.name}"`)
    }
    if (partnerId) {
      const partner = this.repo.findPartnerById(partnerId)
      if (!partner) throw new Error(`El socio ${partnerId} no existe`)
    }

    const id = this.repo.createMovement({
      ...input,
      partnerId,
      relatedMovementId: devolucion ? input.relatedMovementId : null,
    })
    const created = this.repo.findMovementById(id)
    if (!created) throw new Error('Error al recuperar el movimiento creado')
    return created
  }

  deleteMovement(id: number): void {
    const existing = this.repo.findMovementById(id)
    if (!existing) throw new Error(`Movimiento no encontrado: ${id}`)
    if (existing.saleId !== null) {
      throw new Error(
        'Este movimiento se generó automáticamente desde una venta. Para revertirlo, cancelá la venta en el módulo de Ventas.'
      )
    }
    // Las operaciones de socios fuera de Pandora son un par ingreso + egreso: se borran juntas.
    const ids = existing.pairMovementId !== null ? [id, existing.pairMovementId] : [id]
    for (const movementId of ids) {
      if (this.repo.countRelatedMovements(movementId) > 0) {
        throw new Error(
          movementId === id
            ? 'Este movimiento tiene devoluciones registradas. Eliminá primero las devoluciones.'
            : `El movimiento vinculado #${movementId} tiene devoluciones registradas. Eliminá primero las devoluciones.`
        )
      }
    }
    this.repo.transaction(() => ids.forEach(movementId => this.repo.deleteMovement(movementId)))
  }

  // ── Operaciones de socios fuera de las cuentas de Pandora ─────────────────

  private requireSociosAccount(): FinanceAccount {
    const account = this.repo.findSociosAccount()
    if (!account) throw new Error('Falta la cuenta "Socios (fuera de Pandora)" (migración 039)')
    return account
  }

  /**
   * Un socio paga de su bolsillo un gasto del negocio (ej. un proveedor). Queda
   * registrado como un "Aporte de Socio" (que Pandora le puede devolver después)
   * más el egreso del gasto, ambos en la cuenta "Socios (fuera de Pandora)": no
   * mueve el saldo de ninguna cuenta real, pero el gasto sí cuenta para la utilidad.
   */
  createPartnerDirectPayment(input: CreatePartnerDirectPaymentInput): PartnerOperationResult {
    const account = this.requireSociosAccount()
    const partner = this.repo.findPartnerById(input.partnerId)
    if (!partner) throw new Error('Seleccioná el socio que pagó')
    const categoria = this.repo.findCategoryById(input.categoriaId)
    if (!categoria) throw new Error('Seleccioná la categoría del gasto')
    if (SOCIO_CATEGORIAS.includes(categoria.name)) {
      throw new Error(`"${categoria.name}" no es un gasto del negocio`)
    }
    const aporteCategoria = this.repo.findCategoryByName(APORTE_SOCIO_CATEGORIA)
    if (!aporteCategoria) throw new Error(`Falta la categoría "${APORTE_SOCIO_CATEGORIA}"`)
    const descripcion = input.descripcion?.trim()
    if (!descripcion) throw new Error('La descripción es obligatoria')

    return this.repo.transaction(() => {
      const ingreso = this.createMovement(
        {
          accountId: account.id,
          tipo: 'ingreso',
          categoriaId: aporteCategoria.id,
          monto: input.monto,
          descripcion: `Pago directo de ${partner.name}: ${descripcion}`,
          fecha: input.fecha,
          partnerId: partner.id,
          supplierId: input.supplierId ?? null,
        },
        { allowSociosAccount: true }
      )
      const egreso = this.createMovement(
        {
          accountId: account.id,
          tipo: 'egreso',
          categoriaId: categoria.id,
          monto: input.monto,
          descripcion: `${descripcion} (pagado por ${partner.name})`,
          fecha: input.fecha,
          supplierId: input.supplierId ?? null,
        },
        { allowSociosAccount: true }
      )
      return this.finishPair(ingreso, egreso)
    })
  }

  /**
   * Un socio le paga a otro, por fuera de Pandora, parte (o todo) de un aporte
   * pendiente: el aporte original se da por devuelto en ese monto y Pandora le pasa
   * a deber lo mismo al socio que pagó (nuevo "Aporte de Socio" a su nombre). Ambas
   * mitades van a la cuenta "Socios (fuera de Pandora)", así que no mueven saldos.
   */
  createPartnerCompensation(input: CreatePartnerCompensationInput): PartnerOperationResult {
    const account = this.requireSociosAccount()
    const aporte = this.repo.findMovementById(input.aporteMovementId)
    const aporteCategoria = this.repo.findCategoryByName(APORTE_SOCIO_CATEGORIA)
    const devolucionCategoria = this.repo.findCategoryByName(DEVOLUCION_APORTE_CATEGORIA)
    if (!aporteCategoria || !devolucionCategoria) {
      throw new Error(`Faltan las categorías "${APORTE_SOCIO_CATEGORIA}" / "${DEVOLUCION_APORTE_CATEGORIA}"`)
    }
    if (!aporte || aporte.categoriaId !== aporteCategoria.id) {
      throw new Error('Seleccioná el aporte que se compensa')
    }
    if (aporte.partnerId === null) throw new Error(`El aporte #${aporte.id} no tiene socio asignado`)
    const fromPartner = this.repo.findPartnerById(aporte.partnerId)
    const toPartner = this.repo.findPartnerById(input.toPartnerId)
    if (!fromPartner) throw new Error(`El socio ${aporte.partnerId} no existe`)
    if (!toPartner) throw new Error('Seleccioná el socio que paga la compensación')
    if (toPartner.id === fromPartner.id) {
      throw new Error('El socio que paga tiene que ser distinto del que hizo el aporte')
    }
    const extra = input.descripcion?.trim()
    const detalle = `aporte #${aporte.id}${extra ? ` — ${extra}` : ''}`

    return this.repo.transaction(() => {
      // La devolución valida fecha y saldo pendiente del aporte original.
      const egreso = this.createMovement(
        {
          accountId: account.id,
          tipo: 'egreso',
          categoriaId: devolucionCategoria.id,
          monto: input.monto,
          descripcion: `Compensación: ${toPartner.name} le paga a ${fromPartner.name} (${detalle})`,
          fecha: input.fecha,
          partnerId: fromPartner.id,
          relatedMovementId: aporte.id,
        },
        { allowSociosAccount: true }
      )
      const ingreso = this.createMovement(
        {
          accountId: account.id,
          tipo: 'ingreso',
          categoriaId: aporteCategoria.id,
          monto: input.monto,
          descripcion: `Compensación: ${toPartner.name} asume parte del ${detalle} de ${fromPartner.name}`,
          fecha: input.fecha,
          partnerId: toPartner.id,
          supplierId: aporte.supplierId,
        },
        { allowSociosAccount: true }
      )
      return this.finishPair(ingreso, egreso)
    })
  }

  private finishPair(ingreso: FinanceMovement, egreso: FinanceMovement): PartnerOperationResult {
    this.repo.linkMovementPair(ingreso.id, egreso.id)
    const linkedIngreso = this.repo.findMovementById(ingreso.id)
    const linkedEgreso = this.repo.findMovementById(egreso.id)
    if (!linkedIngreso || !linkedEgreso) throw new Error('Error al recuperar los movimientos creados')
    return { ingreso: linkedIngreso, egreso: linkedEgreso }
  }

  /**
   * Préstamos a socios y aportes de socios con lo devuelto hasta ahora.
   * onlyPending = true deja solo los que todavía tienen saldo por devolver.
   */
  listPartnerLoans(onlyPending = false): PartnerLoan[] {
    const origins: Array<{ kind: PartnerLoanKind; categoriaId: number }> = []
    const prestamo = this.repo.findCategoryByName(PRESTAMO_SOCIO_CATEGORIA)
    const aporte = this.repo.findCategoryByName(APORTE_SOCIO_CATEGORIA)
    if (prestamo) origins.push({ kind: 'prestamo', categoriaId: prestamo.id })
    if (aporte) origins.push({ kind: 'aporte', categoriaId: aporte.id })
    const loans = this.repo.listPartnerLoans(origins, this.repo.getFoundingDate())
    return onlyPending ? loans.filter(l => l.saldo > 0) : loans
  }

  /** Ingresos registrados cuya fecha de acreditación todavía no llegó (hoy como referencia). */
  getPendingAccreditations(accountId?: number): PendingAccreditation[] {
    return this.repo.listPendingAccreditations(localToday(), accountId)
  }

  /**
   * Marca manualmente un ingreso pendiente como acreditado en una fecha puntual
   * (por defecto hoy) — útil cuando la plata llega antes de la fecha estimada al
   * cargar el movimiento (ej: Mercado Pago acredita un par de días antes). Solo
   * permite adelantar la fecha, nunca postergarla más allá de lo ya indicado.
   */
  accreditMovement(movementId: number, fecha?: string): FinanceMovement {
    const movement = this.repo.findMovementById(movementId)
    if (!movement) throw new Error(`Movimiento no encontrado: ${movementId}`)
    if (movement.tipo !== 'ingreso') {
      throw new Error('Solo los ingresos pueden tener fecha de acreditación')
    }
    if (!movement.fechaAcreditacion) {
      throw new Error('Este movimiento no tiene una acreditación pendiente')
    }

    const nuevaFecha = fecha ?? localToday()
    if (nuevaFecha < movement.fecha) {
      throw new Error('La fecha de acreditación no puede ser anterior a la fecha del movimiento')
    }
    if (nuevaFecha > movement.fechaAcreditacion) {
      throw new Error('La acreditación manual solo permite adelantar la fecha, no postergarla')
    }

    this.repo.accreditMovement(movementId, nuevaFecha)
    const updated = this.repo.findMovementById(movementId)
    if (!updated) throw new Error('Error al recuperar el movimiento actualizado')
    return updated
  }

  // ── Feriados ──────────────────────────────────────────────────────────────

  listHolidays(): FinanceHoliday[] {
    return this.repo.listHolidays()
  }

  createHoliday(input: CreateHolidayInput): FinanceHoliday {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fecha ?? '')) throw new Error('Fecha inválida')
    if (this.repo.listHolidayDates().has(input.fecha)) throw new Error('Esa fecha ya está cargada como feriado')
    const id = this.repo.createHoliday(input.fecha, (input.descripcion ?? '').trim())
    const created = this.repo.findHolidayById(id)
    if (!created) throw new Error('Error al recuperar el feriado guardado')
    return created
  }

  deleteHoliday(id: number): void {
    this.repo.deleteHoliday(id)
  }

  /** Acreditaciones pendientes que hoy caen en un día no hábil (feriado o fin de
   *  semana), con la fecha hábil a la que corresponde correrlas. */
  getAccreditationsOnNonBusinessDays(): AccreditationShift[] {
    const holidays = this.repo.listHolidayDates()
    return this.repo
      .listPendingAccreditations(localToday())
      .map(p => ({ ...p, nuevaFechaAcreditacion: sameOrNextBusinessDay(p.fechaAcreditacion, holidays) }))
      .filter(p => p.nuevaFechaAcreditacion !== p.fechaAcreditacion)
  }

  /** Corre al día hábil siguiente las acreditaciones pendientes que caen en un día no hábil. */
  shiftAccreditationsToBusinessDays(): AccreditationShift[] {
    const shifts = this.getAccreditationsOnNonBusinessDays()
    for (const s of shifts) this.repo.accreditMovement(s.movementId, s.nuevaFechaAcreditacion)
    return shifts
  }

  // ── Transferencias entre cuentas ─────────────────────────────────────────

  listTransfers(filters?: TransferFilters): FinanceTransfer[] {
    return this.repo.listTransfers({
      ...filters,
      dateFrom: filters?.dateFrom !== undefined ? this.clampDateFrom(filters.dateFrom) : undefined,
    })
  }

  createTransfer(input: CreateTransferInput): FinanceTransfer {
    if (typeof input.monto !== 'number' || input.monto <= 0) {
      throw new Error('El monto debe ser un número mayor a cero')
    }
    if (input.fromAccountId === input.toAccountId) {
      throw new Error('La cuenta de origen y destino no pueden ser la misma')
    }
    const fromAccount = this.repo.findAccountById(input.fromAccountId)
    if (!fromAccount) throw new Error(`La cuenta de origen ${input.fromAccountId} no existe`)
    const toAccount = this.repo.findAccountById(input.toAccountId)
    if (!toAccount) throw new Error(`La cuenta de destino ${input.toAccountId} no existe`)
    if (fromAccount.type === 'socios' || toAccount.type === 'socios') {
      throw new Error('No se puede transferir desde/hacia la cuenta de socios fuera de Pandora')
    }

    const foundingDate = this.repo.getFoundingDate()
    const fecha = input.fecha ?? localToday()
    if (fecha < foundingDate) {
      throw new Error(
        `No se pueden cargar transferencias anteriores al ${foundingDate} — la contabilidad de Finanzas arranca esa fecha.`
      )
    }

    const id = this.repo.createTransfer(input)
    const created = this.repo.findTransferById(id)
    if (!created) throw new Error('Error al recuperar la transferencia creada')
    return created
  }

  deleteTransfer(id: number): void {
    const existing = this.repo.findTransferById(id)
    if (!existing) throw new Error(`Transferencia no encontrada: ${id}`)
    this.repo.deleteTransfer(id)
  }

  // ── Ventas (auto-generación de ingresos) ───────────────────────────────────

  /**
   * Registra automáticamente el ingreso en la cuenta correspondiente cuando se
   * cobra una venta: Caja para efectivo, MP-Anabella para posnet/transferencia/web.
   * No-op para crédito de cliente (consumo de un crédito ya existente, no dinero nuevo)
   * o cualquier otro medio no mapeado.
   *
   * Para QR/Débito/Crédito, además del ingreso bruto por la venta, registra un
   * segundo movimiento (egreso) por la comisión que cobra Mercado Pago, según la
   * tasa vigente a la fecha de la venta — ver `registerMpFeeForSale`.
   */
  /** Resuelve la cuenta destino del ingreso según el medio de pago: Caja para efectivo,
   *  MP-Ariel para Mercado Libre, MP-Anabella para posnet/transferencia/web.
   *  `undefined` para cualquier otro medio no mapeado (ej: crédito de cliente, que
   *  no es dinero nuevo). */
  private resolveIncomeAccount(paymentMethod: string): FinanceAccount | undefined {
    if (paymentMethod === 'contado_efectivo') {
      return this.repo.findCashAccount()
    }
    if (paymentMethod === MP_ARIEL_PAYMENT_METHOD) {
      return this.repo.findAccountByName(MP_ARIEL_ACCOUNT_NAME)
    }
    if (MP_ANABELLA_PAYMENT_METHODS.has(paymentMethod)) {
      return this.repo.findAccountByName(MP_ANABELLA_ACCOUNT_NAME)
    }
    return undefined
  }

  registerSaleIncome(input: {
    saleId: number
    /** Pierna de pago (sale_payments.id) que origina este ingreso -- permite
     *  reconciliar/atribuir por separado cada medio de una venta combinada. */
    salePaymentId?: number
    paymentMethod: string
    monto: number
    fecha: string
    /** Fecha de acreditación indicada a mano (MP Ariel: la que informa MP). Para
     *  el resto de los medios se calcula sola y esto se ignora. */
    fechaAcreditacion?: string | null
  }): FinanceMovement | null {
    const account = this.resolveIncomeAccount(input.paymentMethod)
    if (!account) return null
    const categoria = this.repo.findCategoryByName(VENTA_CATEGORIA)

    const fechaAcreditacion = input.paymentMethod === MP_ARIEL_PAYMENT_METHOD
      ? (input.fechaAcreditacion && input.fechaAcreditacion > input.fecha ? input.fechaAcreditacion : null)
      : accreditationDate(input.paymentMethod, input.fecha, this.repo.listHolidayDates())
    const id = this.repo.createMovement({
      accountId: account.id,
      tipo: 'ingreso',
      categoriaId: categoria?.id ?? null,
      monto: input.monto,
      descripcion: `Venta #${input.saleId}`,
      fecha: input.fecha,
      fechaAcreditacion,
      saleId: input.saleId,
      salePaymentId: input.salePaymentId ?? null,
    })

    if (FEE_PAYMENT_METHODS.has(input.paymentMethod)) {
      this.registerMpFeeForSale(
        input.saleId,
        input.salePaymentId ?? null,
        input.paymentMethod as FeePaymentMethod,
        input.monto,
        input.fecha,
        fechaAcreditacion,
        account.id
      )
    }

    return this.repo.findMovementById(id) ?? null
  }

  /**
   * Igual que `registerSaleIncome` pero para operaciones que no son una Sale — la
   * diferencia a favor del comercio en un cambio/devolución con producto de
   * reemplazo, sea "con ticket" o "sin ticket" (el cliente entrega un producto más
   * caro que el que devuelve). No queda ligado a ninguna venta (`saleId` null en el
   * movimiento); la descripción identifica el origen. Igual que en una venta, si el
   * medio de pago es posnet/web, descuenta además la comisión de Mercado Pago vigente.
   */
  registerExchangeDifferenceIncome(input: {
    exchangeId: number
    sourceLabel: string
    paymentMethod: string
    monto: number
    fecha: string
  }): FinanceMovement | null {
    const account = this.resolveIncomeAccount(input.paymentMethod)
    if (!account) return null
    const categoria = this.repo.findCategoryByName(VENTA_CATEGORIA)
    const descripcion = `Diferencia cambio ${input.sourceLabel} #${input.exchangeId}`
    const fechaAcreditacion = accreditationDate(input.paymentMethod, input.fecha, this.repo.listHolidayDates())

    const id = this.repo.createMovement({
      accountId: account.id,
      tipo: 'ingreso',
      categoriaId: categoria?.id ?? null,
      monto: input.monto,
      descripcion,
      fecha: input.fecha,
      fechaAcreditacion,
    })

    if (FEE_PAYMENT_METHODS.has(input.paymentMethod)) {
      const paymentMethod = input.paymentMethod as FeePaymentMethod
      const comision = this.calcMpFee(paymentMethod, input.monto, input.fecha)
      if (comision !== null) {
        const { categoria, prefijo } = feeLabels(paymentMethod)
        const feeCategoria = this.repo.findCategoryByName(categoria)
        this.repo.createMovement({
          accountId: account.id,
          tipo: 'egreso',
          categoriaId: feeCategoria?.id ?? null,
          monto: comision,
          descripcion: `${prefijo} - ${descripcion}`,
          fecha: input.fecha,
          fechaAcreditacion,
        })
      }
    }

    return this.repo.findMovementById(id) ?? null
  }

  /** Calcula la comisión de MP (% + IVA, según la tasa vigente a la fecha) para un
   *  monto y medio de pago dados. `null` si todavía no hay una tasa configurada, o
   *  si la comisión calculada es cero (mejor no descontar nada que asumir mal). */
  private calcMpFee(paymentMethod: FeePaymentMethod, monto: number, fecha: string): number | null {
    const rate = this.repo.findEffectiveMpFeeRate(paymentMethod, fecha)
    if (!rate) return null
    const comision = round2(monto * (rate.pct / 100) * (1 + rate.ivaPct / 100))
    return comision > 0 ? comision : null
  }

  private registerMpFeeForSale(
    saleId: number,
    salePaymentId: number | null,
    paymentMethod: FeePaymentMethod,
    monto: number,
    fecha: string,
    /** La comisión impacta el mismo día que se acredita su cobro (FISERV: día hábil siguiente). */
    fechaAcreditacion: string | null,
    accountId: number
  ): void {
    const comision = this.calcMpFee(paymentMethod, monto, fecha)
    if (comision === null) return

    const labels = feeLabels(paymentMethod)
    const categoria = this.repo.findCategoryByName(labels.categoria)
    this.repo.createMovement({
      accountId,
      tipo: 'egreso',
      categoriaId: categoria?.id ?? null,
      monto: comision,
      descripcion: `${labels.prefijo} - Venta #${saleId}`,
      fecha,
      fechaAcreditacion,
      saleId,
      salePaymentId,
    })
  }

  /** Fecha de acreditación pendiente del ingreso de una venta (null si ya está acreditado o no hay ingreso). */
  findSaleIncomeAccreditationDate(saleId: number): string | null {
    const ingreso = this.repo.listMovementsBySaleId(saleId).find(m => m.tipo === 'ingreso')
    return ingreso?.fechaAcreditacion ?? null
  }

  /** Revierte (elimina) el ingreso y la comisión MP auto-generados por una venta, si existen. */
  reverseSaleIncome(saleId: number): void {
    for (const movement of this.repo.listMovementsBySaleId(saleId)) {
      this.repo.deleteMovement(movement.id)
    }
  }

  // ── Reportes ──────────────────────────────────────────────────────────────

  getAccountBalances(): AccountBalance[] {
    const accounts = this.repo.listAccounts()
    const cashAccount = this.repo.findCashAccount()
    const foundingDate = this.repo.getFoundingDate()
    const today = localToday()

    // La cuenta de socios fuera de Pandora siempre suma cero: no es plata disponible.
    return accounts.filter(account => account.type !== 'socios').map(account => {
      let balance: number
      // Para Caja, las transferencias deben sumarse desde la misma fecha que el
      // anchor (no desde foundingDate): el anchor (apertura/cierre físico) ya
      // refleja el efecto de cualquier transferencia anterior a esa fecha —
      // sumarlas de nuevo desde foundingDate las contaba dos veces.
      let transfersFrom = foundingDate
      if (cashAccount && account.id === cashAccount.id) {
        const anchor = this.repo.getLatestCajaAnchor()
        if (anchor && anchor.date >= foundingDate) {
          balance = anchor.amount + this.repo.sumFinanceMovementsNet(account.id, anchor.date, undefined, today)
          transfersFrom = anchor.date
        } else {
          balance = this.repo.sumFinanceMovementsNet(account.id, foundingDate, undefined, today)
        }
      } else {
        balance = this.repo.sumFinanceMovementsNet(account.id, foundingDate, undefined, today)
      }
      balance += this.repo.sumTransfersNet(account.id, transfersFrom)

      const { pendingAmount, nextAccreditationDate } = this.repo.pendingAccreditationSummary(account.id, today)
      return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        balance,
        pendingAmount,
        nextAccreditationDate,
      }
    })
  }

  getCashFlowSummary(dateFrom: string, dateTo: string, groupBy: 'day' | 'month' = 'month', accountId?: number): CashFlowPoint[] {
    return this.repo
      .cashFlowByFinanceMovements(this.clampDateFrom(dateFrom), dateTo, groupBy, accountId)
      .sort((a, b) => a.period.localeCompare(b.period))
  }

  getExpensesByCategory(dateFrom: string, dateTo: string, accountId?: number): CategoryExpense[] {
    return this.repo.expensesByCategory(this.clampDateFrom(dateFrom), dateTo, accountId)
  }

  getIncomesByCategory(dateFrom: string, dateTo: string, accountId?: number): CategoryExpense[] {
    return this.repo.incomesByCategory(this.clampDateFrom(dateFrom), dateTo, accountId)
  }

  /** Ingresos/egresos del período en la cuenta "Socios (fuera de Pandora)": no movieron plata de Pandora. */
  getOffBooksCashFlow(dateFrom: string, dateTo: string): { ingresos: number; egresos: number } {
    const account = this.repo.findSociosAccount()
    if (!account) return { ingresos: 0, egresos: 0 }
    const points = this.repo.cashFlowByFinanceMovements(this.clampDateFrom(dateFrom), dateTo, 'month', account.id)
    return points.reduce(
      (acc, p) => ({ ingresos: acc.ingresos + p.ingresos, egresos: acc.egresos + p.egresos }),
      { ingresos: 0, egresos: 0 }
    )
  }

  getPartnersEquity(): PartnerEquity[] {
    const partners = this.repo.listPartners()
    const retiroCategoria = this.repo.findCategoryByName(RETIRO_SOCIO_CATEGORIA)
    const foundingDate = this.repo.getFoundingDate()

    // Nota: el monto de apertura inicial de Caja no entra acá — es plata que ya
    // existía, no utilidad generada por el negocio.
    // Los ingresos todavía pendientes de acreditación (ej. Mercado Pago) se excluyen:
    // no son plata disponible para retirar hasta que efectivamente se acrediten.
    // Retiros, préstamos, aportes y sus devoluciones son plata que va y viene entre
    // los socios y el negocio, no resultado del negocio: se excluyen de ambos lados.
    const asOfDate = localToday()
    const socioCategoriaIds = SOCIO_CATEGORIAS
      .map(name => this.repo.findCategoryByName(name)?.id)
      .filter((id): id is number => id !== undefined)
    const totalIngresos = this.repo.sumFinanceMovementsByTipo('ingreso', undefined, foundingDate, undefined, socioCategoriaIds, asOfDate)
    const totalEgresos = this.repo.sumFinanceMovementsByTipo('egreso', undefined, foundingDate, undefined, socioCategoriaIds, asOfDate)

    const utilidadNetaTotal = totalIngresos - totalEgresos
    const loans = this.listPartnerLoans()

    return partners.map(partner => {
      const utilidadAcumulada = (partner.ownershipPct / 100) * utilidadNetaTotal
      const retirosRealizados = retiroCategoria
        ? this.repo.sumFinanceMovementsByPartner(retiroCategoria.id, partner.id, foundingDate)
        : 0
      const propios = loans.filter(l => l.partnerId === partner.id)
      const sum = (kind: PartnerLoanKind, field: 'monto' | 'saldo') =>
        round2(propios.filter(l => l.kind === kind).reduce((s, l) => s + l[field], 0))
      return {
        partnerId: partner.id,
        partnerName: partner.name,
        ownershipPct: partner.ownershipPct,
        utilidadAcumulada,
        retirosRealizados,
        saldoPendiente: utilidadAcumulada - retirosRealizados,
        prestamosPendientes: sum('prestamo', 'saldo'),
        aportesRealizados: sum('aporte', 'monto'),
        aportesPendientes: sum('aporte', 'saldo'),
      }
    })
  }

  // ── Comisiones de Mercado Pago y FISERV (tasas versionadas) ─────────────────

  listMpFeeRates(paymentMethod?: FeePaymentMethod): FinanceMpFeeRate[] {
    return this.repo.listMpFeeRates(paymentMethod)
  }

  createMpFeeRate(input: CreateMpFeeRateInput): FinanceMpFeeRate {
    if (!FEE_METHODS.includes(input.paymentMethod)) {
      throw new Error(`Medio de pago sin comisión configurable: "${input.paymentMethod}"`)
    }
    if (typeof input.pct !== 'number' || Number.isNaN(input.pct) || input.pct < 0) {
      throw new Error('El % de comisión debe ser un número mayor o igual a cero')
    }
    if (input.ivaPct !== undefined && (Number.isNaN(input.ivaPct) || input.ivaPct < 0)) {
      throw new Error('El % de IVA debe ser mayor o igual a cero')
    }
    const id = this.repo.createMpFeeRate(input)
    const created = this.repo.findMpFeeRateById(id)
    if (!created) throw new Error('Error al recuperar la tasa creada')
    return created
  }

  /** Solo se puede borrar la versión más reciente de cada medio de pago — preserva el historial usado por ventas ya cargadas. */
  deleteMpFeeRate(id: number): void {
    const rate = this.repo.findMpFeeRateById(id)
    if (!rate) throw new Error(`Tasa no encontrada: ${id}`)
    const latest = this.repo.findLatestMpFeeRate(rate.paymentMethod)
    if (!latest || latest.id !== id) {
      throw new Error('Solo se puede eliminar la versión más reciente de la tasa — agregá una nueva versión en su lugar')
    }
    this.repo.deleteMpFeeRate(id)
  }

  // ── Conciliación venta por venta con el resumen de Mercado Pago ─────────────

  /**
   * Para una fecha dada (opcionalmente filtrada por medio de pago), una fila por
   * cada pierna de pago con comisión de Mercado Pago: el cálculo automático de
   * Ventas-Stock + la conciliación guardada, si existe. Una venta combinada con
   * dos medios con comisión (ej: QR + Débito) aporta dos filas independientes.
   */
  getMpReconciliationRows(fecha: string, paymentMethod?: MpFeePaymentMethod): MpReconciliationRow[] {
    return this.repo.listSalesForMpReconciliation(fecha, paymentMethod).map(sale => ({
      saleId: sale.saleId,
      salePaymentId: sale.salePaymentId,
      paymentMethod: sale.paymentMethod,
      fecha: sale.fecha,
      customerName: sale.customerName,
      invoiceNumber: sale.invoiceNumber,
      total: sale.total,
      brutoSistema: sale.brutoSistema,
      comisionSistema: sale.comisionSistema,
      netoSistema: round2(sale.brutoSistema - sale.comisionSistema),
      reconciliation: this.repo.findMpReconciliationBySalePaymentId(sale.salePaymentId) ?? null,
    }))
  }

  listMpReconciliations(dateFrom?: string, dateTo?: string): FinanceMpReconciliation[] {
    return this.repo.listMpReconciliations(dateFrom, dateTo)
  }

  /** Guarda los datos reales de una pierna de pago puntual del resumen de MP, y calcula la diferencia contra lo estimado. */
  saveMpReconciliation(input: SaveMpReconciliationInput): FinanceMpReconciliation {
    if ([input.brutoReal, input.comisionReal, input.netoReal].some(n => typeof n !== 'number' || Number.isNaN(n) || n < 0)) {
      throw new Error('Los montos deben ser números mayores o iguales a cero')
    }

    const sale = this.repo.getMpSystemSummaryForPayment(input.salePaymentId)
    if (!sale) throw new Error(`Pierna de pago no encontrada: ${input.salePaymentId}`)
    if (!MP_FEE_METHODS.includes(sale.paymentMethod)) {
      throw new Error('Este medio de pago no corresponde a uno con comisión de Mercado Pago')
    }

    const existing = this.repo.findMpReconciliationBySalePaymentId(input.salePaymentId)
    if (existing && existing.status === 'adjusted') {
      throw new Error(
        'Esta conciliación ya tiene un ajuste asentado. Reabrila (lo que revierte el ajuste) antes de volver a cargarla.'
      )
    }

    const netoSistema = round2(sale.brutoSistema - sale.comisionSistema)
    const diferencia = round2(netoSistema - input.netoReal)

    const id = this.repo.upsertMpReconciliationForSale({
      saleId: sale.saleId,
      salePaymentId: input.salePaymentId,
      fecha: sale.fecha,
      paymentMethod: sale.paymentMethod,
      brutoSistema: sale.brutoSistema,
      comisionSistema: sale.comisionSistema,
      brutoReal: input.brutoReal,
      comisionReal: input.comisionReal,
      netoReal: input.netoReal,
      diferencia,
    })
    const saved = this.repo.findMpReconciliationById(id)
    if (!saved) throw new Error('Error al recuperar la conciliación guardada')
    return saved
  }

  /**
   * Asienta el ajuste de la diferencia detectada en Cuenta MP-Anabella (nunca
   * automático — requiere esta confirmación explícita). Si la diferencia es
   * positiva (el sistema sobreestimó el neto), el ajuste es un egreso; si es
   * negativa, un ingreso.
   */
  confirmMpReconciliationAdjustment(id: number): FinanceMpReconciliation {
    const reconciliation = this.repo.findMpReconciliationById(id)
    if (!reconciliation) throw new Error(`Conciliación no encontrada: ${id}`)
    if (reconciliation.status === 'adjusted') throw new Error('Esta conciliación ya fue ajustada')
    if (Math.abs(reconciliation.diferencia) < 0.01) {
      throw new Error('No hay diferencia para ajustar')
    }

    const account = this.repo.findAccountByName(MP_ANABELLA_ACCOUNT_NAME)
    if (!account) throw new Error('No se encontró la cuenta Mercado Pago - Anabella')
    const categoria = this.repo.findCategoryByName(AJUSTE_CONCILIACION_CATEGORIA)

    const movementId = this.repo.createMovement({
      accountId: account.id,
      tipo: reconciliation.diferencia > 0 ? 'egreso' : 'ingreso',
      categoriaId: categoria?.id ?? null,
      monto: Math.abs(reconciliation.diferencia),
      descripcion: `Ajuste conciliación MP (${reconciliation.paymentMethod.toUpperCase()}) Venta #${reconciliation.saleId} - ${reconciliation.fecha}`,
      fecha: reconciliation.fecha,
    })

    this.repo.updateMpReconciliationStatus(id, 'adjusted', movementId)
    const updated = this.repo.findMpReconciliationById(id)
    if (!updated) throw new Error('Error al recuperar la conciliación actualizada')
    return updated
  }

  /** Marca la diferencia como aceptada (ej: redondeo) sin generar ningún movimiento. */
  ignoreMpReconciliation(id: number): FinanceMpReconciliation {
    const reconciliation = this.repo.findMpReconciliationById(id)
    if (!reconciliation) throw new Error(`Conciliación no encontrada: ${id}`)
    if (reconciliation.status === 'adjusted') throw new Error('Esta conciliación ya fue ajustada')
    this.repo.updateMpReconciliationStatus(id, 'ignored', null)
    const updated = this.repo.findMpReconciliationById(id)
    if (!updated) throw new Error('Error al recuperar la conciliación actualizada')
    return updated
  }

  /** Revierte un ajuste ya asentado (borra el movimiento) y vuelve la conciliación a "pending" para poder recargarla. */
  reopenMpReconciliation(id: number): FinanceMpReconciliation {
    const reconciliation = this.repo.findMpReconciliationById(id)
    if (!reconciliation) throw new Error(`Conciliación no encontrada: ${id}`)
    const ajusteMovementId = reconciliation.ajusteMovementId
    // Primero desvincular la referencia (FK finance_mp_reconciliations.ajuste_movement_id)
    // y recién después borrar el movimiento — al revés, el DELETE viola la FK.
    this.repo.updateMpReconciliationStatus(id, 'pending', null)
    if (ajusteMovementId) {
      this.repo.deleteMovement(ajusteMovementId)
    }
    const updated = this.repo.findMpReconciliationById(id)
    if (!updated) throw new Error('Error al recuperar la conciliación actualizada')
    return updated
  }
}
