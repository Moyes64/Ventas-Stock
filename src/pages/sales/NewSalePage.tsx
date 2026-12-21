import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { catalog, customers, sales, printing, parameters as parametersApi, caja as cajaApi, mail, credits } from '../../lib/ipc'
import { salePrice } from '../../lib/price'
import type { Product, Customer, Sale, Parameter, PaymentMethod } from '../../types/ipc'
import { useHiddenOptions } from '../../context/HiddenOptionsContext'
import { FISERV_OPTIONS } from '../../lib/fiserv'
import { localToday } from '../../lib/date'

interface CartItem {
  product: Product
  quantity: number
  unitPrice: number
  taxRate: number
  subtotal: number
}

// Formatea un input de monto: solo dígitos y una coma decimal, con puntos de
// miles en la parte entera. Ej: "1500,5" -> "1.500,5"
function formatMontoInput(raw: string): string {
  const digits = raw.replace(/[^\d,]/g, '')
  const parts = digits.split(',')
  const intPart = parts[0].replace(/\./g, '')
  const decPart = parts.length > 1 ? ',' + parts[1].slice(0, 2) : ''
  return intPart ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + decPart : decPart
}

// Inversa de formatMontoInput: "1.500,5" -> 1500.5
function parseMonto(formatted: string): number {
  return parseFloat(formatted.replace(/\./g, '').replace(',', '.')) || 0
}

export default function NewSalePage() {
  const navigate = useNavigate()
  const [searchQuery, setSearchQuery] = useState('')
  const [productResults, setProductResults] = useState<Product[]>([])
  const [customerList, setCustomerList] = useState<Customer[]>([])
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null)
  const [cart, setCart] = useState<CartItem[]>([])
  const [quantityDrafts, setQuantityDrafts] = useState<Record<number, string>>({})
  // Precio unitario editado a mano (solo en Venta N / remito) -- ej. ventas por
  // Mercado Libre, que se registran por el monto que realmente se cobró.
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({})
  const [cajaChecked, setCajaChecked] = useState(false)
  const [cajaAbierta, setCajaAbierta] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [isBlackSale, setIsBlackSale] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('contado_efectivo')
  const [montoEntregado, setMontoEntregado] = useState('')
  // Mercado Libre (MP Ariel): fecha en que MP acredita el cobro en la cuenta de Ariel.
  const [fechaAcreditacionMl, setFechaAcreditacionMl] = useState('')
  // Pago combinado: dos medios de pago, cada uno con su propio monto (deben
  // sumar el total de la venta).
  const [isSplitPayment, setIsSplitPayment] = useState(false)
  const [splitMethod1, setSplitMethod1] = useState<PaymentMethod>('contado_efectivo')
  const [splitMethod2, setSplitMethod2] = useState<PaymentMethod>('debito')
  const [splitAmount1, setSplitAmount1] = useState('')
  const [splitAmount2, setSplitAmount2] = useState('')
  const [splitAmount2Touched, setSplitAmount2Touched] = useState(false)
  const [creditBalance, setCreditBalance] = useState<number | null>(null)
  const [result, setResult] = useState<Sale | null>(null)
  const [vueltoResult, setVueltoResult] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [printError, setPrintError] = useState<string | null>(null)
  const [isPrinting, setIsPrinting] = useState(false)
  const [emailAddress, setEmailAddress] = useState('')
  const [isSendingEmail, setIsSendingEmail] = useState(false)
  const [emailMsg, setEmailMsg] = useState<string | null>(null)
  const { isHiddenOptionsVisible } = useHiddenOptions()

  // Parameters
  const [parameterList, setParameterList] = useState<Parameter[]>([])
  const [selectedParameters, setSelectedParameters] = useState<Parameter[]>([])
  const [paramSelectValue, setParamSelectValue] = useState('')

  useEffect(() => {
    // Verificar caja abierta al iniciar
    void cajaApi.getOpenSession().then(session => {
      setCajaAbierta(!!session)
      setCajaChecked(true)
    }).catch(() => {
      setCajaAbierta(false)
      setCajaChecked(true)
    })
    // eslint-disable-next-line no-console
    customers.list().then(setCustomerList).catch(console.error)
    // eslint-disable-next-line no-console
    parametersApi.list().then(setParameterList).catch(console.error)
  }, [])

  // Reset black sale mode when hidden options become invisible
  useEffect(() => {
    if (!isHiddenOptionsVisible) setIsBlackSale(false)
  }, [isHiddenOptionsVisible])

  // Con la caja cerrada solo se permite Venta N (ej. ventas de Mercado Libre
  // que carga Ariel fuera del horario del local): se fuerza el modo.
  const soloVentaN = cajaChecked && !cajaAbierta && isHiddenOptionsVisible
  useEffect(() => {
    if (soloVentaN) setIsBlackSale(true)
  }, [soloVentaN])

  // El precio editable es solo para remitos: al volver a factura, todo el
  // carrito vuelve al precio de catálogo (o al de oferta, si hay una vigente).
  useEffect(() => {
    if (isBlackSale) return
    setPriceDrafts({})
    setCart(prev =>
      prev.some(item => item.unitPrice !== salePrice(item.product))
        ? prev.map(item => ({ ...item, unitPrice: salePrice(item.product), subtotal: item.quantity * salePrice(item.product) }))
        : prev
    )
  }, [isBlackSale])

  // Mercado Libre (MP Ariel) es solo para Venta N y sin pago combinado.
  useEffect(() => {
    if (paymentMethod === 'mp_ariel' && (!isBlackSale || isSplitPayment)) setPaymentMethod('contado_efectivo')
  }, [isBlackSale, isSplitPayment, paymentMethod])

  // Al elegir Mercado Libre, si no hay cliente elegido, se propone MeliPandora.
  useEffect(() => {
    if (paymentMethod !== 'mp_ariel') {
      setFechaAcreditacionMl('')
      return
    }
    if (selectedCustomerId === null) {
      const meli = customerList.find(c => c.name.trim().toLowerCase() === 'melipandora')
      if (meli) setSelectedCustomerId(meli.id)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentMethod])

  // Reset monto entregado when no leg (simple o combinada) es efectivo
  useEffect(() => {
    const hasCash = isSplitPayment
      ? splitMethod1 === 'contado_efectivo' || splitMethod2 === 'contado_efectivo'
      : paymentMethod === 'contado_efectivo'
    if (!hasCash) setMontoEntregado('')
  }, [paymentMethod, isSplitPayment, splitMethod1, splitMethod2])

  // Cargar saldo de crédito cuando cambia el cliente
  useEffect(() => {
    if (selectedCustomerId) {
      credits.getBalance(selectedCustomerId)
        .then(b => setCreditBalance(b))
        .catch(() => setCreditBalance(null))
    } else {
      setCreditBalance(null)
      if (paymentMethod === 'credito_cliente') setPaymentMethod('contado_efectivo')
      if (splitMethod1 === 'credito_cliente') setSplitMethod1('contado_efectivo')
      if (splitMethod2 === 'credito_cliente') setSplitMethod2('debito')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustomerId])

  async function handleSearch(query: string) {
    setSearchQuery(query)
    if (query.length < 2) {
      setProductResults([])
      return
    }
    try {
      // Try barcode first
      const byBarcode = await catalog.getByBarcode(query)
      if (byBarcode) {
        addToCart(byBarcode)
        setSearchQuery('')
        setProductResults([])
        return
      }
      const results = await catalog.searchProducts(query)
      setProductResults(results)
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err)
    }
  }

  function addToCart(product: Product) {
    setQuantityDrafts(prev => {
      const next = { ...prev }
      delete next[product.id]
      return next
    })
    setCart(prev => {
      const existing = prev.find(item => item.product.id === product.id)
      if (existing) {
        return prev.map(item =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + 1, subtotal: (item.quantity + 1) * item.unitPrice }
            : item
        )
      }
      return [
        ...prev,
        {
          product,
          quantity: 1,
          unitPrice: salePrice(product),
          taxRate: 21,
          subtotal: salePrice(product),
        },
      ]
    })
    setError(null)
    setProductResults([])
    setSearchQuery('')
  }

  function removeFromCart(productId: number) {
    setCart(prev => prev.filter(item => item.product.id !== productId))
    setQuantityDrafts(prev => {
      const next = { ...prev }
      delete next[productId]
      return next
    })
    setPriceDrafts(prev => {
      const next = { ...prev }
      delete next[productId]
      return next
    })
    setError(null)
  }

  function updateQuantity(productId: number, quantity: number) {
    if (Number.isNaN(quantity) || quantity < 0) return
    setCart(prev =>
      prev.map(item =>
        item.product.id === productId
          ? { ...item, quantity, subtotal: quantity * item.unitPrice }
          : item
      )
    )
    setError(null)
  }

  function updateUnitPrice(productId: number, unitPrice: number) {
    setCart(prev =>
      prev.map(item =>
        item.product.id === productId
          ? { ...item, unitPrice, subtotal: item.quantity * unitPrice }
          : item
      )
    )
    setError(null)
  }

  // ── Parameter management ──────────────────────────────────────────────────

  function addParameter(paramId: string) {
    if (!paramId) return
    const id = Number(paramId)
    const param = parameterList.find(p => p.id === id)
    if (!param) return
    // Avoid duplicates
    if (selectedParameters.some(p => p.id === id)) return
    setSelectedParameters(prev => [...prev, param])
    setParamSelectValue('')
  }

  function removeParameter(paramId: number) {
    setSelectedParameters(prev => prev.filter(p => p.id !== paramId))
  }

  // ── Totals calculation ────────────────────────────────────────────────────

  // Catalog total: sum of item subtotals (unitPrice includes IVA)
  const catalogSubtotal = cart.reduce((sum, item) => sum + item.subtotal, 0)

  // Base totals from cart items (unitPrice includes IVA)
  const baseSubtotal = cart.reduce((sum, item) => {
    const taxFactor = item.taxRate / 100
    return sum + item.subtotal / (1 + taxFactor)
  }, 0)
  const baseTaxAmount = cart.reduce((sum, item) => {
    const taxFactor = item.taxRate / 100
    const base = item.subtotal / (1 + taxFactor)
    return sum + (item.subtotal - base)
  }, 0)

  // Apply parameters sequentially on the base subtotal
  let adjustedSubtotal = baseSubtotal
  for (const param of selectedParameters) {
    if (param.tipo === '-') {
      adjustedSubtotal *= 1 - param.porcentaje / 100
    } else {
      adjustedSubtotal *= 1 + param.porcentaje / 100
    }
  }

  const adjustmentFactor = baseSubtotal > 0 ? adjustedSubtotal / baseSubtotal : 1
  const adjustedTaxAmount = baseTaxAmount * adjustmentFactor
  const cartTotal = adjustedSubtotal + adjustedTaxAmount

  // Pago combinado: monto 1 lo carga el cajero, monto 2 se autocompleta con
  // el resto del total mientras no se lo edite a mano (splitAmount2Touched).
  const splitAmount1Num = parseMonto(splitAmount1)
  const splitRemaining = cartTotal - splitAmount1Num
  const splitAmount2Display = splitAmount2Touched
    ? splitAmount2
    : (splitRemaining > 0 ? formatMontoInput(splitRemaining.toFixed(2).replace('.', ',')) : '')
  const splitAmount2Num = parseMonto(splitAmount2Display)
  const splitSum = splitAmount1Num + splitAmount2Num
  const splitSameMethod = isSplitPayment && splitMethod1 === splitMethod2
  const splitSumMismatch = isSplitPayment && !splitSameMethod && Math.abs(splitSum - cartTotal) > 0.01

  // Pierna en efectivo (si hay una, simple o combinada) -- el panel de "monto
  // entregado / vuelto" se calcula sobre ESE monto, no sobre el total.
  const cashLegAmount = isSplitPayment
    ? (splitMethod1 === 'contado_efectivo' ? splitAmount1Num
      : splitMethod2 === 'contado_efectivo' ? splitAmount2Num
      : null)
    : (paymentMethod === 'contado_efectivo' ? cartTotal : null)

  // Pierna en crédito del cliente (si hay una) -- valida contra ESE monto, no el total.
  const creditoClienteAmount = isSplitPayment
    ? (splitMethod1 === 'credito_cliente' ? splitAmount1Num
      : splitMethod2 === 'credito_cliente' ? splitAmount2Num
      : null)
    : (paymentMethod === 'credito_cliente' ? cartTotal : null)

  // Calcular vuelto en tiempo real (debe ir DESPUÉS de cartTotal)
  // Parsear monto formateado con puntos de miles y coma decimal: "1.500,50" → 1500.50
  const montoEntregadoNum = parseFloat(montoEntregado.replace(/\./g, '').replace(',', '.')) || 0
  const vuelto = cashLegAmount !== null && montoEntregadoNum > 0
    ? montoEntregadoNum - cashLegAmount
    : null

  // ── Checkout ──────────────────────────────────────────────────────────────

  async function handleCheckout() {
    const itemsForCheckout = cart.filter(item => item.quantity > 0)
    if (itemsForCheckout.length === 0) {
      setError('El carrito está vacío')
      return
    }
    if (itemsForCheckout.some(item => item.unitPrice <= 0)) {
      setError('Hay productos con precio en cero. Cargá el precio de venta de cada producto.')
      return
    }
    if (!cajaAbierta) {
      if (!isBlackSale) {
        setError('Con la caja cerrada solo se puede registrar una Venta N')
        return
      }
      const usesCash = isSplitPayment
        ? splitMethod1 === 'contado_efectivo' || splitMethod2 === 'contado_efectivo'
        : paymentMethod === 'contado_efectivo'
      if (usesCash) {
        setError('Con la caja cerrada no se puede cobrar en efectivo: elegí otro medio de pago')
        return
      }
    }
    if (isSplitPayment) {
      if (splitSameMethod) {
        setError('Elegí dos medios de pago distintos para combinar')
        return
      }
      if (splitAmount1Num <= 0 || splitAmount2Num <= 0) {
        setError('Cargá un monto mayor a cero para cada medio de pago')
        return
      }
      if (splitSumMismatch) {
        setError(`La suma de los dos montos (${currency(splitSum)}) no coincide con el total (${currency(cartTotal)})`)
        return
      }
    }
    if (!isSplitPayment && paymentMethod === 'mp_ariel' && !fechaAcreditacionMl) {
      setError('Cargá la fecha de acreditación que indica Mercado Pago')
      return
    }
    if (cashLegAmount !== null && montoEntregadoNum > 0 && montoEntregadoNum < cashLegAmount) {
      setError('El monto entregado es menor a lo que corresponde cobrar en efectivo')
      return
    }
    if (creditoClienteAmount !== null) {
      if (!selectedCustomerId) {
        setError('Seleccioná un cliente para usar crédito')
        return
      }
      if (creditBalance !== null && creditBalance < creditoClienteAmount - 0.01) {
        setError(`Saldo de crédito insuficiente. Disponible: ${currency(creditBalance)}`)
        return
      }
    }
    if (itemsForCheckout.length !== cart.length) {
      setCart(itemsForCheckout)
      setQuantityDrafts(prev => {
        const next: Record<number, string> = {}
        for (const item of itemsForCheckout) {
          if (prev[item.product.id] !== undefined) next[item.product.id] = prev[item.product.id]
        }
        return next
      })
    }
    setProcessing(true)
    setError(null)
    try {
      const saleResult = await sales.create({
        customerId: selectedCustomerId ?? undefined,
        invoiceType: 11, // Factura C por defecto
        isBlackSale,
        ...(isSplitPayment
          ? { payments: [
              { paymentMethod: splitMethod1, amount: Math.round(splitAmount1Num * 100) / 100 },
              { paymentMethod: splitMethod2, amount: Math.round(splitAmount2Num * 100) / 100 },
            ] }
          : { paymentMethod }),
        ...(!isSplitPayment && paymentMethod === 'mp_ariel' ? { fechaAcreditacion: fechaAcreditacionMl } : {}),
        parameterIds: selectedParameters.map(p => p.id),
        items: itemsForCheckout.map(item => ({
          productId: item.product.id,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          taxRate: item.taxRate,
        })),
      })
      // Descontar crédito si alguno de los medios usados fue crédito del cliente
      if (creditoClienteAmount !== null && selectedCustomerId) {
        await credits.use(selectedCustomerId, creditoClienteAmount, saleResult.id)
        const newBalance = await credits.getBalance(selectedCustomerId)
        setCreditBalance(newBalance)
      }
      setResult(saleResult)
      setVueltoResult(vuelto !== null && vuelto > 0 ? vuelto : null)
      setCart([])
      setMontoEntregado('')
      setFechaAcreditacionMl('')
      setSplitAmount1('')
      setSplitAmount2('')
      setSplitAmount2Touched(false)
      setSelectedParameters([])
      setEmailMsg(null)
      // Pre-llenar email del cliente si tiene uno registrado
      const customerEmail = customerList.find(c => c.id === selectedCustomerId)?.email ?? ''
      setEmailAddress(customerEmail)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al procesar la venta')
    } finally {
      setProcessing(false)
    }
  }

  const currency = (n: number) =>
    new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(n)

  async function handlePrintInvoice(saleId: number) {
    setIsPrinting(true)
    setPrintError(null)
    try {
      const res = await printing.printInvoiceSystem(saleId)
      if (!res.success) setPrintError(res.error ?? 'Error al imprimir')
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Error al imprimir')
    } finally {
      setIsPrinting(false)
    }
  }

  async function handlePrintDelivery(saleId: number) {
    setIsPrinting(true)
    setPrintError(null)
    try {
      const res = await printing.printDeliveryNoteSystem(saleId)
      if (!res.success) setPrintError(res.error ?? 'Error al imprimir')
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'Error al imprimir')
    } finally {
      setIsPrinting(false)
    }
  }

  async function handleSendEmail(saleId: number) {
    if (!emailAddress || !emailAddress.includes('@')) {
      setEmailMsg('❌ Ingresá un email válido.')
      return
    }
    setIsSendingEmail(true)
    setEmailMsg(null)
    try {
      const res = await mail.sendInvoice(saleId, emailAddress)
      setEmailMsg(res.success ? `✅ Factura enviada a ${emailAddress}` : `❌ ${res.error ?? 'Error al enviar'}`)
    } catch (err) {
      setEmailMsg(`❌ ${err instanceof Error ? err.message : 'Error al enviar'}`)
    } finally {
      setIsSendingEmail(false)
    }
  }

  // ── Bloqueo si no hay caja abierta ────────────────────────────────────────

  if (!cajaChecked) {
    return (
      <div className="page">
        <p>Verificando estado de caja...</p>
      </div>
    )
  }

  if (!cajaAbierta && !isHiddenOptionsVisible) {
    return (
      <div className="page">
        <div className="caja-bloqueada-card">
          <div className="caja-bloqueada-icon">🔒</div>
          <h2 className="caja-bloqueada-title">Caja sin apertura</h2>
          <p className="caja-bloqueada-desc">
            No se puede registrar una venta sin haber realizado la apertura de caja del día.
          </p>
          <button
            className="btn btn-primary btn-lg"
            onClick={() => navigate('/caja/apertura')}
          >
            🔓 Ir a Apertura de Caja
          </button>
        </div>
      </div>
    )
  }

  // ── Result screen ─────────────────────────────────────────────────────────

  if (result) {
    return (
      <div className="page">
        <div className="sale-result">
          {result.isBlackSale ? (
            <div className="sale-result--black">
              <h2>📄 Venta N — Comprobante Interno</h2>
              <p>Venta en negro registrada como comprobante interno (sin CAE).</p>
              <p><strong>Remito Interno N°:</strong> {result.id}</p>
              <p><strong>Total:</strong> {currency(result.total)}</p>
            </div>
          ) : result.status === 'AUTHORIZED' ? (
            <div className="sale-result--success">
              <h2>✅ Factura Autorizada por AFIP</h2>
              <p><strong>Venta N°:</strong> {result.id}</p>
              <p><strong>CAE:</strong> {result.cae}</p>
              <p><strong>Vto. CAE:</strong> {result.caeVto}</p>
              <p><strong>Total:</strong> {currency(result.total)}</p>
            </div>
          ) : (
            <div className="sale-result--internal">
              <h2>📄 Comprobante Interno</h2>
              <p>La factura no pudo ser autorizada por AFIP en este momento.</p>
              {result.afipError && (
                <p className="error"><small>Error AFIP: {result.afipError}</small></p>
              )}
              <p><strong>Remito Interno N°:</strong> {result.id}</p>
              <p><strong>Total:</strong> {currency(result.total)}</p>
            </div>
          )}
          {vueltoResult !== null && (
            <div className="vuelto-result">
              <span className="vuelto-result__label">💵 Vuelto a entregar</span>
              <span className="vuelto-result__amount">{currency(vueltoResult)}</span>
            </div>
          )}
          {printError && <p className="error">{printError}</p>}

          {result.status === 'AUTHORIZED' && (
            <div className="email-invoice-box">
              <label className="label">📧 Enviar factura por email</label>
              <div className="email-invoice-row">
                <input
                  type="email"
                  className="input"
                  placeholder="cliente@ejemplo.com"
                  value={emailAddress}
                  onChange={e => { setEmailAddress(e.target.value); setEmailMsg(null) }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleSendEmail(result.id)}
                  disabled={isSendingEmail}
                >
                  {isSendingEmail ? '⏳ Enviando...' : 'Enviar'}
                </button>
              </div>
              {emailMsg && <p className={emailMsg.startsWith('✅') ? 'field-hint' : 'error'} style={{ marginTop: 4 }}>{emailMsg}</p>}
            </div>
          )}

          <div className="action-buttons">
            {result.status === 'AUTHORIZED' ? (
              <button
                className="btn btn-secondary"
                onClick={() => void handlePrintInvoice(result.id)}
                disabled={isPrinting}
              >
                {isPrinting ? '⏳' : '🖨️'} Imprimir Factura
              </button>
            ) : (
              <button
                className="btn btn-secondary"
                onClick={() => void handlePrintDelivery(result.id)}
                disabled={isPrinting}
              >
                {isPrinting ? '⏳' : '🖨️'} Imprimir Remito
              </button>
            )}
            <button className="btn btn-primary" onClick={() => navigate('/sales')}>
              Ver Ventas
            </button>
            <button className="btn btn-secondary" onClick={() => setResult(null)}>
              Nueva Venta
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Main sale form ────────────────────────────────────────────────────────

  const availableParameters = parameterList.filter(
    p => !selectedParameters.some(s => s.id === p.id)
  )

  const paymentMethodOptions: Array<{ value: PaymentMethod; label: string }> = [
    { value: 'contado_efectivo', label: '💵 Contado Efectivo' },
    { value: 'transferencia', label: '🏦 Transferencia' },
    { value: 'qr', label: '📱 QR' },
    { value: 'debito', label: '💳 Débito' },
    { value: 'credito', label: '💳 Crédito' },
    ...FISERV_OPTIONS,
    ...(isBlackSale && !isSplitPayment
      ? [{ value: 'mp_ariel' as PaymentMethod, label: '🛍️ Mercado Libre (MP Ariel)' }]
      : []),
    ...(selectedCustomerId && creditBalance !== null && creditBalance > 0
      ? [{ value: 'credito_cliente' as PaymentMethod, label: `🎁 Crédito del cliente (${currency(creditBalance)})` }]
      : []),
  ]

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Nueva Venta</h1>
        <button className="btn btn-ghost" onClick={() => navigate('/sales')}>← Volver</button>
      </div>

      <div className="sale-layout">
        {/* Left: Product Search */}
        <div className="sale-search">
          <label className="label">Buscar producto (nombre o código de barras)</label>
          <input
            type="text"
            value={searchQuery}
            onChange={e => { void handleSearch(e.target.value) }}
            placeholder="Escanear código o buscar por nombre..."
            className="input input--large"
            autoFocus
          />
          {productResults.length > 0 && (
            <ul className="product-results">
              {productResults.map(p => (
                <li key={p.id}>
                  <button className="product-result-item" onClick={() => addToCart(p)}>
                    <span className="product-result-name">{p.name}</span>
                    <span className="product-result-sku">{p.sku}</span>
                    <span className="product-result-price">
                      {p.offerPrice !== null && <><s style={{ opacity: 0.55, fontWeight: 400 }}>{currency(p.price)}</s>{' '}</>}
                      {currency(salePrice(p))}
                    </span>
                    <span className="product-result-stock">Stock: {p.stockQuantity}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="customer-select">
            <label className="label">Cliente</label>
            <select
              value={selectedCustomerId ?? ''}
              onChange={e => setSelectedCustomerId(e.target.value ? Number(e.target.value) : null)}
              className="select"
            >
              <option value="">Consumidor Final</option>
              {customerList.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.cuitDni ? `(${c.cuitDni})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="customer-select">
            <label className="label">Tipo de pago</label>
            <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 400, marginBottom: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isSplitPayment}
                onChange={e => {
                  setIsSplitPayment(e.target.checked)
                  setSplitAmount1('')
                  setSplitAmount2('')
                  setSplitAmount2Touched(false)
                }}
              />
              Pago combinado (dos medios)
            </label>

            {!isSplitPayment ? (
              <>
                <select
                  value={paymentMethod}
                  onChange={e => setPaymentMethod(e.target.value as PaymentMethod)}
                  className="select"
                >
                  {paymentMethodOptions.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                {paymentMethod === 'mp_ariel' && (
                  <div style={{ marginTop: 8 }}>
                    <label className="label">Fecha de acreditación (según MP)</label>
                    <input
                      type="date"
                      value={fechaAcreditacionMl}
                      min={localToday()}
                      onChange={e => setFechaAcreditacionMl(e.target.value)}
                      className="input"
                    />
                    <p className="text-muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                      Cargá como precio el neto que liquida MP. El ingreso queda pendiente en MP Ariel hasta esa fecha.
                    </p>
                  </div>
                )}
              </>
            ) : (
              <div className="split-payment-panel">
                <div className="split-payment-row" style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <select
                    value={splitMethod1}
                    onChange={e => setSplitMethod1(e.target.value as PaymentMethod)}
                    className="select"
                  >
                    {paymentMethodOptions.filter(o => o.value !== splitMethod2).map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={splitAmount1}
                    onChange={e => setSplitAmount1(formatMontoInput(e.target.value))}
                    onFocus={e => e.target.select()}
                    placeholder="Monto"
                    className="input input--monto"
                  />
                </div>
                <div className="split-payment-row" style={{ display: 'flex', gap: 8 }}>
                  <select
                    value={splitMethod2}
                    onChange={e => setSplitMethod2(e.target.value as PaymentMethod)}
                    className="select"
                  >
                    {paymentMethodOptions.filter(o => o.value !== splitMethod1).map(o => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={splitAmount2Display}
                    onChange={e => {
                      setSplitAmount2Touched(true)
                      setSplitAmount2(formatMontoInput(e.target.value))
                    }}
                    onFocus={e => e.target.select()}
                    placeholder="Monto"
                    className="input input--monto"
                  />
                </div>
                {splitSameMethod && (
                  <div className="vuelto-display vuelto-display--err">
                    <span>⚠️ Elegí dos medios de pago distintos</span>
                  </div>
                )}
                {!splitSameMethod && splitSumMismatch && (
                  <div className="vuelto-display vuelto-display--err">
                    <span>⚠️ La suma ({currency(splitSum)}) no coincide con el total ({currency(cartTotal)})</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {creditoClienteAmount !== null && creditBalance !== null && (
            <div style={{
              padding: '10px 14px', borderRadius: '8px', fontSize: '13px',
              backgroundColor: creditBalance >= creditoClienteAmount ? '#f0fdf4' : '#fef2f2',
              border: `1px solid ${creditBalance >= creditoClienteAmount ? '#86efac' : '#fecaca'}`,
              color: creditBalance >= creditoClienteAmount ? '#166534' : '#dc2626',
            }}>
              {creditBalance >= creditoClienteAmount
                ? `✅ Saldo disponible: ${currency(creditBalance)} — cubre ${isSplitPayment ? 'esta pierna de pago' : 'el total de la venta'}`
                : `⚠️ Saldo insuficiente: ${currency(creditBalance)} — faltan ${currency(creditoClienteAmount - creditBalance)}`}
            </div>
          )}

          {cashLegAmount !== null && (
            <div className="efectivo-panel">
              <div className="efectivo-row">
                <label className="label">Monto entregado por el cliente{isSplitPayment ? ' (pierna en efectivo)' : ''}</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={montoEntregado}
                  onChange={e => setMontoEntregado(formatMontoInput(e.target.value))}
                  onFocus={e => e.target.select()}
                  placeholder="0"
                  className="input input--monto"
                />
              </div>
              {vuelto !== null && vuelto >= 0 && (
                <div className="vuelto-display vuelto-display--ok">
                  <span className="vuelto-display__label">💵 Vuelto a entregar</span>
                  <span className="vuelto-display__amount">{currency(vuelto)}</span>
                </div>
              )}
              {vuelto !== null && vuelto < 0 && (
                <div className="vuelto-display vuelto-display--err">
                  <span>⚠️ Monto insuficiente — faltan {currency(Math.abs(vuelto))}</span>
                </div>
              )}
            </div>
          )}

          {/* Parameters */}
          <div className="sale-params">
            <label className="label">Parámetros (descuentos / recargos)</label>
            <div className="sale-params-add">
              <select
                value={paramSelectValue}
                onChange={e => addParameter(e.target.value)}
                className="select"
              >
                <option value="">— Agregar parámetro —</option>
                {availableParameters.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.tipo}{p.porcentaje}% — {p.descripcion}
                  </option>
                ))}
              </select>
            </div>
            {selectedParameters.length > 0 && (
              <ul className="sale-params-list">
                {selectedParameters.map(p => (
                  <li key={p.id} className="sale-params-item">
                    <span className={`sale-params-badge sale-params-badge--${p.tipo === '-' ? 'discount' : 'surcharge'}`}>
                      {p.tipo}{p.porcentaje}%
                    </span>
                    <span className="sale-params-name">{p.descripcion}</span>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => removeParameter(p.id)}
                    >✕</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right: Cart */}
        <div className="sale-cart">
          <div className="cart-header">
            <h2>Carrito</h2>
            {isHiddenOptionsVisible && (
              <label className="black-sale-toggle">
                <input
                  type="checkbox"
                  checked={isBlackSale}
                  disabled={soloVentaN}
                  onChange={e => setIsBlackSale(e.target.checked)}
                />
                <span className="black-sale-toggle__label">🅽 Venta N (sin CAE)</span>
              </label>
            )}
            {soloVentaN && (
              <p className="caja-cerrada-aviso">
                🔒 Caja cerrada: solo Venta N y sin efectivo
              </p>
            )}
          </div>
          {cart.length === 0 ? (
            <p className="empty-cart">No hay productos. Busque y agregue productos.</p>
          ) : (
            <>
              <table className="table">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Precio</th>
                    <th>Cant.</th>
                    <th>Subtotal</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {cart.map(item => (
                    <tr key={item.product.id}>
                      <td>{item.product.name}</td>
                      <td>
                        {isBlackSale ? (
                          <>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={priceDrafts[item.product.id] ?? formatMontoInput(item.unitPrice.toFixed(2).replace('.', ',').replace(/,00$/, ''))}
                              onChange={e => {
                                const formatted = formatMontoInput(e.target.value)
                                setPriceDrafts(prev => ({ ...prev, [item.product.id]: formatted }))
                                updateUnitPrice(item.product.id, Math.round(parseMonto(formatted) * 100) / 100)
                              }}
                              onBlur={() => setPriceDrafts(prev => {
                                const next = { ...prev }
                                delete next[item.product.id]
                                return next
                              })}
                              onFocus={e => e.target.select()}
                              className="input input--price"
                              title="Precio de venta real (editable en Venta N)"
                            />
                            {item.unitPrice !== item.product.price && (
                              <div className="price-list-hint">Lista: {currency(item.product.price)}</div>
                            )}
                          </>
                        ) : (
                          <>
                            {currency(item.unitPrice)}
                            {item.unitPrice < item.product.price && (
                              <div className="price-list-hint">Oferta · Lista: {currency(item.product.price)}</div>
                            )}
                          </>
                        )}
                      </td>
                      <td>
                        <input
                          type="number"
                          value={quantityDrafts[item.product.id] ?? String(item.quantity)}
                          min="0"
                          onChange={e => {
                            const raw = e.target.value
                            setQuantityDrafts(prev => ({ ...prev, [item.product.id]: raw }))
                            if (raw.trim() === '') return
                            const parsed = parseInt(raw, 10)
                            if (!Number.isNaN(parsed) && parsed >= 0) updateQuantity(item.product.id, parsed)
                          }}
                          onBlur={() => {
                            const raw = quantityDrafts[item.product.id]
                            if (raw === undefined) return
                            if (raw.trim() === '') {
                              setQuantityDrafts(prev => ({ ...prev, [item.product.id]: '0' }))
                              updateQuantity(item.product.id, 0)
                              return
                            }
                            const parsed = parseInt(raw, 10)
                            const normalized = Number.isNaN(parsed) ? 0 : Math.max(0, parsed)
                            setQuantityDrafts(prev => ({ ...prev, [item.product.id]: String(normalized) }))
                            updateQuantity(item.product.id, normalized)
                          }}
                          onFocus={e => e.target.select()}
                          className="input input--qty"
                        />
                      </td>
                      <td>{currency(item.subtotal)}</td>
                      <td>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() => removeFromCart(item.product.id)}
                        >✕</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="cart-totals">
                {selectedParameters.length > 0 ? (
                  <>
                    <div className="cart-total-row">
                      <span>Subtotal:</span>
                      <span>{currency(catalogSubtotal)}</span>
                    </div>
                    {selectedParameters.map((p, idx) => {
                      // Recalculate running base (catalog price with IVA) up to this parameter
                      let runBase = catalogSubtotal
                      for (let i = 0; i < idx; i++) {
                        const pp = selectedParameters[i]
                        runBase *= pp.tipo === '-' ? 1 - pp.porcentaje / 100 : 1 + pp.porcentaje / 100
                      }
                      const amount = runBase * (p.porcentaje / 100)
                      return (
                        <div key={p.id} className={`cart-total-row ${p.tipo === '-' ? 'cart-total-row--discount' : 'cart-total-row--surcharge'}`}>
                          <span>{p.tipo === '-' ? 'Dto.' : 'Rec.'} {p.descripcion} ({p.porcentaje}%):</span>
                          <span>{p.tipo === '-' ? '-' : '+'}{currency(amount)}</span>
                        </div>
                      )
                    })}
                    <div className={`cart-total-row cart-total-row--total${isBlackSale ? ' cart-total-row--black' : ''}`}>
                      <span>{isBlackSale ? 'TOTAL N:' : 'TOTAL:'}</span>
                      <span>{currency(cartTotal)}</span>
                    </div>
                  </>
                ) : (
                  <div className={`cart-total-row cart-total-row--total${isBlackSale ? ' cart-total-row--black' : ''}`}>
                    <span>{isBlackSale ? 'TOTAL N:' : 'TOTAL:'}</span>
                    <span>{currency(cartTotal)}</span>
                  </div>
                )}
              </div>

              {error && <p className="error">{error}</p>}

              <button
                className={`btn btn-lg btn-block ${isBlackSale ? 'btn-black-sale' : 'btn-primary'}`}
                onClick={() => { void handleCheckout() }}
                disabled={processing}
              >
                {processing
                  ? '⏳ Procesando...'
                  : isBlackSale
                    ? `💵 Confirmar Venta N ${currency(cartTotal)}`
                    : `💳 Confirmar Venta ${currency(cartTotal)}`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
