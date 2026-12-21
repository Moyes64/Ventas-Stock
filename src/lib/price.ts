import type { Product } from '../types/ipc'

/** Precio al que se vende hoy en el mostrador: el de oferta si hay una vigente, si no el de lista. */
export function salePrice(p: Product): number {
  return p.offerPrice ?? p.price
}
