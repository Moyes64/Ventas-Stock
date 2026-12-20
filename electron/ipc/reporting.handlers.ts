import { ipcMain, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import * as XLSX from 'xlsx'
import type { Database } from 'better-sqlite3'
import { ReportingService } from '../modules/reporting/service'
import type { ReportFilters, RotationGroup, RotationStatus } from '../modules/reporting/types'
import { computeRotation } from '../modules/reporting/rotation'

export function registerReportingHandlers(db: Database): void {
  const reportingService = new ReportingService(db)

  ipcMain.handle('reporting:salesByDateRange', (_event, filters: ReportFilters) => {
    return reportingService.salesByDateRange(filters)
  })

  ipcMain.handle('reporting:exchangeDifferences', (_event, filters: ReportFilters) => {
    return reportingService.exchangeDifferences(filters)
  })

  ipcMain.handle('reporting:topProducts', (_event, filters: ReportFilters) => {
    return reportingService.topProductsByRevenue(filters)
  })

  ipcMain.handle('reporting:lowStock', () => {
    return reportingService.lowStockProducts()
  })

  ipcMain.handle('reporting:stockMovements', (_event, filters: ReportFilters) => {
    return reportingService.stockMovements(filters)
  })

  ipcMain.handle('reporting:dailySummary', (_event, filters: ReportFilters) => {
    return reportingService.dailySummary(filters)
  })

  ipcMain.handle('reporting:rankingPorCantidad', (_event, filters: ReportFilters) => {
    return reportingService.rankingPorCantidad(filters)
  })

  ipcMain.handle('reporting:rankingPorGanancia', (_event, filters: ReportFilters) => {
    return reportingService.rankingPorGanancia(filters)
  })

  // Productos vendidos en el período (todos, no solo el top 10) exportados a
  // .xlsx (por defecto) o .csv, según la extensión elegida en el diálogo.
  ipcMain.handle('reporting:exportProductsReport', async (_event, filters: ReportFilters) => {
    try {
      const items = reportingService.productSalesSummary(filters)
      if (items.length === 0) {
        return { success: false, error: 'No hay ventas de productos en el período seleccionado.' }
      }

      const ddmmyyyy = (iso?: string) => iso ? iso.split('-').reverse().join('-') : ''
      const baseName = `Productos_vendidos_${ddmmyyyy(filters.dateFrom)}_al_${ddmmyyyy(filters.dateTo)}`
        .replace(/[\\/:*?"<>|]/g, '')
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: 'Exportar productos vendidos a Excel',
        defaultPath: `${baseName}.xlsx`,
        filters: [
          { name: 'Excel', extensions: ['xlsx'] },
          { name: 'CSV (Excel)', extensions: ['csv'] },
        ],
      })
      if (canceled || !filePath) return { success: false, canceled: true }

      const headers = ['#', 'SKU', 'Código de barras', 'Producto', 'Unidades', 'Total vendido', 'Ganancia neta']

      if (path.extname(filePath).toLowerCase() === '.csv') {
        // Formato regional AR: separador ';' y coma decimal, con BOM para que
        // Excel lo abra como UTF-8 (acentos).
        const num = (n: number) => n.toFixed(2).replace('.', ',')
        const cell = (v: string) => /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
        const lines = [headers, ...items.map((i, idx) => [
          String(idx + 1),
          i.sku,
          i.barcode ?? '',
          i.productName,
          String(i.quantity),
          num(i.revenue),
          num(i.profit),
        ])].map(r => r.map(cell).join(';'))
        fs.writeFileSync(filePath, String.fromCharCode(0xfeff) + lines.join('\r\n'), 'utf-8')
      } else {
        const rows = items.map((i, idx) => [
          idx + 1,
          i.sku,
          i.barcode ?? '',
          i.productName,
          i.quantity,
          i.revenue,
          i.profit,
        ])
        const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows])
        sheet['!cols'] = [{ wch: 5 }, { wch: 14 }, { wch: 16 }, { wch: 45 }, { wch: 10 }, { wch: 16 }, { wch: 16 }]
        // Formato numérico para total vendido / ganancia (columnas F-G)
        for (let r = 1; r <= rows.length; r++) {
          for (const c of [5, 6]) {
            const ref = XLSX.utils.encode_cell({ r, c })
            if (sheet[ref]) sheet[ref].z = '#,##0.00'
          }
        }
        const book = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(book, sheet, 'Productos vendidos')
        fs.writeFileSync(filePath, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
      }

      return { success: true, count: items.length, filePath }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('reporting:rotation', (_event, filters: ReportFilters) => {
    return computeRotation(db, filters?.dateFrom, filters?.dateTo)
  })

  // Rotación a Excel: hoja por artículo + hojas de promedios por proveedor y categoría
  ipcMain.handle('reporting:exportRotation', async (_event, filters: ReportFilters) => {
    try {
      const report = computeRotation(db, filters?.dateFrom, filters?.dateTo)
      if (report.items.length === 0) return { success: false, error: 'No hay artículos con stock o ventas en el período.' }

      const ddmmyyyy = (iso: string) => iso.split('-').reverse().join('-')
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: 'Exportar rotación de artículos a Excel',
        defaultPath: `Rotacion_${ddmmyyyy(report.dateFrom)}_al_${ddmmyyyy(report.dateTo)}.xlsx`,
        filters: [{ name: 'Excel', extensions: ['xlsx'] }],
      })
      if (canceled || !filePath) return { success: false, canceled: true }

      const round = (n: number | null, d = 1) => (n === null ? '' : Math.round(n * 10 ** d) / 10 ** d)
      const STATUS: Record<RotationStatus, string> = { ok: '', reponer: 'REPONER', clavo: 'CLAVO', nuevo: 'NUEVO' }

      const itemHeaders = ['Estado', 'SKU', 'Producto', 'Proveedor', 'Categoría', 'Stock actual', 'Costo unit.',
        'Valor stock a costo', 'Vendidas en el período', 'Días con stock', 'Stock promedio', 'Veces que rota',
        'Ritmo/mes con stock', 'Días para venderse', 'Días de stock', 'Última venta', 'Días sin ventas']
      const itemRows = report.items.map(i => [
        STATUS[i.status], i.sku, i.productName, i.supplierName, i.categoryName, i.currentStock, i.unitCost,
        Math.round(i.stockValue * 100) / 100, i.sold, i.daysAvailable, round(i.avgStock), round(i.turns, 2),
        round(i.unitsPerMonth), round(i.daysToSell, 0),
        i.daysOfStock === null ? 'sin ventas' : round(i.daysOfStock, 0),
        i.lastSaleDate ? ddmmyyyy(i.lastSaleDate).replace(/-/g, '/') : '', i.daysWithoutSales ?? '',
      ])
      const itemSheet = XLSX.utils.aoa_to_sheet([itemHeaders, ...itemRows])
      itemSheet['!cols'] = [10, 14, 42, 24, 24, 8, 12, 14, 10, 8, 9, 9, 9, 9, 9, 11, 9].map(wch => ({ wch }))
      for (let r = 1; r <= itemRows.length; r++) {
        for (const c of [6, 7]) {
          const ref = XLSX.utils.encode_cell({ r, c })
          if (itemSheet[ref]) itemSheet[ref].z = '#,##0.00'
        }
      }

      const groupSheet = (groups: RotationGroup[], label: string) => {
        const headers = [label, 'Artículos', 'Veces que rota', 'Días para venderse', 'Días de stock',
          'Vendidas por mes', 'Sin faltantes por mes', 'Vendidas', 'Valor stock a costo', 'A reponer', 'Clavos', 'Valor en clavos']
        const rows = [...groups, report.overall].map(g => [
          g.name, g.productCount, round(g.turns, 2), round(g.daysToSell, 0), round(g.daysOfStock, 0),
          round((g.unitsSold / report.periodDays) * 30), round(g.unitsPerMonth), g.unitsSold, Math.round(g.stockValue), g.reponerCount, g.clavoCount, Math.round(g.clavoValue),
        ])
        const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows])
        sheet['!cols'] = [32, 9, 10, 10, 10, 10, 10, 9, 16, 9, 8, 16].map(wch => ({ wch }))
        for (let r = 1; r <= rows.length; r++) {
          for (const c of [8, 11]) {
            const ref = XLSX.utils.encode_cell({ r, c })
            if (sheet[ref]) sheet[ref].z = '#,##0'
          }
        }
        return sheet
      }

      const book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, itemSheet, 'Por artículo')
      XLSX.utils.book_append_sheet(book, groupSheet(report.bySupplier, 'Proveedor'), 'Por proveedor')
      XLSX.utils.book_append_sheet(book, groupSheet(report.byCategory, 'Categoría'), 'Por categoría')
      fs.writeFileSync(filePath, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
      return { success: true, count: report.items.length, filePath }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('reporting:purchasesBySupplier', (_event, filters: ReportFilters) => {
    return reportingService.purchasesBySupplier(filters)
  })

  ipcMain.handle(
    'reporting:incompleteEntries',
    (_event, filters: { dateFrom?: string; dateTo?: string }) => {
      return reportingService.incompleteEntries(filters)
    }
  )
}
