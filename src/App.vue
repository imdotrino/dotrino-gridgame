<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watchEffect, shallowRef } from 'vue'
import { messages, detectLang } from './i18n.js'
import { WorldView, MAX_FPS } from './render/WorldView.js'
import { ProceduralGround } from './world/ProceduralGround.js'
import { LocalStore } from './world/LocalStore.js'
import { PeerLink } from './net/PeerLink.js'
import { TikTokLive } from './net/TikTokLive.js'
import { CombatHost } from './combat.js'
import { initIdentity, getMyPubkey, getIdentity, getReputation, repOf, repOfSync, warmRep, myStandingSync } from './identity.js'
import { makeObject } from './objects/standard.js'
import { openStore, loadPosition, PositionSaver } from './save.js'
import { Inventory, verifyGiftReceipt } from './inventory.js'
import { makeGiftProof, checkGiftProof, CRAFTED_AUD } from './net/giftProof.js'
import { signedFor, verifySignedFor } from '@dotrino/identity/assertion'
import { samePubkey } from '@dotrino/proxy-client'
import { RECIPES, recipeOf, teleportTarget } from './craft.js'
import { powerFor } from './world/power.js'
import { passableAt } from './world/collision.js'
import { PlayerLife, MAX_HP } from './world/life.js'
import TilePicker from './render/TilePicker.vue'
import { createVaultProfileProvider } from '@dotrino/profile'
import '@dotrino/profile'
import '@dotrino/topbar' // barra superior estándar (§5): marca + volver + perfil + support
import { useBackLayer } from '@dotrino/nav/vue'

/**
 * @typedef {import('./types').NetEvent} NetEvent
 * @typedef {import('./types').Pos} Pos
 * @typedef {import('./types').PlacedObject} PlacedObject
 */

/**
 * Lo que monta onMounted. Lo que lo usa solo corre después (el bucle, las teclas, la red);
 * si alguna vez no fuera así, es un fallo y se dice con su nombre.
 * @template T
 * @param {T | null} v
 * @param {string} name
 * @returns {T}
 */
function mounted (v, name) {
  if (v == null) throw new Error(`gridgame: ${name} used before mount`)
  return v
}

const showPicker = ref(false)

// --- Idioma (§9) ---
// La fuente de verdad es el <dotrino-topbar>: persiste 'dotrino.lang' y emite
// 'dotrino-lang' al cambiarlo. Arrancamos con su mismo criterio (detectLang) y
// desde ahí solo escuchamos: la app no tiene toggle ni clave propios.
const lang = ref(detectLang())
const t = computed(() => messages[lang.value])
/** @param {HTMLElementEventMap['dotrino-lang']} e */
function onLang (e) {
  const l = e.detail?.lang
  if (l === 'es' || l === 'en') lang.value = l
}
// Coherencia lang/og:locale (§7): el topbar ya lo hace al togglear; esto cubre
// la carga inicial (idioma guardado o del navegador).
watchEffect(() => { document.documentElement.lang = lang.value })

// --- Roster de jugadores conectados + perfil/reputación compartido ---
const peers = ref(/** @type {string[]} */ ([]))
const profilePk = ref(/** @type {string | null} */ (null))
/** @type {ReturnType<typeof setInterval> | null} */
let rosterTimer = null
/** @type {import('@dotrino/profile').ProfileProvider | null} */
let _profileProvider = null
// La pubkey llega como JWK serializado ({"crv":…,"x":…}): se acorta su `x`, que es lo
// que distingue a una llave de otra; recortar el JSON entero enseñaba '{"crv":"…'.
/**
 * @param {string | null | undefined} pk
 * @returns {string}
 */
function shortPk (pk) {
  let k = pk || ''
  if (k.startsWith('{')) { try { k = JSON.parse(k).x || k } catch { /* no es JWK: se acorta tal cual */ } }
  return k.length > 12 ? k.slice(0, 6) + '…' + k.slice(-4) : k
}
async function ensureProfileProvider () {
  if (_profileProvider) return _profileProvider
  const reputation = getReputation()
  const identity = getIdentity()
  if (identity && reputation) _profileProvider = createVaultProfileProvider({ identity, reputation })
  return _profileProvider
}
/** @param {string} pk */
function openPeer (pk) { if (pk && pk !== myPk) profilePk.value = pk }

// Volver unificado (@dotrino/nav): el botón físico / chevron
// cierra el selector de tiles o el perfil antes de salir hacia dotrino.com.
// (El modal "Mi perfil" lo abre y lo enlaza al "volver" el propio <dotrino-topbar>.)
useBackLayer(showPicker)
useBackLayer(profilePk, { onClose: () => { profilePk.value = null } })
/** @param {Element | import('vue').ComponentPublicInstance | null} el el <dotrino-profile> del template */
function bindProfile (el) {
  if (!el) return
  const card = /** @type {import('@dotrino/profile').DotrinoProfile} */ (el)
  ensureProfileProvider().then((p) => { if (p) card.provider = p })
}

// --- Topbar estándar del ecosistema (§5/§6.1) ---
// El componente es DUEÑO del modal "Mi perfil": le pasamos los pilares que la
// app ya tiene (identity + reputation) y él deriva pubkey, nombre y avatar del
// perfil activo. Sin vault (modo standalone) quedan en null y el botón no abre
// nada, igual que antes con el FAB.
const topbarRef = ref(/** @type {import('@dotrino/topbar').DotrinoTopbar | null} */ (null))
// shallowRef: con `ref` Vue envolvía la identidad en su Proxy reactivo y el topbar
// recibía el Proxy, que el puente con el iframe no sabe clonar por postMessage.
const identityInst = shallowRef(/** @type {import('@dotrino/identity').Identity | null} */ (null))
const reputationInst = shallowRef(/** @type {import('@dotrino/reputation').VaultReputation | null} */ (null))
const userStore = shallowRef(/** @type {import('@dotrino/store').Store | null} */ (null)) // shallow: un Proxy de Vue rompe el postMessage al iframe del almacén
watchEffect(() => {
  const tb = topbarRef.value
  if (!tb) return
  tb.identity = identityInst.value
  tb.reputation = reputationInst.value
  // El punto del botón de perfil dice si lo del jugador está respaldado (§4).
  if (userStore.value) tb.store = userStore.value
})
// Si la posición no se puede guardar, se dice: volver al origen sin explicación
// parece un fallo del juego.
const saveProblem = ref(false)
/** @type {PositionSaver | null} */
let saver = null

const canvasRef = ref(/** @type {HTMLCanvasElement | null} */ (null))
const stageRef = ref(/** @type {HTMLElement | null} */ (null))
// El alto real de la barra (una fila en escritorio, dos en móvil) para que el mundo
// empiece justo debajo; y el canvas se redimensiona cuando cambia su caja.
/** @type {ResizeObserver | null} */
let layoutObserver = null
// Jugadores a los que NO se les puede sellar y por qué. Se enseña: quedarse callado
// haría que el otro pareciera estar y no recibiera nada (§14: una incompatibilidad que
// no se anuncia se vive como silencio).
const unreachable = ref(/** @type {{ pk: string, code: string }[]} */ ([]))
const unreachableText = computed(() => {
  if (!unreachable.value.length) return ''
  const code = unreachable.value[0].code
  // Los motivos son las claves de texto de `unreachable` (todas menos `head`).
  const reason = /** @type {Record<string, unknown>} */ (t.value.unreachable)[code]
  const reasonText = (typeof reason === 'string' && reason) || t.value.unreachable.unknown
  return t.value.unreachable.head(unreachable.value.length) + ' ' + reasonText
})
/** @param {NetEvent} e */
function onNetEvent (e) {
  tiktok?.handle(e)
  if (e.kind === 'peer-unreachable') {
    unreachable.value = [...unreachable.value.filter((u) => u.pk !== e.pk), { pk: e.pk, code: e.code }]
  } else if (e.kind === 'peer-reachable' || e.kind === 'peer-offline') {
    unreachable.value = unreachable.value.filter((u) => u.pk !== e.pk)
  } else if (e.kind === 'player_hit') {
    // Un monstruo de otro jugador, provocado por mí, me alcanzó.
    onPlayerHit(e.dmg)
  }
}
// El estado se guarda como CLAVE, no como texto ya traducido: así cambiar de
// idioma retraduce también la línea de estado.
const statusKey = ref(/** @type {keyof typeof messages.es.status} */ ('booting'))
const status = computed(() => t.value.status[statusKey.value])
/** @type {WorldView | null} */
let view = null
/** @type {LocalStore | null} */
let store = null
/** @type {PeerLink | null} */
let link = null
// El directo de TikTok: el mío (chat y regalos) o el de otro jugador (enlazar mi TikTok).
/** @type {TikTokLive | null} */
let tiktok = null
const live = shallowRef(/** @type {import('./net/TikTokLive.js').LiveState} */ ({ mine: null, feed: [], others: [], linking: null }))
/** @param {import('./net/TikTokLive.js').FeedItem} item */
function feedText (item) {
  const ev = item.ev
  if (ev.kind === 'chat') return ev.text || ''
  if (ev.kind === 'gift' && ev.gift) return t.value.live.sent(ev.gift.count, ev.gift.name)
  if (ev.kind === 'follow') return t.value.live.follow
  if (ev.kind === 'share') return t.value.live.share
  return ''
}
/**
 * Un regalo mío en un directo: si el recibo es para mí y lo firmó la cuenta del que transmite,
 * entra en MI inventario (en mi almacén). Ver src/inventory.js.
 * @param {import('./inventory.js').GiftReceipt} receipt @param {string} agent  el aparato que lo mandó: tiene que ser el que firmó
 */
async function receiveGift (receipt, agent) {
  if (!inventory) return
  const myProfile = await myProfileId()
  const r = await verifyGiftReceipt(receipt, { myProfile, signer: agent })
  if (!r.ok) { console.warn('[gridgame] gift receipt rejected', r.reason); return }
  if (!(await inventory.add(r.item))) return
  refreshInventory()
  giftNotice.value = t.value.live.received(r.item.count, r.item.name, r.item.streamer)
  setTimeout(() => { giftNotice.value = '' }, 6000)
}
/** @type {Promise<string> | null} */
let _myProfile = null
/** La cuenta con la que juego: la que dice mi firma (la cadena de selladores). */
function myProfileId () {
  if (!_myProfile) {
    const id = getIdentity()
    if (!id) return Promise.reject(Object.assign(new Error('no identity'), { code: 'no-identity' }))
    _myProfile = id.signData({ probe: 'gridgame-profile' }).then((r) => {
      if (!r?.profileId) throw Object.assign(new Error('no profile id in my signature'), { code: 'no-profile' })
      return r.profileId
    })
    _myProfile.catch(() => { _myProfile = null })
  }
  return _myProfile
}
/** @type {Inventory | null} */
let inventory = null
const craftOpen = ref(false)
const craftBusy = ref(false)
/** @type {import('vue').ShallowRef<{ from: string, streamer: string, left: number }[]>} */
const balances = shallowRef([])
function refreshInventory () {
  if (!inventory) return
  inventoryItems.value = inventory.items
  balances.value = inventory.balances()
  weaponsCount.value = inventory.weapons.length
}
const weaponsCount = ref(0)

/**
 * Craftea `recipeId` con material del streamer `from`. Lo del mapa va delante de ti; un monstruo,
 * a tres casillas; un arma, al inventario.
 * @param {string} recipeId @param {string} from
 */
async function craft (recipeId, from) {
  const r = recipeOf(recipeId)
  if (!r || !inventory || !store || !myPk || craftBusy.value) return
  const view = mounted(globalView(), 'view')
  let pos = frontTile()
  if (r.group === 'monster') {
    const [dx, dy] = FACING_DIR[view.facing]
    pos = { x: myTilePos().x + dx * 3, y: myTilePos().y + dy * 3 }
  }
  if (r.group !== 'weapon' && !passableAt(pos.x, pos.y, view.ground, store).passable) { craftNotice.value = t.value.craft.blocked; return }
  craftBusy.value = true
  try {
    const paid = await inventory.craft(r.id, from)
    if (!paid.ok) { craftNotice.value = t.value.craft.notEnough; return }
    if (r.group === 'build') placeCrafted(r, pos, paid.gift)
    else if (r.group === 'monster' && r.role) mounted(combat, 'combat').spawnCrafted(r.role, pos, myStandingSync() ?? 0, paid.gift)
    craftNotice.value = t.value.craft.done(t.value.craft.names[r.id] || r.id)
  } catch (e) {
    console.error('[gridgame] craft failed', e)
    craftNotice.value = t.value.craft.failed
  } finally {
    craftBusy.value = false
    refreshInventory()
    setTimeout(() => { craftNotice.value = '' }, 4000)
  }
}
const craftNotice = ref('')

/** @type {Map<string, Promise<import('./net/giftProof.js').GiftProof>>} id del objeto → su prueba (una firma por objeto y sesión) */
const craftedProofs = new Map()
/**
 * La prueba de algo que crafteé (src/net/giftProof.js): mi cuenta firma de qué recibos salió,
 * y van los recibos, que están en mi inventario.
 * @param {import('./types').WorldObject} obj @param {import('@dotrino/identity').Identity} vault
 */
function proveCrafted (obj, vault) {
  let p = craftedProofs.get(obj.id)
  if (!p) {
    const ids = obj.payload?.gift?.receipts || []
    const receipts = ids.map((/** @type {string} */ id) => inventory?.items.find((i) => i.id === id)?.receipt)
    if (receipts.some((r) => !r)) return Promise.reject(Object.assign(new Error('a receipt of this crafted object is not in my inventory'), { code: 'receipt-missing' }))
    p = makeGiftProof(obj, /** @type {import('./inventory.js').GiftReceipt[]} */ (receipts), (fields) => signedFor(vault, { aud: CRAFTED_AUD, fields, ttlMs: 365 * 24 * 60 * 60 * 1000 }))
    craftedProofs.set(obj.id, p)
    p.catch(() => craftedProofs.delete(obj.id))
  }
  return p
}
/** @type {string | null} mi teletransportador que espera pareja */
let looseTeleporter = null

/**
 * @param {import('./craft.js').Recipe} r @param {Pos} pos @param {import('./craft.js').GiftMark} gift
 */
function placeCrafted (r, pos, gift) {
  if (!store || !myPk) return
  const obj = makeObject('crafted_prop', { creator: myPk, ts: Date.now(), pos })
  obj.payload = { ...obj.payload, kind: r.kind, solid: !!r.solid, gift }
  if (r.kind === 'teleporter') {
    // Se enlaza con mi último teletransportador suelto.
    const loose = looseTeleporter ? store.get(looseTeleporter) : null
    looseTeleporter = null
    if (loose && loose.pos && !loose.payload?.to) {
      obj.payload.to = { ...loose.pos }
      const other = { ...loose, ts: Date.now(), payload: { ...loose.payload, to: { ...pos } } }
      store.upsert(other, { creatorOnline: true })
      link?.broadcastObjectState(other)
    } else {
      obj.payload.to = null
      looseTeleporter = obj.id
    }
  }
  store.upsert(obj, { creatorOnline: true })
  link?.broadcastObjectState(obj)
}
/** @type {import('vue').ShallowRef<import('./inventory.js').InventoryItem[]>} */
const inventoryItems = shallowRef([])
const giftNotice = ref('')
/** @param {{ agent: string, streamer: string }} o */
function linkTikTok (o) { tiktok?.requestLink(o) }
/** @param {{ agent: string, streamer: string }} o */
function unlinkTikTok (o) { tiktok?.unlink(o) }
/** @type {CombatHost | null} */
let combat = null
/** @type {string | null} */
let myPk = null

// `view` y `store` se asignan una vez en onMounted; las funciones las leen por aquí para
// que el tipo no dependa del orden en que TypeScript ve las asignaciones.
/** @returns {WorldView | null} */
function globalView () { return view }
/** @returns {LocalStore | null} */
function globalStore () { return store }
/** @param {WorldView} v */
function setView (v) { view = v }

// Vida del jugador (world/life.js): a cero, 10 s quieto con un contador, y reaparece en
// el punto de partida con 5 s de protección (los monstruos no le hacen caso).
const life = new PlayerLife()
let spawnPoint = { x: 0, y: 0 }
const respawnIn = ref(0)   // segundos para reaparecer (contador en pantalla)
const protectedFor = ref(0) // segundos de protección que quedan

/** @param {number} dmg */
function onPlayerHit (dmg) {
  const now = performance.now()
  const r = life.hit(dmg, now)
  if (r === 'ignored') return
  const view = mounted(globalView(), 'view')
  view.hurtAt = now
  view.playerHp = { hp: life.hp, max: MAX_HP }
}

/** Cada frame: reloj de la vida, reaparición y lo que enseña la pantalla. */
/** @param {number} now */
function updateLife (now) {
  const view = mounted(globalView(), 'view')
  if (life.update(now) === 'respawned') {
    view.camera.x = spawnPoint.x
    view.camera.y = spawnPoint.y
    saver?.update(spawnPoint.x, spawnPoint.y)
  }
  view.playerHp = { hp: life.hp, max: MAX_HP }
  view.lifeState = life.isDead(now) ? 'dead' : (life.isProtected(now) ? 'protected' : 'alive')
  respawnIn.value = life.secondsToRespawn(now)
  protectedFor.value = life.secondsProtected(now)
}

// Dónde estoy, a los demás: hasta 5 veces por segundo mientras me muevo, y cada 3 s
// quieto (para que sepan que sigo ahí y los monstruos no aparezcan encima).
let lastPosSentAt = 0
/** @type {{ x: number, y: number, facing: number, walking: boolean, safe: boolean } | null} */
let lastPosSent = null
/** @param {number} now */
function sendPosition (now) {
  if (!link) return
  const view = mounted(globalView(), 'view')
  const p = { x: Math.round(view.camera.x * 10) / 10, y: Math.round(view.camera.y * 10) / 10, facing: view.facing, walking: view.walking, safe: life.isSafe(now) }
  const changed = !lastPosSent || p.x !== lastPosSent.x || p.y !== lastPosSent.y || p.facing !== lastPosSent.facing || p.walking !== lastPosSent.walking || p.safe !== lastPosSent.safe
  if (now - lastPosSentAt < (changed ? 200 : 3000)) return
  lastPosSentAt = now
  lastPosSent = p
  link.broadcastPosition(p.x, p.y, p.facing, p.walking, { halfW: view.canvas.clientWidth / view.tileSize / 2, halfH: view.canvas.clientHeight / view.tileSize / 2 }, p.safe)
}


/** Primera casilla transitable en espiral desde (0, 0): la semilla puede poner agua ahí. */
/** @returns {Pos} */
function findSpawnPoint () {
  const view = mounted(globalView(), 'view')
  for (let r = 0; r < 200; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
        if (passableAt(dx, dy, view.ground, store).passable) return { x: dx, y: dy }
      }
    }
  }
  throw new Error('no passable spawn cell within 200 tiles of the origin')
}

const keys = new Set()
/** @type {number | null} */
let moveRaf = null

/** @param {KeyboardEvent} e */
function onKeyDown (e) {
  keys.add(e.key)
  // Muerto no hace nada hasta reaparecer.
  if (life.isDead(performance.now()) && e.key !== 'Escape') return
  // Acciones rápidas
  if (e.key === 'q') placeInFront('rock')
  if (e.key === 'm') placeInFront('merchant')
  if (e.key === 'f') tryAttackNearest()
  if (e.key === 't') showPicker.value = !showPicker.value
  if (e.key === 'Escape') showPicker.value = false
}
/** @param {KeyboardEvent} e */
function onKeyUp (e) { keys.delete(e.key) }
// Al ocultarse la pestaña (recargar, cerrar, cambiar de app) se escribe lo pendiente.
function onHide () { if (document.visibilityState === 'hidden') saver?.flush() }
function onResize () { view?.resize() }

/**
 * @param {number} dx
 * @param {number} dy
 */
function tryStep (dx, dy) {
  const view = mounted(globalView(), 'view')
  // Ejes por separado para permitir sliding contra obstáculos.
  const nx = view.camera.x + dx
  if (passableAt(nx, view.camera.y, view.ground, store).passable) view.camera.x = nx
  const ny = view.camera.y + dy
  if (passableAt(view.camera.x, ny, view.ground, store).passable) view.camera.y = ny
}

// Velocidad en casillas por SEGUNDO, no por fotograma: antes eran 0,15 por fotograma, así
// que a 144 Hz se corría el doble y a 30 fps (pestaña cargada, portátil ahorrando) se iba
// a la mitad y a saltos. El paso de tiempo se topa en 100 ms para que una pausa larga
// (cambiar de pestaña) no te teletransporte.
const WALK_TILES_PER_S = 9
let lastMoveAt = 0
// Pisar un teletransportador (de quien sea) te lleva a su pareja. Solo al ENTRAR en la casilla:
// al llegar estás sobre el otro, y no debe devolverte hasta que salgas y vuelvas a entrar.
let teleTile = ''
function checkTeleport () {
  if (!store || life.isDead(performance.now())) return
  const view = mounted(globalView(), 'view')
  const p = myTilePos()
  const key = `${p.x},${p.y}`
  if (key === teleTile) return
  teleTile = key
  const to = teleportTarget(store.atTile(p.x, p.y))
  if (!to) return
  view.camera.x = to.x
  view.camera.y = to.y
  teleTile = `${to.x},${to.y}`
}

function tickMove () {
  const view = globalView()
  if (!view) return
  const tNow = performance.now()
  // La lógica va al mismo ritmo que el dibujo (30 por segundo): más vueltas no se verían.
  if (lastMoveAt && tNow - lastMoveAt < 1000 / MAX_FPS - 2) { moveRaf = requestAnimationFrame(tickMove); return }
  const dt = Math.min(100, lastMoveAt ? tNow - lastMoveAt : 33) / 1000
  lastMoveAt = tNow
  const here = passableAt(view.camera.x, view.camera.y, view.ground, store)
  const speed = WALK_TILES_PER_S * dt * (here.passable ? here.speed : 1)
  let dx = 0, dy = 0
  if (keys.has('ArrowUp') || keys.has('w')) dy -= speed
  if (keys.has('ArrowDown') || keys.has('s')) dy += speed
  if (keys.has('ArrowLeft') || keys.has('a')) dx -= speed
  if (keys.has('ArrowRight') || keys.has('d')) dx += speed
  const now = tNow
  // Muerto no se mueve: espera el contador.
  if (life.isDead(now)) { dx = 0; dy = 0 }
  view.setMotion(dx, dy)
  if (dx || dy) {
    tryStep(dx, dy)
    saver?.update(view.camera.x, view.camera.y)
  }
  // Hasta saber qué dice la red de mí no aparecen monstruos nuevos: saldrían con una
  // fuerza inventada. Los que ya hay siguen actuando.
  const standing = myStandingSync()
  const others = link ? link.otherPlayers() : []
  view.others = others
  combat?.tick(now, {
    player: myTilePos(),
    rep: standing,
    isPassable: (x, y) => passableAt(x, y, view.ground, store).passable,
    others: others.map((o) => ({ pk: o.pk, x: Math.round(o.x), y: Math.round(o.y), safe: !!o.safe })),
    playerSafe: life.isSafe(now),
    // Media pantalla en casillas: un grupo que sale del doble de esto (y queda lejos) se elimina.
    screen: { halfW: view.canvas.clientWidth / view.tileSize / 2, halfH: view.canvas.clientHeight / view.tileSize / 2 }
  })
  checkTeleport()
  sendPosition(now)
  updateLife(now)
  link?.setViewport({
    x0: Math.floor(view.camera.x) - 12,
    y0: Math.floor(view.camera.y) - 9,
    x1: Math.floor(view.camera.x) + 12,
    y1: Math.floor(view.camera.y) + 9
  })
  moveRaf = requestAnimationFrame(tickMove)
}

/** @returns {Pos} */
function myTilePos () {
  const view = mounted(globalView(), 'view')
  return { x: Math.round(view.camera.x), y: Math.round(view.camera.y) }
}

// Delante del personaje, hacia donde mira (fila del sprite: 0 abajo, 1 izquierda,
// 2 derecha, 3 arriba). Antes la roca caía bajo los pies, y como es sólida te dejaba
// encerrado: con monstruos persiguiéndote, eso es morir.
/** @type {[number, number][]} */
const FACING_DIR = [[0, 1], [-1, 0], [1, 0], [0, -1]]
/** @returns {Pos} */
function frontTile () {
  const view = mounted(globalView(), 'view')
  const p = myTilePos()
  const [dx, dy] = FACING_DIR[view.facing]
  return { x: p.x + dx, y: p.y + dy }
}

/** Pone algo mío delante; en agua u ocupado por algo sólido, no. */
/** @param {string} kind */
function placeInFront (kind) {
  if (!myPk) return
  const view = mounted(globalView(), 'view')
  const store = mounted(globalStore(), 'store')
  const pos = frontTile()
  if (!passableAt(pos.x, pos.y, view.ground, store).passable) return
  const obj = makeObject(kind, { creator: myPk, ts: Date.now(), pos })
  store.upsert(obj, { creatorOnline: true })
  link?.broadcastObjectState(obj)
}


function tryAttackNearest () {
  if (!store) return
  const p = myTilePos()
  // Busca un enemigo adyacente.
  /** @type {PlacedObject | null} */
  let target = null
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const objs = store.atTile(p.x + dx, p.y + dy)
      for (const o of objs) if (o.type === 'enemy') { target = o; break }
      if (target) break
    }
    if (target) break
  }
  if (!target) return
  // Sin saber aún mi reputación, el golpe es el base (1): no se inventa un bonus.
  const standing = myStandingSync()
  const base = standing == null ? 1 : Math.max(1, Math.floor(5 * standing + 1))
  // Con un arma crafteada con regalos, la mejor que tengas suma (src/world/power.js): al menos +1.
  const weapon = inventory?.bestWeapon()
  const amount = base + (weapon ? Math.max(1, Math.round(5 * powerFor(weapon.power_cap, standing ?? 0))) : 0)
  if (target.creator === myPk) {
    mounted(combat, 'combat').applyHit(target.id, amount)
  } else {
    link?.broadcastHit(target.id, target.creator, amount)
  }
}

onMounted(async () => {
  statusKey.value = 'identity'
  await initIdentity()
  myPk = getMyPubkey() || `local-${Math.random().toString(36).slice(2, 8)}`
  // Cablea el topbar con los pilares ya inicializados (perfil + avatar).
  identityInst.value = getIdentity()
  reputationInst.value = getReputation()

  store = new LocalStore({ myPeerId: myPk })

  const view = new WorldView(mounted(canvasRef.value, 'canvas'), {
    tileSize: 32,
    ground: new ProceduralGround(0xC10C3E),
    store,
    repOf: repOfSync,
    // El HUD se dibuja en canvas (fuera de Vue): le pasamos un getter para que
    // cada frame lea las etiquetas del idioma activo.
    hudLabels: () => t.value.hud
  })
  setView(view)
  // Volver a donde estabas: la posición vive en el almacén del perfil.
  /** @type {Pos | null} */
  let saved = null
  try {
    const us = await openStore(getIdentity())
    userStore.value = us
    saved = await loadPosition(us)
    saver = new PositionSaver(us, { onError: (e) => { console.error('[gridgame] could not save position', e); saveProblem.value = true } })
    const inv = new Inventory(us)
    await inv.load()
    inventory = inv
    refreshInventory()
  } catch (e) {
    console.error('[gridgame] store unavailable: position is not saved', e)
    saveProblem.value = true
  }
  spawnPoint = findSpawnPoint()
  // Primera vez (o lo guardado quedó tapado): el punto de aparición.
  const start = saved && passableAt(saved.x, saved.y, view.ground, store).passable ? saved : spawnPoint
  view.camera.x = start.x
  view.camera.y = start.y
  view.playerHp = { hp: life.hp, max: MAX_HP }
  // Los monstruos existen también sin red: los hosteo yo. La red se le cuelga después.
  const host = new CombatHost({ store, myPubkey: myPk, onPlayerHit })
  combat = host
  layoutObserver = new ResizeObserver(() => {
    const tb = topbarRef.value
    if (tb) document.documentElement.style.setProperty('--topbar-h', `${tb.getBoundingClientRect().height}px`)
    view?.resize()
  })
  if (topbarRef.value) layoutObserver.observe(topbarRef.value)
  layoutObserver.observe(mounted(stageRef.value, 'stage'))
  view.resize()
  view.start()
  moveRaf = requestAnimationFrame(tickMove)

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onHide)

  statusKey.value = 'connecting'
  // SIN BÓVEDA NO SE JUEGA EN RED. Lo que va por el cable es del jugador (dónde está,
  // qué construye, a quién pega) y eso va sellado a la llave de cifrado del otro; sin
  // identidad no hay con qué sellar ni con qué abrir. Mandarlo en claro «mientras
  // tanto» sería el agujero que esto cierra, así que la partida es de un jugador y la
  // pantalla lo dice (§4.1).
  const vault = getIdentity()
  if (!vault) {
    statusKey.value = 'soloNoVault'
  } else {
    try {
      const net = new PeerLink({ store, identity: vault, repOfSync, url: import.meta.env.VITE_WS_URL || undefined })
      link = net
      net.giftProof = {
        provide: (obj) => proveCrafted(obj, vault),
        check: (obj, proof) => checkGiftProof(obj, proof, { verifySignedFor, samePubkey })
      }
      net.subscribe(onNetEvent)
      await net.start(myPk, vault)
      host.setPeerLink(net)
      tiktok = new TikTokLive({ link: net, identity: vault, onChange: (st) => { live.value = st }, onGift: receiveGift })
      tiktok.start().catch((e) => console.warn('[gridgame] TikTok live not started', e))
      // Asidero para la prueba de punta a punta (`tests/sealed-net.e2e.mjs`): comprobar
      // que por el cable no viaja nada legible exige preguntarle a la red por su token y
      // provocar los fallos a propósito. No expone nada que no esté ya en la página.
      window.gridgame = { link: net, store, myPk, hitMe: onPlayerHit }
      statusKey.value = 'online'
    } catch (e) {
      console.warn('[gridgame] network start failed', e)
      statusKey.value = 'offline'
    }
  }

  // Pre-warm rep cache para peers que descubramos.
  setInterval(() => {
    if (!link) return
    warmRep([...link.peers.keys()])
  }, 10000)

  // Roster reactivo de jugadores conectados (link.peers no es reactivo).
  rosterTimer = setInterval(() => {
    peers.value = link ? [...link.peers.keys()].filter((pk) => pk && pk !== myPk) : []
  }, 2000)
})

onBeforeUnmount(() => {
  layoutObserver?.disconnect()
  view?.stop()
  link?.stop()
  combat?.destroy()
  if (moveRaf) cancelAnimationFrame(moveRaf)
  if (rosterTimer) clearInterval(rosterTimer)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onHide)
  saver?.flush()
})
</script>

<template>
  <!-- Barra superior estándar del ecosistema (§5): trae marca, "volver"
       (@dotrino/nav), botón de perfil (§6.1) y moneda de support (§6). Antes
       esto eran tres piezas sueltas colocadas a mano sobre el canvas. Se
       superpone al mundo (que sigue a pantalla completa) en vez de empujarlo.

       OJO con `:lang.attr` (no lo cambies a `lang="es"`): <dotrino-topbar> define
       un getter `lang` de solo lectura que tapa la propiedad nativa del elemento.
       Vue ve que `lang` existe en el elemento y lo asignaría como PROPIEDAD, la
       asignación se pierde en silencio y el componente cae a 'auto' (idioma del
       navegador). El modificador `.attr` fuerza setAttribute, que es lo que el
       componente lee.

       El toggle ES/EN del topbar es el ÚNICO selector de idioma de la app (§9):
       él persiste la preferencia y nos avisa por 'dotrino-lang'.

       El mundo va DEBAJO de la barra, no detrás: `.stage` empieza donde acaba la barra
       (su alto real, que en móvil son dos filas, lo mide un ResizeObserver). -->
  <dotrino-topbar
    ref="topbarRef"
    brand="GridGame"
    icon="/icon.svg"
    brand-href="./"
    :lang.attr="lang"
    profile theme
    support-href="https://ko-fi.com/dotrino"
    support-repo="imdotrino/dotrino-gridgame"
    support-discord="https://discord.gg/D648uq7cth"
    @dotrino-lang="onLang"
  ></dotrino-topbar>
  <div ref="stageRef" class="stage">
  <canvas ref="canvasRef" class="world"></canvas>
  <div class="hint">
    WASD {{ t.hint.move }} · <b>Q</b> {{ t.hint.rock }} · <b>M</b> {{ t.hint.merchant }} ·
    <b>F</b> {{ t.hint.attack }} · <b>T</b> {{ t.hint.tiles }}
    <div class="status">{{ status }}</div>
    <div v-if="unreachableText" class="status warn">{{ unreachableText }}</div>
    <div v-if="saveProblem" class="status warn" data-testid="save-problem">{{ t.status.saveFailed }}</div>
    <div v-if="giftNotice" class="status gift" data-testid="gift-received">{{ giftNotice }}</div>
    <div v-if="inventoryItems.length" class="inventory" data-testid="inventory">
      <div class="inventory-title">{{ t.live.inventory }}</div>
      <div v-for="b in balances" :key="b.from" class="inventory-item" :title="t.live.signedBy(b.streamer)">
        @{{ b.streamer }} · {{ t.craft.material(b.left) }}
      </div>
      <div v-if="weaponsCount" class="inventory-item">{{ t.craft.weapons(weaponsCount) }}</div>
      <button type="button" class="craft-toggle" data-testid="craft-open" @click="craftOpen = !craftOpen">{{ craftOpen ? t.craft.close : t.craft.open }}</button>
      <div v-if="craftOpen" class="craft" data-testid="craft">
        <div v-for="b in balances" :key="b.from" class="craft-streamer">
          <div class="craft-from">{{ t.craft.with(b.streamer) }}</div>
          <div v-for="g in ['build', 'monster', 'weapon']" :key="g" class="craft-group">
            <div class="craft-group-title">{{ t.craft.groups[g] }}</div>
            <button v-for="r in RECIPES.filter((x) => x.group === g)" :key="r.id" type="button" class="craft-btn"
              :data-testid="`craft-${r.id}`" :disabled="craftBusy || b.left < r.cost" @click="craft(r.id, b.from)">
              {{ t.craft.names[r.id] || r.id }} · {{ r.cost }}
            </button>
          </div>
        </div>
      </div>
      <div v-if="craftNotice" class="craft-notice" data-testid="craft-notice">{{ craftNotice }}</div>
    </div>
  </div>
  <div v-if="respawnIn > 0" class="respawn" data-testid="respawn">
    <div class="respawn-title">{{ t.life.defeated }}</div>
    <div class="respawn-count">{{ respawnIn }}</div>
    <div class="respawn-sub">{{ t.life.respawnIn }}</div>
  </div>
  <div v-else-if="protectedFor > 0" class="shield" data-testid="protected">🛡 {{ t.life.protected(protectedFor) }}</div>
  <div v-if="live.mine" class="live" data-testid="live-feed">
    <div class="live-title">
      {{ live.mine.streamer ? t.live.title(live.mine.streamer) : t.live.waiting }}
      <span :class="['live-dot', { on: live.mine.connected }]"></span>
      <span class="live-state">{{ live.mine.connected ? t.live.onAir : t.live.offAir }}</span>
    </div>
    <div v-for="item in live.feed" :key="item.id" :class="['live-item', item.ev.kind]">
      <b>{{ item.ev.user.nickname || item.ev.user.uniqueId }}</b>
      <span v-if="item.linked" class="live-badge">{{ t.live.linkedBadge }}</span>
      {{ feedText(item) }}
    </div>
  </div>
  <div v-for="o in live.others" :key="o.agent" class="live-link" data-testid="live-link">
    <template v-if="live.linking && live.linking.agent === o.agent && live.linking.phase === 'code'">
      <div>{{ t.live.codeHint(o.streamer) }}</div>
      <div class="live-code" data-testid="live-code">{{ live.linking.code }}</div>
    </template>
    <div v-else-if="live.linking && live.linking.agent === o.agent && live.linking.phase === 'linked'">{{ t.live.linked(live.linking.uniqueId || '') }}</div>
    <div v-else-if="live.linking && live.linking.agent === o.agent && live.linking.phase === 'unlinked'">{{ live.linking.removed ? t.live.unlinked : t.live.nothingToUnlink }}</div>
    <div v-else-if="live.linking && live.linking.agent === o.agent && live.linking.phase === 'error'" class="warn">{{ t.live.error }}</div>
    <div class="live-actions">
      <button :disabled="live.linking?.agent === o.agent && (live.linking.phase === 'asking' || live.linking.phase === 'unlinking')" @click="linkTikTok(o)">{{ t.live.linkBtn(o.streamer) }}</button>
      <button class="secondary" :disabled="live.linking?.agent === o.agent && (live.linking.phase === 'asking' || live.linking.phase === 'unlinking')" @click="unlinkTikTok(o)">{{ t.live.unlink }}</button>
    </div>
  </div>
  <div v-if="peers.length" class="roster">
    <div class="roster-title">{{ t.roster.title }}</div>
    <button v-for="pk in peers" :key="pk" class="roster-item" @click="openPeer(pk)" :title="t.roster.open">
      <span class="dot"></span>{{ shortPk(pk) }}
    </button>
  </div>
  </div>
  <TilePicker v-if="showPicker" :lang="lang" @close="showPicker = false" />


  <dotrino-profile
    v-if="profilePk"
    :ref="bindProfile"
    modal
    mode="edit"
    :lang.attr="lang"
    :pubkey="profilePk"
    :name="shortPk(profilePk)"
    @cc-profile-close="profilePk = null"
  ></dotrino-profile>
</template>

<style scoped>
.stage {
  position: fixed; left: 0; right: 0; bottom: 0;
  top: var(--topbar-h, 56px);
  overflow: hidden;
}
.world { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
/* Contador de reaparición: en el centro, sobre el personaje caído. */
.respawn {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -130%);
  text-align: center; color: #fff; pointer-events: none;
  text-shadow: 0 2px 6px rgba(0,0,0,0.8);
  font-family: var(--dt-font, inherit);
}
.respawn-title { font-size: 18px; font-weight: 700; }
.respawn-count { font-size: 56px; font-weight: 800; line-height: 1.1; }
.respawn-sub { font-size: 14px; opacity: 0.9; }
.shield {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -260%);
  padding: 4px 10px; border-radius: 999px; pointer-events: none;
  background: rgba(0, 101, 140, 0.85); color: #fff; font-size: 13px; font-weight: 600;
}

/* La barra arriba, fija; el mundo empieza debajo (`.stage`). El componente no es
   sticky por sí solo (§5). */
dotrino-topbar {
  position: fixed; top: 0; left: 0; right: 0; z-index: 10;
}
.hint {
  position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%);
  background: rgba(0,0,0,0.6); padding: 8px 14px; border-radius: 8px;
  font-size: 12px; pointer-events: none; text-align: center;
}
.status { margin-top: 4px; opacity: 0.7; font-size: 11px; }
.status.warn { opacity: 1; color: #ffcf6b; }
.status.gift { opacity: 1; color: #ff9ec1; font-weight: 700; }
.inventory { position: absolute; right: 8px; bottom: 8px; max-height: 40%; overflow-y: auto; padding: 6px 10px; border-radius: 8px; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 13px; pointer-events: auto; }
.inventory-title { font-weight: 700; margin-bottom: 4px; }
.craft-toggle, .craft-btn { margin: 4px 4px 0 0; padding: 3px 8px; border: 0; border-radius: 6px; background: var(--dt-primary, #00658c); color: #fff; font: inherit; cursor: pointer; }
.craft-btn:disabled { opacity: 0.4; cursor: default; }
.craft-from { margin-top: 6px; font-weight: 700; }
.craft-group-title { margin-top: 4px; opacity: 0.8; }
.craft-notice { margin-top: 4px; color: #ffcf6b; }

.live {
  position: absolute; top: 12px; left: 12px; width: min(300px, 60vw); max-height: 45vh; overflow: hidden;
  background: rgba(0,0,0,0.6); border-radius: 8px; padding: 8px; font-size: 12px;
  display: flex; flex-direction: column; gap: 3px;
}
.live-title { font-size: 11px; font-weight: 700; display: flex; align-items: center; gap: 6px; margin-bottom: 2px; }
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: #888; }
.live-dot.on { background: #4ade80; }
.live-state { font-weight: 400; opacity: .7; }
.live-item { line-height: 1.3; overflow-wrap: anywhere; }
.live-item.gift { color: #ffcf6b; }
.live-badge {
  font-size: 9px; padding: 0 5px; border-radius: 999px; margin: 0 2px;
  background: var(--dt-primary, #00658c); color: #fff;
}
.live-link {
  position: absolute; bottom: 70px; left: 12px; max-width: min(320px, 80vw);
  background: rgba(0,0,0,0.7); border-radius: 8px; padding: 10px; font-size: 12px;
  display: flex; flex-direction: column; gap: 6px;
}
.live-link .warn { color: #ffcf6b; }
.live-code { font-family: ui-monospace, monospace; font-size: 22px; font-weight: 800; letter-spacing: .08em; user-select: all; }
.live-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.live-actions button {
  border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 12px;
  background: var(--dt-primary, #00658c); color: #fff;
}
.live-actions button.secondary { background: rgba(255,255,255,0.12); }
.live-actions button:disabled { opacity: .5; cursor: default; }
.roster {
  position: absolute; top: 12px; right: 12px;
  background: rgba(0,0,0,0.6); border-radius: 8px; padding: 8px;
  display: flex; flex-direction: column; gap: 4px; min-width: 120px; max-width: 200px;
}
.roster-title { font-size: 10px; text-transform: uppercase; letter-spacing: .05em; opacity: .6; margin-bottom: 2px; }
.roster-item {
  display: flex; align-items: center; gap: 6px;
  background: rgba(255,255,255,0.06); border: 0; border-radius: 6px;
  color: #eee; font-size: 12px; font-family: ui-monospace, monospace;
  padding: 5px 8px; cursor: pointer; text-align: left;
}
.roster-item:hover { background: rgba(255,255,255,0.14); }
.roster-item .dot { width: 7px; height: 7px; border-radius: 50%; background: #4ade80; flex-shrink: 0; }
</style>
