import type { Database } from 'better-sqlite3'
import { localToday } from '../../lib/date'
import type { Product, Category, TaxRate, CreateProductInput, UpdateProductInput } from './types'

interface ProductRow {
  id: number
  sku: string
  barcode: string | null
  name: string
  description: string
  category_id: number | null
  supplier_id: number | null
  supplier_code: string
  price: number
  offer_price: number | null
  cost: number
  tax_rate_id: number
  gain_percent: number
  active: number
  stock_quantity: number
  stock_min: number
  created_at: string
  updated_at: string
}

export class ProductRepository {
  constructor(private readonly db: Database) {}

  private bannerExtras = false

  // Solo las ofertas de un banner con "Vale también en el mostrador" (la tabla la
  // crea web-catalog/banners.ts con el primer banner que la necesita).
  // Misma regla de vigencia que applyOffer() en hostinger/api/db.php, para que el
  // mostrador cobre lo mismo que muestra la web. Solo si baja el precio de lista
  // (la web puede tener un precio propio más alto) y el producto está publicado.
  private select(): string {
    this.bannerExtras ||= Boolean(
      this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_banner_extras'`).get()
    )
    if (!this.bannerExtras) return 'SELECT products.*, NULL AS offer_price FROM products'
    const today = localToday()
    return `SELECT products.*, (
      SELECT wp.offer_price FROM web_products wp
      WHERE wp.product_id = products.id AND wp.visible = 1
        AND wp.offer_price > 0 AND wp.offer_price < products.price
        AND (wp.offer_from IS NULL OR wp.offer_from <= '${today}')
        AND (wp.offer_to IS NULL OR wp.offer_to >= '${today}')
        AND EXISTS (
          SELECT 1 FROM web_banner_extras x JOIN web_banners b ON b.id = x.banner_id
          WHERE x.in_store = 1 AND b.date_from IS wp.offer_from AND b.date_to IS wp.offer_to
            AND ((b.link_type = 'product' AND b.link_product_id = wp.product_id)
              OR EXISTS (SELECT 1 FROM json_each(x.product_offers) j
                          WHERE json_extract(j.value, '$.productId') = wp.product_id
                            AND json_extract(j.value, '$.offerPrice') = wp.offer_price)))
      LIMIT 1) AS offer_price
      FROM products`
  }

  findById(id: number): Product | undefined {
    const row = this.db
      .prepare(`${this.select()} WHERE id = ?`)
      .get(id) as ProductRow | undefined
    return row ? this.mapRow(row) : undefined
  }

  findByBarcode(barcode: string): Product | undefined {
    const stmt = this.db.prepare(`${this.select()} WHERE barcode = ? AND active = 1`)
    const row = stmt.get(barcode) as ProductRow | undefined
    if (row) return this.mapRow(row)

    // Algunos lectores/proveedores entregan el código UPC-A de 12 dígitos, mientras
    // que otros lo cargan como EAN-13 con un cero agregado adelante (o viceversa).
    // Probamos la forma alternativa antes de dar el producto por no encontrado.
    const altBarcode = /^\d{12}$/.test(barcode)
      ? `0${barcode}`
      : /^0\d{12}$/.test(barcode)
        ? barcode.slice(1)
        : null
    if (!altBarcode) return undefined

    const altRow = stmt.get(altBarcode) as ProductRow | undefined
    return altRow ? this.mapRow(altRow) : undefined
  }

  findBySku(sku: string): Product | undefined {
    const row = this.db
      .prepare(`${this.select()} WHERE sku = ?`)
      .get(sku) as ProductRow | undefined
    return row ? this.mapRow(row) : undefined
  }

  search(query: string, activeOnly = true): Product[] {
    const like = `%${query}%`
    const activeClause = activeOnly ? 'AND active = 1' : ''
    const rows = this.db
      .prepare(
        `${this.select()}
         WHERE (name LIKE ? OR sku LIKE ? OR barcode LIKE ?) ${activeClause}
         ORDER BY name ASC
         LIMIT 100`
      )
      .all(like, like, like) as ProductRow[]
    return rows.map(r => this.mapRow(r))
  }

  list(activeOnly = true): Product[] {
    const activeClause = activeOnly ? 'WHERE active = 1' : ''
    const rows = this.db
      .prepare(`${this.select()} ${activeClause} ORDER BY name ASC`)
      .all() as ProductRow[]
    return rows.map(r => this.mapRow(r))
  }

  listLowStock(): Product[] {
    const rows = this.db
      .prepare(
        `${this.select()}
         WHERE active = 1 AND stock_quantity <= stock_min AND stock_min > 0
         ORDER BY stock_quantity ASC`
      )
      .all() as ProductRow[]
    return rows.map(r => this.mapRow(r))
  }

  create(data: CreateProductInput): number {
    const result = this.db
      .prepare(
        `INSERT INTO products
           (sku, barcode, name, description, category_id, supplier_id, supplier_code,
            price, cost, tax_rate_id, gain_percent, stock_min)
         VALUES
           (@sku, @barcode, @name, @description, @categoryId, @supplierId, @supplierCode,
            @price, @cost, @taxRateId, @gainPercent, @stockMin)`
      )
      .run({
        sku: data.sku,
        barcode: data.barcode ?? null,
        name: data.name,
        description: data.description ?? '',
        categoryId: data.categoryId ?? null,
        supplierId: data.supplierId ?? null,
        supplierCode: data.supplierCode ?? '',
        price: data.price,
        cost: data.cost,
        taxRateId: data.taxRateId,
        gainPercent: data.gainPercent ?? 0,
        stockMin: data.stockMin ?? 0,
      })
    return result.lastInsertRowid as number
  }

  update(id: number, data: UpdateProductInput): void {
    const fields: string[] = ["updated_at = datetime('now')"]
    const params: Record<string, unknown> = { id }

    if (data.sku !== undefined) { fields.push('sku = @sku'); params.sku = data.sku }
    if (data.barcode !== undefined) { fields.push('barcode = @barcode'); params.barcode = data.barcode }
    if (data.name !== undefined) { fields.push('name = @name'); params.name = data.name }
    if (data.description !== undefined) { fields.push('description = @description'); params.description = data.description }
    if (data.categoryId !== undefined) { fields.push('category_id = @categoryId'); params.categoryId = data.categoryId }
    if (data.supplierId !== undefined) { fields.push('supplier_id = @supplierId'); params.supplierId = data.supplierId }
    if (data.supplierCode !== undefined) { fields.push('supplier_code = @supplierCode'); params.supplierCode = data.supplierCode }
    if (data.price !== undefined) { fields.push('price = @price'); params.price = data.price }
    if (data.cost !== undefined) { fields.push('cost = @cost'); params.cost = data.cost }
    if (data.taxRateId !== undefined) { fields.push('tax_rate_id = @taxRateId'); params.taxRateId = data.taxRateId }
    if (data.gainPercent !== undefined) { fields.push('gain_percent = @gainPercent'); params.gainPercent = data.gainPercent }
    if (data.active !== undefined) { fields.push('active = @active'); params.active = data.active ? 1 : 0 }
    if (data.stockMin !== undefined) { fields.push('stock_min = @stockMin'); params.stockMin = data.stockMin }
    if (data.stockQuantity !== undefined) { fields.push('stock_quantity = @stockQuantity'); params.stockQuantity = data.stockQuantity }

    this.db.prepare(`UPDATE products SET ${fields.join(', ')} WHERE id = @id`).run(params)
  }

  delete(id: number): void {
    this.db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id)
  }

  // Tablas que referencian products.id — un producto solo se puede eliminar
  // de verdad (no solo desactivar) si no aparece en ninguna de estas, para
  // no perder historial de ventas/stock/remitos/etc.
  private static readonly REFERENCING_TABLES = [
    'stock_movements', 'sale_items', 'remito_product_mappings',
    'web_products', 'web_product_images', 'exchanges', 'stock_count_items',
  ] as const

  hasHistory(id: number): boolean {
    return ProductRepository.REFERENCING_TABLES.some(table => {
      const row = this.db
        .prepare(`SELECT 1 FROM ${table} WHERE product_id = ? LIMIT 1`)
        .get(id)
      return row !== undefined
    })
  }

  hardDelete(id: number): void {
    this.db.prepare('DELETE FROM products WHERE id = ?').run(id)
  }

  getTaxRates(): TaxRate[] {
    return this.db.prepare('SELECT * FROM tax_rates ORDER BY percentage ASC').all() as TaxRate[]
  }

  getCategories(): Category[] {
    return this.db
      .prepare('SELECT * FROM categories ORDER BY name ASC')
      .all() as Category[]
  }

  private mapRow(row: ProductRow): Product {
    return {
      id: row.id,
      sku: row.sku,
      barcode: row.barcode,
      name: row.name,
      description: row.description,
      categoryId: row.category_id,
      supplierId: row.supplier_id,
      supplierCode: row.supplier_code,
      price: row.price,
      offerPrice: row.offer_price,
      cost: row.cost,
      taxRateId: row.tax_rate_id,
      gainPercent: row.gain_percent,
      active: row.active === 1,
      stockQuantity: row.stock_quantity,
      stockMin: row.stock_min,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }
}
