// Lo usan la pantalla y el proceso principal (campaign-prices.ts): sin imports del renderer.

/** Igual que WebBannerProductOffer (types/ipc.ts) */
interface WebBannerProductOffer {
  productId: number
  offerPrice: number | null
  pct?: number
  general?: boolean
}

/**
 * Descuentos de los productos de una promoción (Banners web). Cada producto
 * sigue el descuento general del banner (general: true) o tiene uno propio.
 */

/** Precio con descuento, redondeado hacia arriba a centenas (como el resto de los precios).
 *  null si el redondeo se come el descuento (productos muy baratos). */
export function discounted(regular: number, pct: number): number | null {
  const price = Math.ceil(Math.round(regular * (100 - pct)) / 10000) * 100
  return price > 0 && price < regular ? price : null
}

export const isValidPct = (n: number | null): n is number => n !== null && n > 0 && n < 100

type RegularOf = (productId: number) => number | undefined

/** Pone el descuento general a un producto */
export function withGeneral(o: WebBannerProductOffer, general: number, regular: number): WebBannerProductOffer {
  return { productId: o.productId, offerPrice: discounted(regular, general), pct: general, general: true }
}

/** % cargado a mano; si coincide con el general, pasa a seguirlo */
export function withPct(o: WebBannerProductOffer, pct: number | null, general: number | null, regular: number): WebBannerProductOffer {
  if (!isValidPct(pct)) return { productId: o.productId, offerPrice: null }
  if (pct === general) return withGeneral(o, general, regular)
  return { productId: o.productId, offerPrice: discounted(regular, pct), pct }
}

/** Precio cargado a mano; si es el que da el descuento general, pasa a seguirlo */
export function withPrice(o: WebBannerProductOffer, price: number | null, general: number | null, regular: number): WebBannerProductOffer {
  if (price !== null && general !== null && price === discounted(regular, general)) return withGeneral(o, general, regular)
  return { productId: o.productId, offerPrice: price }
}

/** % para mostrar: el cargado o, si se cargó el precio, el que resulta (un decimal) */
export function shownPct(o: WebBannerProductOffer, regular: number): number | null {
  if (o.pct != null) return o.pct
  if (o.offerPrice === null || !(o.offerPrice > 0 && o.offerPrice < regular)) return null
  return Math.round((1 - o.offerPrice / regular) * 1000) / 10
}

/**
 * Cambia el descuento general: lo toman los que seguían el anterior; los que
 * tienen uno propio no se tocan. La primera vez lo toman también los que no
 * tenían descuento.
 */
export function changeGeneral(offers: WebBannerProductOffer[], before: number | null, general: number, regularOf: RegularOf): WebBannerProductOffer[] {
  return offers.map(o => {
    const regular = regularOf(o.productId)
    if (regular === undefined) return o
    return o.general || (before === null && o.offerPrice === null) ? withGeneral(o, general, regular) : o
  })
}

/**
 * Productos de un banner guardado, con el precio de oferta que corresponde al
 * precio normal de hoy: vale el % cargado. Los que tienen el precio puesto a
 * mano no cambian. Los banners guardados antes de que existiera el descuento
 * general no lo tienen: se deduce de los precios.
 */
export function readOffers(offers: WebBannerProductOffer[], regularOf: RegularOf): { offers: WebBannerProductOffer[]; general: number | null } {
  const matches = (o: WebBannerProductOffer, pct: number) => {
    const regular = regularOf(o.productId)
    return regular !== undefined && discounted(regular, pct) === o.offerPrice
  }
  const saved = offers.find(o => o.general)?.pct ?? null
  const isOld = offers.every(o => o.pct === undefined && !o.general)
  const general = saved ?? (isOld ? inferGeneral(offers, matches) : null)
  return {
    general,
    offers: offers.map(o => {
      const regular = regularOf(o.productId)
      if (regular === undefined) return o // ya no está publicado
      if (general !== null && (o.general || (isOld && o.offerPrice !== null && matches(o, general)))) {
        return withGeneral(o, general, regular)
      }
      return o.pct !== undefined ? withPct(o, o.pct, general, regular) : { productId: o.productId, offerPrice: o.offerPrice }
    }),
  }
}

/** El % entero que explica la mayoría de los precios; en empate, uno redondo (5, 10, 15…) */
function inferGeneral(offers: WebBannerProductOffer[], matches: (o: WebBannerProductOffer, pct: number) => boolean): number | null {
  const priced = offers.filter(o => o.offerPrice !== null)
  let best: number | null = null
  let bestScore = 0
  const needed = priced.length / 2
  for (let pct = 1; pct < 100; pct++) {
    const count = priced.filter(o => matches(o, pct)).length
    const score = count === 0 || count < needed ? 0 : count + (pct % 5 === 0 ? 0.5 : 0)
    if (score > bestScore) { best = pct; bestScore = score }
  }
  return best
}
