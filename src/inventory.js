// EL INVENTARIO es del jugador: vive en SU almacén (@dotrino/store, hilo `gridgame.inventory`),
// que se sincroniza cifrado entre sus aparatos. Nadie más lo hostea, como su mundo.
//
// Lo que entra de fuera trae su prueba. Un regalo de un directo llega con el RECIBO que firmó
// la cuenta del que transmite (su agente `dotrino-tiktok-live`): «el perfil `to` me mandó
// `gift` en mi directo». No es cosa de Dotrino: cualquier streamer levanta su agente y firma
// los suyos; el objeto dice de qué cuenta viene. El recibo se guarda con el objeto, así que
// cualquiera puede comprobarlo después sin preguntarle a nadie.

import { verifySignedFor } from '@dotrino/identity/assertion'

export const INVENTORY_THREAD = 'gridgame.inventory'
// La misma que firma el agente (dotrino-tiktok-live/src/protocol.js).
export const GIFT_AUD = 'dotrino-live-gift'

/**
 * @typedef {{ data: any, signature: string, publickey: string, chain: any[] }} GiftReceipt
 * @typedef {{ id: string, kind: 'live_gift', name: string, count: number, streamer: string, from: string, receipt: GiftReceipt, ts: number }} InventoryItem
 */

/**
 * ¿Es un recibo de regalo válido PARA MÍ? Devuelve el objeto que da, con `from` = la cuenta que
 * lo firmó (la del streamer).
 * @param {any} receipt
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
    item: { id: d.id, kind: 'live_gift', name: g.name.slice(0, 40), count: Math.min(g.count, 10000), streamer: String(d.streamer || '').slice(0, 40), from: r.profileId, receipt, ts: Number(d.iat) || Date.now() }
  }
}

/**
 * REGLA DEL CRAFTEO (dueño, 2026-12-16): solo se juntan objetos del MISMO streamer, o sea
 * firmados por la misma cuenta. Lo crafteado hereda esa firma y guarda de qué recibos salió.
 * @param {InventoryItem[]} items
 * @returns {{ ok: true, from: string } | { ok: false, reason: 'empty' | 'mixed-streamers' }}
 */
export function canCraftTogether (items) {
  if (!items.length) return { ok: false, reason: 'empty' }
  const from = items[0].from
  if (!items.every((i) => i.from === from)) return { ok: false, reason: 'mixed-streamers' }
  return { ok: true, from }
}

export class Inventory {
  /** @param {Pick<import('@dotrino/store').Store, 'listThread' | 'appendMessage'>} store */
  constructor (store) {
    this.store = store
    /** @type {InventoryItem[]} */
    this.items = []
  }

  /** @returns {Promise<InventoryItem[]>} */
  async load () {
    const entries = await this.store.listThread(INVENTORY_THREAD, {})
    this.items = (entries || []).map((e) => e.item).filter(Boolean)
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
}
