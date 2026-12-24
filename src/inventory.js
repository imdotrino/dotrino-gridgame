// EL INVENTARIO es del jugador: vive en SU almacén (@dotrino/store, hilo `gridgame.inventory`),
// que se sincroniza cifrado entre sus aparatos. Nadie más lo hostea, como su mundo.
//
// Lo que entra de fuera trae su prueba. Un regalo de un directo llega con el RECIBO que firmó
// la cuenta del que transmite (su agente `dotrino-tiktok-live`): «el perfil `to` me mandó
// `gift` en mi directo». No es cosa de Dotrino: cualquier streamer levanta su agente y firma
// los suyos; el objeto dice de qué cuenta viene. El recibo se guarda con el objeto, así que
// cualquiera puede comprobarlo después sin preguntarle a nadie.

import { verifySignedFor } from '@dotrino/identity/assertion'
import { valueOf, planPayment, canCraftTogether, recipeOf } from './craft.js'

export { canCraftTogether }

export const INVENTORY_THREAD = 'gridgame.inventory'
// La misma que firma el agente (dotrino-tiktok-live/src/protocol.js).
export const GIFT_AUD = 'dotrino-live-gift'

/**
 * Lo que firma el agente, y el recibo entero (con la firma y la cadena de selladores).
 * @typedef {{ v: number, id: string, to: string, streamer?: string, gift: { name: string, count: number, diamonds?: number }, aud?: string, iat?: number }} GiftReceiptData
 * @typedef {{ data: GiftReceiptData, signature: string, publickey: string, chain: unknown[] }} GiftReceipt
 * @typedef {{ id: string, kind: 'live_gift', name: string, count: number, diamonds: number, streamer: string, from: string, receipt: GiftReceipt, ts: number }} InventoryItem
 * @typedef {{ id: string, recipe: string, power_cap: number, gift: import('./craft.js').GiftMark, ts: number }} Weapon
 */

/**
 * ¿Es un recibo de regalo válido PARA MÍ? Devuelve el objeto que da, con `from` = la cuenta que
 * lo firmó (la del streamer).
 * @param {GiftReceipt | null | undefined} receipt  llega de la red: se comprueba campo a campo
 * @param {{ myProfile: string, signer?: string }} o   `signer`: si se sabe, el aparato que lo mandó
 * @returns {Promise<{ ok: true, item: InventoryItem } | { ok: false, reason: string }>}
 */
export async function verifyGiftReceipt (receipt, { myProfile, signer }) {
  const d = receipt?.data
  if (!d || typeof d !== 'object' || d.v !== 1 || typeof d.id !== 'string' || !d.id) return { ok: false, reason: 'shape' }
  if (d.to !== myProfile) return { ok: false, reason: 'not-for-me' }
  if (signer && receipt.publickey !== signer) return { ok: false, reason: 'signer-is-not-sender' }
  const g = d.gift
  if (!g || typeof g.name !== 'string' || !Number.isInteger(g.count) || g.count < 1) return { ok: false, reason: 'shape' }
  const r = await verifySignedFor({ data: d, signature: receipt.signature, publickey: receipt.publickey, chain: receipt.chain, audience: GIFT_AUD })
  if (!r.ok || !r.profileId) return { ok: false, reason: r.reason || 'no-profile' }
  return {
    ok: true,
    item: { id: d.id, kind: 'live_gift', name: g.name.slice(0, 40), count: Math.min(g.count, 10000), diamonds: Math.max(0, Math.min(100000, Number(g.diamonds) || 0)), streamer: String(d.streamer || '').slice(0, 40), from: r.profileId, receipt, ts: Number(d.iat) || Date.now() }
  }
}

/**
 * El inventario es un libro: cada entrada del hilo es un regalo que entró (`item`), un gasto
 * (`spend`: cuánto material salió de qué regalo) o un arma hecha (`weapon`). Solo se añade;
 * lo que hay se saca de sumar.
 */
export class Inventory {
  /** @param {Pick<import('@dotrino/store').Store, 'listThread' | 'appendMessage'>} store */
  constructor (store) {
    this.store = store
    /** @type {InventoryItem[]} */
    this.items = []
    /** @type {Map<string, number>} regalo → material gastado */
    this.spent = new Map()
    /** @type {Weapon[]} */
    this.weapons = []
  }

  /** @returns {Promise<InventoryItem[]>} */
  async load () {
    const entries = (await this.store.listThread(INVENTORY_THREAD, {})) || []
    this.items = []
    this.spent = new Map()
    this.weapons = []
    for (const e of entries) {
      if (e.item) this.items.push(e.item)
      else if (Array.isArray(e.spend)) for (const t of e.spend) this.spent.set(t.id, (this.spent.get(t.id) || 0) + t.amount)
      if (e.weapon) this.weapons.push(e.weapon)
    }
    return this.items
  }

  /**
   * Añade lo que trae un recibo. El mismo recibo dos veces es una sola vez.
   * @param {InventoryItem} item
   * @returns {Promise<boolean>} si entró
   */
  async add (item) {
    if (this.items.some((i) => i.id === item.id)) return false
    await this.store.appendMessage(INVENTORY_THREAD, { id: item.id, ts: item.ts, item })
    this.items = [...this.items, item]
    return true
  }

  /** El material que queda, por streamer (cuenta firmante). */
  balances () {
    /** @type {Map<string, { from: string, streamer: string, left: number }>} */
    const out = new Map()
    for (const i of this.items) {
      const b = out.get(i.from) || { from: i.from, streamer: i.streamer, left: 0 }
      b.left += valueOf(i) - (this.spent.get(i.id) || 0)
      out.set(i.from, b)
    }
    return [...out.values()]
  }

  /**
   * Paga una receta con material de UN streamer y anota el gasto. Devuelve la marca que lleva
   * lo crafteado: de qué cuenta y de qué recibos salió.
   * @param {string} recipeId @param {string} from
   * @returns {Promise<{ ok: true, gift: import('./craft.js').GiftMark, weapon: Weapon | null } | { ok: false, reason: string }>}
   */
  async craft (recipeId, from) {
    const r = recipeOf(recipeId)
    if (!r) return { ok: false, reason: 'unknown-recipe' }
    const materials = this.items.map((i) => ({ id: i.id, from: i.from, ts: i.ts, value: valueOf(i), spent: this.spent.get(i.id) || 0 }))
    const plan = planPayment(materials, from, r.cost)
    if (!plan.ok) return plan
    const used = this.items.filter((i) => plan.take.some((t) => t.id === i.id))
    const same = canCraftTogether(used)
    if (!same.ok) return same
    const gift = { from, streamer: used[0].streamer, recipe: r.id, receipts: used.map((i) => i.id) }
    const ts = Date.now()
    const weapon = r.group === 'weapon' ? { id: `w:${ts.toString(36)}:${Math.random().toString(36).slice(2, 6)}`, recipe: r.id, power_cap: r.power_cap || 0, gift, ts } : null
    await this.store.appendMessage(INVENTORY_THREAD, { id: `spend:${ts}:${Math.random().toString(36).slice(2, 6)}`, ts, spend: plan.take, recipe: r.id, ...(weapon ? { weapon } : {}) })
    for (const t of plan.take) this.spent.set(t.id, (this.spent.get(t.id) || 0) + t.amount)
    if (weapon) this.weapons = [...this.weapons, weapon]
    return { ok: true, gift, weapon }
  }

  /** La mejor arma (la de más `power_cap`), o null. */
  bestWeapon () {
    return this.weapons.reduce((/** @type {Weapon | null} */ best, w) => (!best || w.power_cap > best.power_cap ? w : best), null)
  }
}
