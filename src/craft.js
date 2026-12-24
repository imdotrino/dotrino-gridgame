// EL CRAFTEO CON REGALOS (dueño, 2026-12-16): lo que regalaste en un directo es material, y con
// él se hacen tres cosas: lo que se pone en el mapa (muros, decoración), monstruos y armas.
//
// - El material es lo que vale el regalo en TikTok: diamantes × cantidad (una Rosa = 1). Cada
//   regalo del inventario se va gastando (`spent`), no hace falta gastarlo entero.
// - **Solo se junta material del MISMO streamer** (`canCraftTogether`): la receta se paga con los
//   regalos firmados por una sola cuenta, y lo crafteado lleva esa firma y los recibos de los
//   que salió (`gift`).

/**
 * @typedef {'build' | 'monster' | 'weapon'} RecipeGroup
 * @typedef {{ id: string, group: RecipeGroup, cost: number, kind: string, solid?: boolean, role?: import('./types').MonsterRole, power_cap?: number }} Recipe
 * @typedef {{ from: string, streamer: string, recipe: string, receipts: string[] }} GiftMark
 */

/** @type {Recipe[]} */
export const RECIPES = [
  // Para el mapa: usan los dibujos que ya hay (src/render/tiles.js).
  { id: 'wall', group: 'build', cost: 1, kind: 'rock_pile_gray', solid: true },
  { id: 'flowers', group: 'build', cost: 1, kind: 'flowers_orange', solid: false },
  { id: 'mushroom', group: 'build', cost: 1, kind: 'mushroom_brown', solid: false },
  { id: 'bush', group: 'build', cost: 2, kind: 'bush_green', solid: true },
  { id: 'tree', group: 'build', cost: 5, kind: 'tree_green', solid: true },
  // Que interactúan con el mapa: dos teletransportadores tuyos se enlazan solos (el nuevo con el
  // último que quedó suelto); quien pisa uno, sea quien sea, sale por el otro.
  { id: 'teleporter', group: 'build', cost: 10, kind: 'teleporter', solid: false },
  // Monstruos: los hosteas tú, como los que salen solos, pero con la firma del streamer.
  { id: 'minion', group: 'monster', cost: 5, kind: 'slime', role: 'minion' },
  { id: 'leader', group: 'monster', cost: 20, kind: 'slime', role: 'leader' },
  { id: 'boss', group: 'monster', cost: 100, kind: 'slime', role: 'boss' },
  // Armas: se quedan en el inventario; pegas con la mejor (src/world/power.js).
  { id: 'sword', group: 'weapon', cost: 10, kind: 'sword', power_cap: 0.3 },
  { id: 'fine_sword', group: 'weapon', cost: 50, kind: 'sword', power_cap: 0.6 },
  { id: 'legend_sword', group: 'weapon', cost: 200, kind: 'sword', power_cap: 1 }
]

/** @param {string} id @returns {Recipe | null} */
export function recipeOf (id) { return RECIPES.find((r) => r.id === id) || null }

/**
 * Lo que vale un regalo como material: diamantes × cantidad, y al menos 1 por regalo.
 * @param {{ count: number, diamonds?: number }} item
 */
export function valueOf (item) {
  return Math.max(1, Number(item.diamonds) || 1) * Math.max(1, item.count)
}

/**
 * Solo se juntan objetos del MISMO streamer: misma cuenta firmante.
 * @param {{ from: string }[]} items
 * @returns {{ ok: true, from: string } | { ok: false, reason: 'empty' | 'mixed-streamers' }}
 */
export function canCraftTogether (items) {
  if (!items.length) return { ok: false, reason: 'empty' }
  const from = items[0].from
  if (!items.every((i) => i.from === from)) return { ok: false, reason: 'mixed-streamers' }
  return { ok: true, from }
}

/**
 * De qué regalos sale el pago de `cost`, todos de la cuenta `from`, los más viejos primero.
 * @param {{ id: string, from: string, ts: number, value: number, spent: number }[]} materials
 * @param {string} from
 * @param {number} cost
 * @returns {{ ok: true, take: { id: string, amount: number }[] } | { ok: false, reason: 'not-enough' }}
 */
export function planPayment (materials, from, cost) {
  const mine = materials.filter((m) => m.from === from && m.value > m.spent).sort((a, b) => a.ts - b.ts)
  /** @type {{ id: string, amount: number }[]} */
  const take = []
  let left = cost
  for (const m of mine) {
    if (left <= 0) break
    const amount = Math.min(left, m.value - m.spent)
    take.push({ id: m.id, amount })
    left -= amount
  }
  if (left > 0) return { ok: false, reason: 'not-enough' }
  return { ok: true, take }
}

/**
 * ¿Me lleva esta casilla a otro sitio? El primer teletransportador con destino.
 * @param {{ type: string, payload?: import('./types').Payload }[]} objs  lo que hay en la casilla
 * @returns {import('./types').Pos | null}
 */
export function teleportTarget (objs) {
  for (const o of objs) {
    const to = o.type === 'prop' && o.payload?.kind === 'teleporter' ? o.payload.to : null
    if (to && Number.isFinite(to.x) && Number.isFinite(to.y)) return { x: to.x, y: to.y }
  }
  return null
}

