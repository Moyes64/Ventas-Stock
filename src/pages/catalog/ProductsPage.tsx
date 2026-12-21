import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { catalog, suppliers as suppliersApi, printing as printingApi } from '../../lib/ipc'
import type { Product, TaxRate, Supplier } from '../../types/ipc'
import { useConfirm } from '../../hooks/useConfirm'
import { calcRoundedSalePrice, calcGainFromPrice, roundCost, roundUpToStep, SALE_PRICE_STEP } from '../../lib/pricing'

export default function ProductsPage() {
  const [products, setProducts] = useState<Product[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [editProduct, setEditProduct] = useState<Product | null>(null)
  const [printingReport, setPrintingReport] = useState(false)
  const [exportingReport, setExportingReport] = useState(false)
  const [suppliersList, setSuppliersList] = useState<Supplier[]>([])
  const [printSupplierId, setPrintSupplierId] = useState<number | ''>('')
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const navigate = useNavigate()

  useEffect(() => {
    void suppliersApi.list(true).then(setSuppliersList)
  }, [])

  async function loadProducts() {
    setLoading(true)
    try {
      const data = search.length >= 2
        ? await catalog.searchProducts(search)
        : await catalog.listProducts()
      setProducts(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al cargar productos')
    } finally {
      setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadProducts() }, [search])

  async function handleDelete(id: number) {
    if (!(await confirm('¿Desactivar este producto?', { danger: true }))) return
    try {
      await catalog.deleteProduct(id)
      await loadProducts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al eliminar')
    }
  }

  // Elimina de verdad (no solo desactiva). El backend rechaza el borrado si
  // el producto tiene historial (ventas, stock, remitos, etc.) — acá solo se
  // muestra ese error, no se filtra de antemano.
  async function handleHardDelete(id: number) {
    if (!(await confirm('¿Eliminar este producto definitivamente? Esta acción no se puede deshacer.', { danger: true }))) return
    setError(null)
    try {
      await catalog.hardDeleteProduct(id)
      await loadProducts()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al eliminar')
    }
  }

  const currency = (n: number) =>
    new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(n)

  async function handlePrintPriceReport() {
    setPrintingReport(true)
    try {
      const result = await printingApi.printPriceReport(printSupplierId || undefined)
      const supplierLabel = printSupplierId
        ? ` — ${suppliersList.find(s => s.id === printSupplierId)?.name ?? ''}`
        : ''
      if (result.success) {
        setToast({ type: 'success', text: `Listado de precios enviado a la impresora${supplierLabel} (${result.count ?? products.length} artículos)` })
      } else {
        setToast({ type: 'error', text: result.error ?? 'Error al imprimir el listado' })
      }
    } catch (err) {
      setToast({ type: 'error', text: err instanceof Error ? err.message : 'Error al imprimir el listado' })
    } finally {
      setPrintingReport(false)
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
      toastTimerRef.current = setTimeout(() => setToast(null), 4000)
    }
  }

  async function handleExportPriceReport() {
    setExportingReport(true)
    try {
      const result = await printingApi.exportPriceReport(printSupplierId || undefined)
      if (result.canceled) return
      if (result.success) {
        setToast({ type: 'success', text: `Listado exportado (${result.count ?? 0} artículos): ${result.filePath ?? ''}` })
      } else {
        setToast({ type: 'error', text: result.error ?? 'Error al exportar el listado' })
      }
    } catch (err) {
      setToast({ type: 'error', text: err instanceof Error ? err.message : 'Error al exportar el listado' })
    } finally {
      setExportingReport(false)
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
      toastTimerRef.current = setTimeout(() => setToast(null), 6000)
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Catálogo de Productos</h1>
        <div className="page-header-actions">
          <button className="btn btn-primary" onClick={() => { setEditProduct(null); setShowForm(true) }}>
            + Nuevo Producto
          </button>
          <button className="btn btn-secondary" onClick={() => navigate('/catalog/markup')}>
            📈 Gestión de %Markup
          </button>
          <select
            className="input"
            style={{ maxWidth: 220 }}
            value={printSupplierId}
            onChange={e => setPrintSupplierId(e.target.value === '' ? '' : Number(e.target.value))}
            title="Filtrar el listado de precios (impresión o Excel) por proveedor"
          >
            <option value="">Listado: todos los proveedores</option>
            {suppliersList.map(s => (
              <option key={s.id} value={s.id}>Listado: {s.name}</option>
            ))}
          </select>
          <button className="btn btn-secondary" disabled={printingReport} onClick={() => void handlePrintPriceReport()}>
            🖨️ {printingReport ? 'Imprimiendo…' : 'Imprimir listado de precios'}
          </button>
          <button
            className="btn btn-secondary"
            disabled={exportingReport}
            onClick={() => void handleExportPriceReport()}
            title="Exportar el listado de precios a Excel (.xlsx) o CSV"
          >
            📊 {exportingReport ? 'Exportando…' : 'Exportar a Excel'}
          </button>
        </div>
      </div>

      {toast && (
        <div className={`alert alert--${toast.type}`}>
          {toast.text}
        </div>
      )}

      <div className="filter-bar">
        <input
          type="text"
          placeholder="Buscar por nombre, SKU o código de barras..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="input input--search"
        />
      </div>

      {loading && <p>Cargando...</p>}
      {error && <p className="error">{error}</p>}

      {!loading && (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Código Barras</th>
                <th>Nombre</th>
                <th>Precio</th>
                <th>Costo</th>
                <th>Stock</th>
                <th>Estado</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {products.map(p => (
                <tr key={p.id} className={!p.active ? 'row--inactive' : ''}>
                  <td><code>{p.sku}</code></td>
                  <td><code>{p.barcode ?? '—'}</code></td>
                  <td>{p.name}</td>
                  <td>
                    {currency(p.price)}
                    {p.offerPrice !== null && <small style={{ display: 'block', color: 'var(--color-success, #16a34a)' }}>Oferta: {currency(p.offerPrice)}</small>}
                  </td>
                  <td>{currency(p.cost)}</td>
                  <td className={p.stockQuantity <= p.stockMin && p.stockMin > 0 ? 'stock-low' : ''}>
                    {p.stockQuantity}
                    {p.stockMin > 0 && <small> (mín: {p.stockMin})</small>}
                  </td>
                  <td>
                    <span className={p.active ? 'badge badge--success' : 'badge badge--danger'}>
                      {p.active ? 'Activo' : 'Inactivo'}
                    </span>
                  </td>
                  <td>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => { setEditProduct(p); setShowForm(true) }}
                    >Editar</button>
                    {p.active && (
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => { void handleDelete(p.id) }}
                      >Desactivar</button>
                    )}
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => { void handleHardDelete(p.id) }}
                      title="Eliminar de verdad — solo funciona si el producto no tiene ventas ni movimientos asociados"
                    >Eliminar</button>
                  </td>
                </tr>
              ))}
              {products.length === 0 && (
                <tr><td colSpan={8} className="empty-row">Sin productos</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {showForm && (
        <ProductForm
          product={editProduct}
          onClose={() => setShowForm(false)}
          onSaved={() => { void loadProducts() }}
        />
      )}

      {confirmDialog}
    </div>
  )
}

function ProductForm({
  product,
  onClose,
  onSaved,
}: {
  product: Product | null
  onClose: () => void
  onSaved: () => void
}) {
  const isNew = !product

  const [taxRates, setTaxRates] = useState<TaxRate[]>([])
  const [suppliersList, setSuppliersList] = useState<Supplier[]>([])
  const [loadingData, setLoadingData] = useState(true)

  const [form, setForm] = useState({
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    name: product?.name ?? '',
    description: product?.description ?? '',
    supplierId: product?.supplierId ?? ('' as number | ''),
    supplierCode: product?.supplierCode ?? '',
    cost: String(roundCost(product?.cost ?? 0)),
    taxRateId: product?.taxRateId ?? 0,
    gainPercent: String(product?.gainPercent ?? 0),
    price: String(product?.price ?? calcRoundedSalePrice(product?.cost ?? 0, product?.gainPercent ?? 0, 0)),
    stockMin: String(product?.stockMin ?? 0),
  })

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Derived: selected IVA percentage
  const selectedTaxRate = taxRates.find(t => t.id === Number(form.taxRateId))
  const ivaPct = selectedTaxRate?.percentage ?? 0
  const costValue = parseFloat(form.cost)
  const gainPercentValue = parseFloat(form.gainPercent)
  const priceValue = parseFloat(form.price)
  const stockMinValue = parseInt(form.stockMin, 10)
  const normalizedCost = Number.isNaN(costValue) ? 0 : costValue
  const normalizedGainPercent = Number.isNaN(gainPercentValue) ? 0 : gainPercentValue
  const normalizedPrice = Number.isNaN(priceValue) ? 0 : priceValue
  const normalizedStockMin = Number.isNaN(stockMinValue) ? 0 : stockMinValue

  function handleCostChange(value: string) {
    const nextCost = parseFloat(value)
    const normalizedNextCost = Number.isNaN(nextCost) ? 0 : nextCost
    const nextPrice = calcRoundedSalePrice(normalizedNextCost, normalizedGainPercent, ivaPct)
    setForm(prev => ({ ...prev, cost: value, price: String(nextPrice) }))
  }

  function handleTaxRateChange(nextTaxRateId: number) {
    const nextTaxRate = taxRates.find(t => t.id === nextTaxRateId)
    const nextIvaPct = nextTaxRate?.percentage ?? 0
    const nextPrice = calcRoundedSalePrice(normalizedCost, normalizedGainPercent, nextIvaPct)
    setForm(prev => ({ ...prev, taxRateId: nextTaxRateId, price: String(nextPrice) }))
  }

  function handleGainPercentChange(value: string) {
    const nextGainPercent = parseFloat(value)
    const normalizedNextGainPercent = Number.isNaN(nextGainPercent) ? 0 : nextGainPercent
    const nextPrice = calcRoundedSalePrice(normalizedCost, normalizedNextGainPercent, ivaPct)
    setForm(prev => ({ ...prev, gainPercent: value, price: String(nextPrice) }))
  }

  function handlePriceChange(value: string) {
    const nextPrice = parseFloat(value)
    const normalizedNextPrice = Number.isNaN(nextPrice) ? 0 : nextPrice
    const nextGainPercent = calcGainFromPrice(normalizedCost, normalizedNextPrice, ivaPct)
    setForm(prev => ({ ...prev, price: value, gainPercent: String(nextGainPercent) }))
  }

  // Al salir del campo, el precio tipeado a mano se lleva a centenas (sin decimales)
  function handlePriceBlur(value: string) {
    const parsed = parseFloat(value)
    if (value.trim() === '' || Number.isNaN(parsed)) { handlePriceChange('0'); return }
    const rounded = roundUpToStep(parsed, SALE_PRICE_STEP)
    if (rounded !== parsed) handlePriceChange(String(rounded))
  }

  useEffect(() => {
    async function loadData() {
      try {
        const [rates, sups] = await Promise.all([
          catalog.getTaxRates(),
          suppliersApi.list(true),
        ])
        setTaxRates(rates)
        setSuppliersList(sups)
        // Set default taxRateId for new products once rates are loaded
        if (isNew && rates.length > 0 && form.taxRateId === 0) {
          // Prefer 21% if available, otherwise first rate
          const def = rates.find(r => r.percentage === 21) ?? rates[0]
          setForm(f => ({ ...f, taxRateId: def.id }))
        }
      } catch {
        // non-critical; form still works without dropdown data
      } finally {
        setLoadingData(false)
      }
    }
    void loadData()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
    if (normalizedCost < 0 || normalizedGainPercent < 0 || normalizedPrice < 0 || normalizedStockMin < 0) {
        setError('Los valores numéricos no pueden ser negativos')
        return
      }

      if (product) {
        await catalog.updateProduct(product.id, {
          sku: form.sku,
          barcode: form.barcode || undefined,
          name: form.name,
          description: form.description,
          supplierId: form.supplierId === '' ? undefined : Number(form.supplierId),
          supplierCode: form.supplierCode,
          cost: roundCost(normalizedCost),
          price: normalizedPrice,
          taxRateId: Number(form.taxRateId),
          gainPercent: normalizedGainPercent,
          stockMin: normalizedStockMin,
        })
      } else {
        await catalog.createProduct({
          sku: form.sku,
          barcode: form.barcode || undefined,
          name: form.name,
          description: form.description,
          supplierId: form.supplierId === '' ? undefined : Number(form.supplierId),
          supplierCode: form.supplierCode,
          cost: roundCost(normalizedCost),
          price: normalizedPrice,
          taxRateId: Number(form.taxRateId),
          gainPercent: normalizedGainPercent,
          stockMin: normalizedStockMin,
        })
      }
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al guardar')
    } finally {
      setSaving(false)
    }
  }

  const currency = (n: number) =>
    new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(n)

  return (
    <div className="modal-overlay">
      <div className="modal">
        <div className="modal-header">
          <h2>{product ? 'Editar Producto' : 'Nuevo Producto'}</h2>
          <button className="btn btn-ghost" onClick={onClose}>✕</button>
        </div>
        {loadingData ? (
          <p style={{ padding: '1rem' }}>Cargando datos...</p>
        ) : (
          <form onSubmit={e => { void handleSubmit(e) }} className="form">
            {/* SKU */}
            <div className="form-row">
              <label className="label">SKU *</label>
              <input
                type="text"
                value={form.sku}
                onChange={e => setForm({ ...form, sku: e.target.value })}
                required
                className="input"
                disabled={!!product}
                placeholder="Código interno del producto"
              />
            </div>

            {/* Nombre */}
            <div className="form-row">
              <label className="label">Nombre *</label>
              <input
                type="text"
                value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })}
                required
                className="input"
                placeholder="Nombre del producto"
              />
            </div>

            {/* Proveedor */}
            <div className="form-row">
              <label className="label">Proveedor *</label>
              <select
                value={form.supplierId}
                onChange={e => setForm({ ...form, supplierId: e.target.value === '' ? '' : Number(e.target.value) })}
                required
                className="input"
              >
                <option value="">— Seleccione un proveedor —</option>
                {suppliersList.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>

            {/* Código Proveedor */}
            <div className="form-row">
              <label className="label">Código Proveedor</label>
              <input
                type="text"
                value={form.supplierCode}
                onChange={e => setForm({ ...form, supplierCode: e.target.value })}
                className="input"
                placeholder="Código de referencia del proveedor"
              />
            </div>

            {/* Código de barras */}
            <div className="form-row">
              <label className="label">Código de barras</label>
              <input
                type="text"
                value={form.barcode}
                onChange={e => setForm({ ...form, barcode: e.target.value })}
                className="input"
                placeholder="EAN-13, Code128, etc."
              />
            </div>

            {/* Costo */}
            <div className="form-row">
              <label className="label">Costo (s/ IVA) *</label>
              <input
                type="number"
                value={form.cost}
                onChange={e => handleCostChange(e.target.value)}
                onBlur={e => { if (e.target.value.trim() === '') handleCostChange('0') }}
                onFocus={e => e.target.select()}
                min="0"
                step="0.01"
                required
                className="input"
              />
            </div>

            {/* IVA */}
            <div className="form-row">
              <label className="label">IVA (%) *</label>
              <select
                value={form.taxRateId}
                onChange={e => handleTaxRateChange(Number(e.target.value))}
                required
                className="input"
              >
                {taxRates.map(t => (
                  <option key={t.id} value={t.id}>{t.name} ({t.percentage}%)</option>
                ))}
              </select>
            </div>

            {/* Ganancia */}
            <div className="form-row">
              <label className="label">Ganancia (%) *</label>
              <input
                type="number"
                value={form.gainPercent}
                onChange={e => handleGainPercentChange(e.target.value)}
                onBlur={e => { if (e.target.value.trim() === '') handleGainPercentChange('0') }}
                onFocus={e => e.target.select()}
                min="0"
                step="0.01"
                required
                className="input"
                placeholder="Ej: 50"
              />
            </div>

            {/* Precio venta */}
            <div className="form-row">
              <label className="label">Precio venta (c/ IVA)</label>
              <input
                type="number"
                value={form.price}
                onChange={e => handlePriceChange(e.target.value)}
                onBlur={e => handlePriceBlur(e.target.value)}
                onFocus={e => e.target.select()}
                min="0"
                step="any"
                className="input"
                title="Editable: al cambiar este valor se recalcula la ganancia (%)"
              />
              <small className="hint">
                {normalizedCost} × (1 + {normalizedGainPercent}%) × (1 + {ivaPct}%) = {currency(normalizedPrice)}
              </small>
            </div>

            {/* Stock mínimo */}
            <div className="form-row">
              <label className="label">Punto de reposición (stock mínimo)</label>
              <input
                type="number"
                value={form.stockMin}
                onChange={e => setForm({ ...form, stockMin: e.target.value })}
                onBlur={e => { if (e.target.value.trim() === '') setForm({ ...form, stockMin: '0' }) }}
                onFocus={e => e.target.select()}
                min="0"
                className="input"
                placeholder="0"
              />
            </div>

            {error && <p className="error">{error}</p>}
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
