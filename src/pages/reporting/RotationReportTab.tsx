import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { reporting } from '../../lib/ipc'
import { localToday, formatDate } from '../../lib/date'
import type { RotationGroup, RotationItem, RotationReport, RotationStatus } from '../../types/ipc'

/** Antes de esta fecha los datos de ventas no son confiables (mismo piso que el backend). */
const MIN_DATE = '2026-06-24'

function daysAgo(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return ymd < MIN_DATE ? MIN_DATE : ymd
}

const SHORTCUTS = [
  { label: '30 días', days: 30 },
  { label: '90 días', days: 90 },
  { label: '180 días', days: 180 },
  { label: '1 año', days: 365 },
]

const STATUS_BADGE: Record<RotationStatus, { cls: string; label: string } | null> = {
  ok: null,
  reponer: { cls: 'badge badge--success', label: '🟢 REPONER' },
  clavo: { cls: 'badge badge--danger', label: '🔴 CLAVO' },
  nuevo: { cls: 'badge badge--info', label: 'NUEVO' },
}

const num = (n: number | null, decimals = 1) =>
  n === null ? '—' : n.toLocaleString('es-AR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
const days = (n: number | null) => (n === null ? '—' : Math.round(n).toLocaleString('es-AR'))
const money = (n: number) =>
  new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(n)

type View = 'supplier' | 'category' | 'items'
type SortKey = 'turns' | 'sold' | 'unitsPerMonth' | 'daysToSell' | 'daysOfStock' | 'currentStock' | 'stockValue' | 'daysWithoutSales' | 'productName'

export default function RotationReportTab() {
  const [dateFrom, setDateFrom] = useState(() => daysAgo(90))
  const [dateTo, setDateTo] = useState(localToday)
  const [report, setReport] = useState<RotationReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const [view, setView] = useState<View>('supplier')
  const [statusFilter, setStatusFilter] = useState<RotationStatus | ''>('')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('turns')
  const [sortDesc, setSortDesc] = useState(true)

  async function load(from = dateFrom, to = dateTo) {
    setLoading(true)
    setError(null)
    setExportMsg(null)
    try {
      setReport(await reporting.rotation({ dateFrom: from, dateTo: to }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al calcular la rotación')
    } finally {
      setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [])

  function applyShortcut(daysBack: number) {
    const from = daysAgo(daysBack)
    const to = localToday()
    setDateFrom(from)
    setDateTo(to)
    void load(from, to)
  }

  async function exportExcel() {
    setExporting(true)
    setError(null)
    setExportMsg(null)
    try {
      const result = await reporting.exportRotation({ dateFrom, dateTo })
      if (result.canceled) return
      if (result.success) setExportMsg(`Exportado (${result.count ?? 0} artículos): ${result.filePath ?? ''}`)
      else setError(result.error ?? 'Error al exportar')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error al exportar')
    } finally {
      setExporting(false)
    }
  }

  function openGroup(g: RotationGroup) {
    if (view === 'supplier') { setSupplierFilter(g.name); setCategoryFilter('') }
    else { setCategoryFilter(g.name); setSupplierFilter('') }
    setStatusFilter('')
    setSearch('')
    setView('items')
  }

  function sortBy(key: SortKey) {
    if (sortKey === key) setSortDesc(!sortDesc)
    else { setSortKey(key); setSortDesc(key !== 'productName') }
  }

  const items = useMemo(() => {
    if (!report) return []
    const q = search.trim().toLowerCase()
    const filtered = report.items.filter(i =>
      (!statusFilter || i.status === statusFilter)
      && (!supplierFilter || i.supplierName === supplierFilter)
      && (!categoryFilter || i.categoryName === categoryFilter)
      && (!q || i.productName.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q))
    )
    // null = sin dato: "días de stock" null es infinito (hay stock y no se vende)
    const value = (i: RotationItem): number | string => {
      if (sortKey === 'productName') return i.productName.toLowerCase()
      const v = i[sortKey]
      if (v === null) return sortKey === 'daysOfStock' || sortKey === 'daysToSell' ? Infinity : -Infinity
      return v
    }
    return [...filtered].sort((a, b) => {
      const va = value(a)
      const vb = value(b)
      const cmp = va < vb ? -1 : va > vb ? 1 : 0
      return sortDesc ? -cmp : cmp
    })
  }, [report, statusFilter, supplierFilter, categoryFilter, search, sortKey, sortDesc])

  const Th = ({ k, children, title }: { k: SortKey; children: ReactNode; title?: string }) => (
    <th className="sortable-th" onClick={() => sortBy(k)} title={title}>
      {children}{sortKey === k ? (sortDesc ? ' ▼' : ' ▲') : ''}
    </th>
  )

  const overall = report?.overall
  const groups = report ? (view === 'supplier' ? report.bySupplier : report.byCategory) : []
  const t = report?.thresholds
  /** Unidades realmente vendidas en el período, llevadas a 30 días */
  const realPerMonth = (unitsSold: number) => (report && report.periodDays > 0 ? (unitsSold / report.periodDays) * 30 : 0)

  return (
    <>
      <div className="filter-bar">
        <label>
          Desde:
          <input type="date" className="input" value={dateFrom} min={MIN_DATE} max={dateTo} onChange={e => setDateFrom(e.target.value)} />
        </label>
        <label>
          Hasta:
          <input type="date" className="input" value={dateTo} min={dateFrom} max={localToday()} onChange={e => setDateTo(e.target.value)} />
        </label>
        <button className="btn btn-secondary" onClick={() => { void load() }} disabled={loading}>Generar</button>
        {SHORTCUTS.map(s => (
          <button key={s.days} className="btn btn-secondary btn-sm" onClick={() => applyShortcut(s.days)} disabled={loading}>
            Últimos {s.label}
          </button>
        ))}
        <button className="btn btn-primary" onClick={() => { void exportExcel() }} disabled={exporting || !report}>
          {exporting ? 'Exportando…' : '📊 Exportar a Excel'}
        </button>
      </div>

      {report && (
        <p className="muted-text">
          Período {formatDate(report.dateFrom)} al {formatDate(report.dateTo)} ({report.periodDays} días).
          Los datos confiables empiezan el {formatDate(MIN_DATE)}. Cuentan las ventas del local, la web y Venta N/Meli,
          descontando cambios y devoluciones. La velocidad se calcula solo sobre los días en que hubo stock.
          Los promedios por grupo se ponderan por valor a costo.
        </p>
      )}

      {loading && <p>Cargando...</p>}
      {error && <p className="error">{error}</p>}
      {exportMsg && <p className="success">{exportMsg}</p>}

      {!loading && report && overall && (
        <>
          <div className="stats-grid">
            <div className="stat-card" title="Unidades vendidas ÷ stock promedio, en el período">
              <div className="stat-value">{num(overall.turns, 2)}</div>
              <div className="stat-label">Veces que rota en el período</div>
            </div>
            <div className="stat-card" title="Cuánto tarda en venderse el stock promedio">
              <div className="stat-value">{days(overall.daysToSell)}</div>
              <div className="stat-label">Días promedio para venderse</div>
            </div>
            <div className="stat-card" title="Con el ritmo de venta del período, cuánto dura el stock actual">
              <div className="stat-value">{days(overall.daysOfStock)}</div>
              <div className="stat-label">Días de stock</div>
            </div>
            <div className="stat-card" title="Unidades realmente vendidas en el período, llevadas a 30 días">
              <div className="stat-value">{num(realPerMonth(overall.unitsSold), 0)}</div>
              <div className="stat-label">Vendidas por mes</div>
              <div className="stat-label" title="Suma de la velocidad de venta de cada artículo, medida solo en los días que tuvo stock: lo que se vendería si nunca faltara nada">
                Sin faltantes serían {num(overall.unitsPerMonth, 0)}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-value" style={{ fontSize: 20, lineHeight: '34px', whiteSpace: 'nowrap' }}>{money(overall.stockValue)}</div>
              <div className="stat-label">Stock a costo</div>
            </div>
            <div className="stat-card" style={{ cursor: 'pointer' }} onClick={() => { setView('items'); setStatusFilter('reponer'); setSupplierFilter(''); setCategoryFilter('') }}>
              <div className="stat-value" style={{ color: 'var(--color-success)' }}>{overall.reponerCount}</div>
              <div className="stat-label">A reponer (≤ {t?.reponerMaxDays} días de stock)</div>
            </div>
            <div className="stat-card" style={{ cursor: 'pointer' }} onClick={() => { setView('items'); setStatusFilter('clavo'); setSupplierFilter(''); setCategoryFilter('') }}>
              <div className="stat-value" style={{ color: 'var(--color-danger)' }}>{overall.clavoCount}</div>
              <div className="stat-label">Clavos · {money(overall.clavoValue)} parados</div>
            </div>
          </div>

          <div className="tab-bar">
            <button className={`tab ${view === 'supplier' ? 'tab--active' : ''}`} onClick={() => setView('supplier')}>Por proveedor</button>
            <button className={`tab ${view === 'category' ? 'tab--active' : ''}`} onClick={() => setView('category')}>Por categoría</button>
            <button className={`tab ${view === 'items' ? 'tab--active' : ''}`} onClick={() => setView('items')}>Por artículo ({report.items.length})</button>
          </div>

          {view !== 'items' && (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th>{view === 'supplier' ? 'Proveedor' : 'Categoría web'}</th>
                    <th>Artículos</th>
                    <th>Veces que rota</th>
                    <th>Días para venderse</th>
                    <th>Días de stock</th>
                    <th title="Unidades vendidas en el período, llevadas a 30 días">Vendidas/mes</th>
                    <th title="Velocidad de venta medida solo en los días con stock: lo que se vendería si nunca faltara nada">Sin faltantes/mes</th>
                    <th>Vendidas</th>
                    <th>Stock a costo</th>
                    <th>Reponer</th>
                    <th>Clavos</th>
                    <th>$ en clavos</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map(g => (
                    <tr key={g.key} style={{ cursor: 'pointer' }} onClick={() => openGroup(g)} title="Ver sus artículos">
                      <td><strong>{g.name}</strong></td>
                      <td>{g.productCount}</td>
                      <td>{num(g.turns, 2)}</td>
                      <td>{days(g.daysToSell)}</td>
                      <td>{days(g.daysOfStock)}</td>
                      <td>{num(realPerMonth(g.unitsSold))}</td>
                      <td>{num(g.unitsPerMonth)}</td>
                      <td>{g.unitsSold}</td>
                      <td>{money(g.stockValue)}</td>
                      <td>{g.reponerCount || ''}</td>
                      <td>{g.clavoCount || ''}</td>
                      <td>{g.clavoValue > 0 ? money(g.clavoValue) : ''}</td>
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 700 }}>
                    <td>{overall.name}</td>
                    <td>{overall.productCount}</td>
                    <td>{num(overall.turns, 2)}</td>
                    <td>{days(overall.daysToSell)}</td>
                    <td>{days(overall.daysOfStock)}</td>
                    <td>{num(realPerMonth(overall.unitsSold))}</td>
                    <td>{num(overall.unitsPerMonth)}</td>
                    <td>{overall.unitsSold}</td>
                    <td>{money(overall.stockValue)}</td>
                    <td>{overall.reponerCount}</td>
                    <td>{overall.clavoCount}</td>
                    <td>{money(overall.clavoValue)}</td>
                  </tr>
                </tbody>
              </table>
              {overall.withoutCostCount > 0 && (
                <p className="hint">{overall.withoutCostCount} artículo(s) sin costo cargado no pesan en los promedios.</p>
              )}
              <p className="hint">Los artículos nuevos (primer ingreso hace menos de {t?.newProductDays} días) no entran en los promedios.</p>
            </div>
          )}

          {view === 'items' && (
            <>
              <div className="filter-bar">
                <input className="input" placeholder="Buscar por nombre o SKU…" value={search} onChange={e => setSearch(e.target.value)} />
                <label>
                  Estado:
                  <select className="input" value={statusFilter} onChange={e => setStatusFilter(e.target.value as RotationStatus | '')}>
                    <option value="">Todos</option>
                    <option value="reponer">Reponer</option>
                    <option value="clavo">Clavos</option>
                    <option value="nuevo">Nuevos</option>
                    <option value="ok">Sin marca</option>
                  </select>
                </label>
                <label>
                  Proveedor:
                  <select className="input" value={supplierFilter} onChange={e => setSupplierFilter(e.target.value)}>
                    <option value="">Todos</option>
                    {report.bySupplier.map(g => <option key={g.key} value={g.name}>{g.name}</option>)}
                  </select>
                </label>
                <label>
                  Categoría:
                  <select className="input" value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
                    <option value="">Todas</option>
                    {report.byCategory.map(g => <option key={g.key} value={g.name}>{g.name}</option>)}
                  </select>
                </label>
                <span className="muted-text" style={{ margin: 0 }}>{items.length} artículo(s)</span>
              </div>

              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Estado</th>
                      <Th k="productName">Producto</Th>
                      <th>Proveedor</th>
                      <Th k="currentStock">Stock</Th>
                      <Th k="sold" title="Vendidas en el período, netas de cambios y devoluciones">Vendidas</Th>
                      <Th k="turns" title="Vendidas ÷ stock promedio">Rota</Th>
                      <Th k="unitsPerMonth" title="Velocidad de venta medida solo en los días con stock">Ritmo/mes con stock</Th>
                      <Th k="daysToSell" title="Cuánto tarda en venderse el stock promedio">Días p/ vender</Th>
                      <Th k="daysOfStock" title="Cuánto dura el stock actual al ritmo de venta del período">Días de stock</Th>
                      <Th k="daysWithoutSales" title="Días desde la última venta (o desde el primer ingreso si nunca se vendió)">Sin vender</Th>
                      <Th k="stockValue">Stock a costo</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map(i => {
                      const badge = STATUS_BADGE[i.status]
                      return (
                        <tr key={i.productId}>
                          <td>{badge && <span className={badge.cls}>{badge.label}</span>}</td>
                          <td>
                            {i.productName}
                            <div className="hint" style={{ margin: 0 }}>{i.sku} · {i.categoryName}</div>
                          </td>
                          <td>{i.supplierName}</td>
                          <td>{i.currentStock}</td>
                          <td>{i.sold}</td>
                          <td>{num(i.turns, 2)}</td>
                          <td>{num(i.unitsPerMonth)}</td>
                          <td>{days(i.daysToSell)}</td>
                          <td>{i.daysOfStock === null ? 'sin ventas' : days(i.daysOfStock)}</td>
                          <td title={i.lastSaleDate ? `Última venta: ${formatDate(i.lastSaleDate)}` : 'Nunca se vendió'}>
                            {i.daysWithoutSales === null ? '—' : `${i.daysWithoutSales} d`}
                          </td>
                          <td>{money(i.stockValue)}</td>
                        </tr>
                      )
                    })}
                    {items.length === 0 && <tr><td colSpan={11} className="empty-row">Sin artículos para el filtro</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="hint">
                🟢 REPONER: el stock alcanza para {t?.reponerMaxDays} días o menos. 🔴 CLAVO: tiene stock y no se vendió en
                {' '}{t?.clavoDaysWithoutSales} días, o el stock dura más de {t?.clavoMaxDaysOfStock} días.
                NUEVO: primer ingreso hace menos de {t?.newProductDays} días.
              </p>
            </>
          )}
        </>
      )}
    </>
  )
}
