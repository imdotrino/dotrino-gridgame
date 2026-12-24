// LO CRAFTEADO TRAE SU PRUEBA. Un objeto hecho con regalos (src/craft.js) lleva su marca
// (`payload.gift`: streamer, receta, ids de los recibos), pero la marca sola la puede escribir
// cualquiera. Quien lo ve se la pide a su creador, y el creador contesta con:
//
//   · `claim`: su cuenta firma «el objeto `obj` salió de estos recibos con esta receta»
//     (`signedFor`, aud `gridgame-crafted`), con el aparato que creó el objeto;
//   · los recibos firmados por el streamer, con las cadenas de selladores una sola vez
//     (los recibos de un mismo agente llevan la misma, y cada una pesa decenas de KB).
//
// Y quien lo ve comprueba: la firma es del aparato creador, cada recibo es PARA esa cuenta
// y lo firmó la cuenta del streamer de la marca, los ids cuadran, y suman al menos lo que
// cuesta la receta, que tiene que ser la del objeto. Lo que no se comprueba desde fuera es
// que un recibo no se gastara dos veces: el libro de gastos vive en el almacén del jugador.

import { recipeOf, valueOf } from '../craft.js'
import { GIFT_AUD } from '../inventory.js'

export const CRAFTED_AUD = 'gridgame-crafted'
export const PROOF_REQ = 'gift_proof_req'
export const PROOF = 'gift_proof'

/**
 * @typedef {import('../inventory.js').GiftReceipt} GiftReceipt
 * @typedef {import('../inventory.js').GiftReceiptData} GiftReceiptData
 * @typedef {{ claim: { body: Record<string, unknown>, signature: string, publickey: string, chain: unknown[] }, chains: unknown[][], receipts: { data: GiftReceiptData, signature: string, publickey: string, chain: number }[] }} GiftProof
 */

/**
 * La prueba de un objeto mío. `receipts`: los recibos completos, en el orden de la marca.
 * @param {import('../types').WorldObject} obj
 * @param {GiftReceipt[]} receipts
 * @param {(fields: object) => Promise<GiftProof['claim']>} sign  firma con mi cuenta (aud CRAFTED_AUD)
 * @returns {Promise<GiftProof>}
 */
export async function makeGiftProof (obj, receipts, sign) {
  const gift = obj.payload?.gift
  if (!gift || !Array.isArray(gift.receipts)) throw Object.assign(new Error('makeGiftProof: object has no gift mark'), { code: 'no-gift' })
  const claim = await sign({ obj: obj.id, recipe: gift.recipe, receipts: gift.receipts })
  /** @type {string[]} */
  const seen = []
  /** @type {unknown[][]} */
  const chains = []
  const out = receipts.map((r) => {
    const key = JSON.stringify(r.chain || [])
    let i = seen.indexOf(key)
    if (i < 0) { i = seen.length; seen.push(key); chains.push(r.chain || []) }
    return { data: r.data, signature: r.signature, publickey: r.publickey, chain: i }
  })
  return { claim, chains, receipts: out }
}

/**
 * ¿Vale la prueba de este objeto? `verifySignedFor` y `samePubkey` se inyectan (los da
 * @dotrino/identity/assertion y @dotrino/proxy-client), para probarlo sin red.
 * @param {import('../types').WorldObject} obj
 * @param {unknown} received  lo que contestó su creador: llega de la red, se comprueba aquí
 * @param {{ verifySignedFor: typeof import('@dotrino/identity/assertion').verifySignedFor, samePubkey: typeof import('@dotrino/proxy-client').samePubkey }} deps
 * @returns {Promise<{ ok: true, profileId: string } | { ok: false, reason: string }>}
 */
export async function checkGiftProof (obj, received, { verifySignedFor, samePubkey }) {
  const gift = obj?.payload?.gift
  if (!gift || typeof gift.from !== 'string' || !Array.isArray(gift.receipts) || !gift.receipts.length) return { ok: false, reason: 'no-gift-mark' }
  const recipe = recipeOf(gift.recipe)
  if (!recipe) return { ok: false, reason: 'unknown-recipe' }
  if (!recipeFits(recipe, obj)) return { ok: false, reason: 'recipe-does-not-fit' }
  const proof = /** @type {Partial<GiftProof> | null | undefined} */ (received)
  if (!proof || typeof proof !== 'object' || !proof.claim || !Array.isArray(proof.receipts) || !Array.isArray(proof.chains)) return { ok: false, reason: 'shape' }

  const c = proof.claim
  if (!samePubkey(c.publickey, obj.creator)) return { ok: false, reason: 'claim-not-from-creator' }
  const b = c.body || {}
  if (b.obj !== obj.id || b.recipe !== gift.recipe || !sameIds(b.receipts, gift.receipts)) return { ok: false, reason: 'claim-does-not-match' }
  const cv = await verifySignedFor({ data: b, signature: c.signature, publickey: c.publickey, chain: c.chain, audience: CRAFTED_AUD })
  if (!cv.ok || !cv.profileId) return { ok: false, reason: 'claim:' + (cv.reason || 'no-profile') }
  const owner = cv.profileId

  if (proof.receipts.length !== gift.receipts.length) return { ok: false, reason: 'receipts-count' }
  let total = 0
  for (let i = 0; i < proof.receipts.length; i++) {
    const r = proof.receipts[i]
    const d = r?.data
    if (!d || d.v !== 1 || d.id !== gift.receipts[i]) return { ok: false, reason: 'receipt-id' }
    if (d.to !== owner) return { ok: false, reason: 'receipt-not-for-owner' }
    const g = d.gift
    if (!g || !Number.isInteger(g.count) || g.count < 1) return { ok: false, reason: 'receipt-shape' }
    const chain = proof.chains[r.chain]
    if (!Array.isArray(chain)) return { ok: false, reason: 'receipt-chain' }
    const rv = await verifySignedFor({ data: d, signature: r.signature, publickey: r.publickey, chain, audience: GIFT_AUD })
    if (!rv.ok) return { ok: false, reason: 'receipt:' + rv.reason }
    if (rv.profileId !== gift.from) return { ok: false, reason: 'receipt-not-from-streamer' }
    total += valueOf({ diamonds: g.diamonds, count: g.count })
  }
  if (total < recipe.cost) return { ok: false, reason: 'not-enough' }
  return { ok: true, profileId: owner }
}

/**
 * La receta tiene que ser la de lo que se ve: un muro no puede decir que es un jefe.
 * @param {import('../craft.js').Recipe} recipe @param {import('../types').WorldObject} obj
 */
function recipeFits (recipe, obj) {
  if (recipe.group === 'build') return obj.type === 'prop' && obj.payload?.kind === recipe.kind
  if (recipe.group === 'monster') return obj.type === 'enemy' && obj.payload?.role === recipe.role
  return false
}

/** @param {unknown} a @param {string[]} b */
function sameIds (a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i])
}
