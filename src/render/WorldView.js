import { ProceduralGround } from '../world/ProceduralGround.js'
import { resolveTile } from '../world/resolve.js'
import { getSheet } from './tiles.js'
import { TerrainAtlas, layerOf, quadLayers, fullVariant, FULL } from './terrain.js'
import { PlayerSprite, facingFor, walkFrame } from './player.js'
import { ActorSheet, actorRow, idleFrame, phaseOf } from './actors.js'

// Render 2D. Dibuja:
//   1) ground procedural como fondo.
//   2) overrides del LocalStore (ground/prop/item/actor) resueltos por
//      reputación → recencia.
// La reputación viene inyectada (repOf), normalmente desde identity.
// Las etiquetas del HUD también (hudLabels): el canvas queda fuera de Vue, así
// que la app pasa un getter y cada frame dibuja en el idioma activo (§9).

export const MAX_FPS = 30
const FRAME_MS = 1000 / MAX_FPS

// Color por papel: el líder tira a dorado y el jefe a morado, para leerlos de un vistazo.
/**
 * @typedef {import('../types').WorldObject} WorldObject
 * @typedef {import('../types').PlacedObject} PlacedObject
 * @typedef {import('../types').OtherPlayer} OtherPlayer
 * @typedef {import('../types').RepOf} RepOf
 * @typedef {typeof HUD_FALLBACK} HudLabels
 * @typedef {ReturnType<typeof resolveTile>} ResolvedTile
 */

/** @type {Record<string, string>} */
const ROLE_TINT = { leader: 'hue-rotate(-55deg) saturate(1.4)', boss: 'hue-rotate(160deg) saturate(1.6) brightness(0.85)' }

const HUD_FALLBACK = { pos: 'pos', seed: 'world', objects: 'objects', own: 'own', others: 'others', saved: 'saved', total: 'total' }

export class WorldView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ tileSize?: number, ground?: ProceduralGround, store?: import('../world/LocalStore.js').LocalStore | null, repOf?: RepOf | null, hudLabels?: (() => HudLabels) | null }} [opts]
   */
  constructor (canvas, { tileSize = 24, ground, store = null, repOf = null, hudLabels = null } = {}) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    // Sin contexto 2D no hay nada que dibujar: se dice aquí, no en el primer fotograma.
    if (!ctx) throw new Error('WorldView: canvas has no 2d context')
    this.ctx = ctx
    this.tileSize = tileSize
    this.ground = ground || new ProceduralGround()
    this.store = store
    this.repOf = repOf
    this.hudLabels = hudLabels || (() => HUD_FALLBACK)
    this.camera = { x: 0, y: 0 } // centro en coords de tile
    this.sheet = getSheet()
    this.terrain = new TerrainAtlas()
    this.player = new PlayerSprite()
    this.actors = new ActorSheet()
    // Hacia dónde mira y si camina: lo fija la app en cada paso (setMotion).
    this.facing = 0 // fila del sprite: 0 abajo, 1 izquierda, 2 derecha, 3 arriba
    this.walking = false
    // Vida del jugador y el último golpe recibido: los fija la app.
    /** @type {{ hp: number, max: number } | null} */
    this.playerHp = null
    this.hurtAt = -Infinity
    // Los demás jugadores: [{ x, y, facing, walking }]. Los fija la app con lo que llega por red.
    /** @type {OtherPlayer[]} */
    this.others = []
    /** @type {'alive' | 'dead' | 'protected'} */
    this.lifeState = 'alive'
    /** @type {Map<string, { x: number, y: number }>} */
    this._shown = new Map() // pk → { x, y } dibujado: se acerca suave a lo último recibido
    // Lo mismo para los actores (monstruos, mercaderes): su posición cambia de casilla en
    // casilla cada 0,6 s; dibujarlos ahí tal cual se ve a saltos.
    /** @type {Map<string, { x: number, y: number, seen?: number }>} */
    this._actorShown = new Map() // id → { x, y, seen }
    this._lastDrawAt = 0
    this._dt = 16.7
    /** @type {number | null} */
    this._raf = null
    /** @type {number | undefined} fotogramas por segundo medidos, para el HUD */
    this.fps = undefined
    this._fpsCount = 0
    this._fpsAt = 0
  }

  /**
   * El movimiento de este frame: decide la cara del sprite y si anda.
   * @param {number} dx
   * @param {number} dy
   */
  setMotion (dx, dy) {
    this.walking = !!(dx || dy)
    if (this.walking) this.facing = facingFor(dx, dy, this.facing)
  }

  start () {
    if (this._raf) return
    // Tope de 30 fotogramas por segundo (dueño, 2026-11-04): para este juego, 60 o 144
    // es gastar batería y CPU sin ver nada mejor. Se sigue usando requestAnimationFrame
    // (se para solo con la pestaña oculta) y se salta el que llega antes de tiempo. El
    // margen de 2 ms evita que a 60 Hz, por el temblor del reloj, salgan 20 en vez de 30.
    let last = 0
    /** @param {number} t */
    const loop = (t) => {
      this._raf = requestAnimationFrame(loop)
      if (t - last < FRAME_MS - 2) return
      last = t
      this.draw()
    }
    this._raf = requestAnimationFrame(loop)
  }

  stop () {
    if (this._raf) cancelAnimationFrame(this._raf)
    this._raf = null
  }

  resize () {
    const dpr = window.devicePixelRatio || 1
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    this.canvas.width = Math.floor(w * dpr)
    this.canvas.height = Math.floor(h * dpr)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  draw () {
    const { ctx, canvas, tileSize, camera, ground } = this
    const tDraw = performance.now()
    this._dt = Math.min(100, this._lastDrawAt ? tDraw - this._lastDrawAt : 16.7)
    this._lastDrawAt = tDraw
    // Fotogramas por segundo de verdad (los dibujados en el último segundo), para el HUD.
    this._fpsCount = (this._fpsCount || 0) + 1
    if (!this._fpsAt) this._fpsAt = tDraw
    if (tDraw - this._fpsAt >= 1000) {
      this.fps = Math.round(this._fpsCount * 1000 / (tDraw - this._fpsAt))
      this._fpsCount = 0
      this._fpsAt = tDraw
    }
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    const cols = Math.ceil(w / tileSize) + 2
    const rows = Math.ceil(h / tileSize) + 2
    const cx = Math.floor(camera.x - cols / 2)
    const cy = Math.floor(camera.y - rows / 2)
    const offX = w / 2 - (camera.x - cx) * tileSize - tileSize / 2
    const offY = h / 2 - (camera.y - cy) * tileSize - tileSize / 2

    // Capa de cada celda visible (+1 de margen: los tiles de la rejilla doble
    // asoman medio tile por cada lado).
    const gw = cols + 2
    const gh = rows + 2
    const grid = new Uint8Array(gw * gh)
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) grid[j * gw + i] = layerOf(ground.tileAt(cx - 1 + i, cy - 1 + j).type)
    }

    if (this.terrain.ready) {
      // Rejilla doble: el tile (i, j) tiene sus esquinas en el centro de las celdas
      // (i, j), (i+1, j), (i, j+1), (i+1, j+1), así que se pinta medio tile corrido.
      ctx.imageSmoothingEnabled = false
      const corners = [0, 0, 0, 0]
      for (let j = 0; j < gh - 1; j++) {
        for (let i = 0; i < gw - 1; i++) {
          corners[0] = grid[j * gw + i]
          corners[1] = grid[j * gw + i + 1]
          corners[2] = grid[(j + 1) * gw + i]
          corners[3] = grid[(j + 1) * gw + i + 1]
          const tx = cx - 1 + i
          const ty = cy - 1 + j
          const px = Math.floor(offX + (tx - cx) * tileSize + tileSize / 2)
          const py = Math.floor(offY + (ty - cy) * tileSize + tileSize / 2)
          for (const { layer, mask } of quadLayers(corners)) {
            const col = mask === FULL ? fullVariant(tx, ty) : mask
            this.terrain.draw(ctx, layer, col, px, py, tileSize)
          }
        }
      }
    } else {
      // Mientras carga el atlas (o si no cargó: TerrainAtlas lo dice en consola),
      // color plano por celda.
      for (let j = 1; j < gh - 1; j++) {
        for (let i = 1; i < gw - 1; i++) {
          const t = ground.tileAt(cx - 1 + i, cy - 1 + j)
          ctx.fillStyle = ProceduralGround.colorFor(t.type)
          ctx.fillRect(Math.floor(offX + (i - 1) * tileSize), Math.floor(offY + (j - 1) * tileSize), tileSize, tileSize)
        }
      }
    }

    // Props procedurales, después de TODO el suelo: los tiles del suelo se solapan
    // entre celdas y taparían medio objeto.
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const proc = ground.proceduralObjectAt(cx + i, cy + j)
        if (proc) this._drawProcedural(proc, Math.floor(offX + i * tileSize), Math.floor(offY + j * tileSize), tileSize)
      }
    }

    // Overrides del LocalStore.
    if (this.store) {
      const x0 = cx
      const y0 = cy
      const x1 = cx + cols - 1
      const y1 = cy + rows - 1
      const objs = this.store.inRect(x0, y0, x1, y1)
      const tiles = new Map() // key → objects
      for (const o of objs) {
        const k = `${o.pos.x},${o.pos.y}`
        let arr = tiles.get(k)
        if (!arr) { arr = []; tiles.set(k, arr) }
        arr.push(o)
      }
      for (const [k, arr] of tiles) {
        const [sx, sy] = k.split(',').map(Number)
        const px = Math.floor(offX + (sx - cx) * tileSize)
        const py = Math.floor(offY + (sy - cy) * tileSize)
        const r = resolveTile(arr, this.repOf)
        this._drawCell(r, px, py, tileSize)
      }
      // Olvidar a los que ya no se dibujan (muertos, fuera de la pantalla).
      for (const [id, sh] of this._actorShown) if (sh.seen !== this._lastDrawAt) this._actorShown.delete(id)
    }

    // Personaje propio, en el centro: sombra bajo los pies y el sprite encima.
    const pcx = w / 2
    const pcy = h / 2
    // Los demás jugadores, con el mismo sprite, donde dicen estar.
    if (this.player.ready) {
      const now = performance.now()
      const seen = new Set()
      for (const o of this.others) {
        // Llegan ~5 posiciones por segundo: entre una y otra se interpola para que no salte.
        seen.add(o.pk)
        let d = this._shown.get(o.pk)
        if (!d || Math.abs(d.x - o.x) + Math.abs(d.y - o.y) > 6) d = { x: o.x, y: o.y }
        const k = 1 - Math.exp(-this._dt / 60) // ~ el 25 % por fotograma a 60 Hz, igual a cualquier fps
        d.x += (o.x - d.x) * k
        d.y += (o.y - d.y) * k
        this._shown.set(o.pk, d)
        const ox = pcx + (d.x - camera.x) * tileSize
        const oy = pcy + (d.y - camera.y) * tileSize
        if (ox < -tileSize || oy < -tileSize || ox > w + tileSize || oy > h + tileSize) continue
        ctx.fillStyle = 'rgba(0, 0, 0, 0.25)'
        ctx.beginPath()
        ctx.ellipse(ox, oy + tileSize * 0.42, tileSize * 0.3, tileSize * 0.11, 0, 0, Math.PI * 2)
        ctx.fill()
        this.player.draw(ctx, o.facing || 0, o.walking ? walkFrame(now) : 0, Math.floor(ox - tileSize / 2), Math.floor(oy - tileSize / 2), tileSize)
      }
      for (const pk of this._shown.keys()) if (!seen.has(pk)) this._shown.delete(pk)
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.25)'
    ctx.beginPath()
    ctx.ellipse(pcx, pcy + tileSize * 0.42, tileSize * 0.3, tileSize * 0.11, 0, 0, Math.PI * 2)
    ctx.fill()
    if (this.player.ready) {
      const now = performance.now()
      const col = this.walking ? walkFrame(now) : 0
      // Al recibir un golpe, parpadea un momento.
      const hurt = now - this.hurtAt < 300
      if (hurt && Math.floor(now / 60) % 2) ctx.globalAlpha = 0.35
      // Caído: gris y medio transparente mientras corre el contador.
      if (this.lifeState === 'dead') { ctx.globalAlpha = 0.45; ctx.filter = 'grayscale(1)' }
      this.player.draw(ctx, this.facing, col, Math.floor(pcx - tileSize / 2), Math.floor(pcy - tileSize / 2), tileSize)
      ctx.globalAlpha = 1
      ctx.filter = 'none'
      // Protegido: una burbuja azul que late.
      if (this.lifeState === 'protected') {
        const pulse = 0.5 + 0.5 * Math.sin(now / 150)
        ctx.strokeStyle = `rgba(80, 180, 255, ${0.5 + 0.4 * pulse})`
        ctx.fillStyle = `rgba(80, 180, 255, ${0.12 + 0.08 * pulse})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(pcx, pcy, tileSize * 0.7, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    } else {
      // Mientras carga (o si no cargó: PlayerSprite lo dice en consola).
      ctx.fillStyle = '#00658c'
      ctx.fillRect(pcx - tileSize / 3, pcy - tileSize / 3, tileSize * 2 / 3, tileSize * 2 / 3)
    }
    if (this.playerHp && this.playerHp.hp < this.playerHp.max) {
      this._hpBar(pcx - tileSize / 2, pcy - tileSize / 2, tileSize, this.playerHp.hp, this.playerHp.max, '#4caf50')
    }

    // HUD (etiquetas en el idioma activo, §9).
    const L = this.hudLabels() || HUD_FALLBACK
    const lines = [
      `${this.fps ?? '–'} fps · ${L.pos}: ${camera.x.toFixed(1)}, ${camera.y.toFixed(1)}`,
      `${L.seed}: ${ground.seed}`
    ]
    if (this.store) {
      const s = this.store.stats()
      lines.push(`${L.objects}: ${L.own}=${s.owned} ${L.others}=${s.replicated} ${L.saved}=${s.cached}`)
      lines.push(`${L.total}: ${s.total}`)
    }
    ctx.font = '12px system-ui, sans-serif'
    // El panel se ensancha hasta el texto más largo (mismo sitio y alto de
    // siempre): las etiquetas traducidas no miden igual en es que en en, y con
    // el ancho fijo de antes el texto se salía de la caja.
    let panelW = 220
    for (const ln of lines) panelW = Math.max(panelW, Math.ceil(ctx.measureText(ln).width) + 16)
    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    ctx.fillRect(8, 8, panelW, this.store ? 76 : 44)
    ctx.fillStyle = '#fff'
    lines.forEach((ln, i) => ctx.fillText(ln, 16, 26 + i * 16))
  }

  /**
   * @param {import('../types').ProceduralObject} proc
   * @param {number} px
   * @param {number} py
   * @param {number} ts
   */
  _drawProcedural (proc, px, py, ts) {
    if (this.sheet.draw(this.ctx, proc.kind, px, py, ts)) return
    const ctx = this.ctx
    if (proc.kind === 'rock') {
      ctx.fillStyle = '#555'
      ctx.beginPath(); ctx.arc(px + ts / 2, py + ts / 2, ts * 0.32, 0, Math.PI * 2); ctx.fill()
    } else if (proc.kind === 'herb') {
      ctx.fillStyle = '#1d8a3a'
      ctx.beginPath(); ctx.arc(px + ts * 0.5, py + ts * 0.5, ts * 0.12, 0, Math.PI * 2); ctx.fill()
    } else if (proc.kind === 'apple') {
      ctx.fillStyle = '#c0392b'
      ctx.beginPath(); ctx.arc(px + ts * 0.5, py + ts * 0.5, ts * 0.14, 0, Math.PI * 2); ctx.fill()
    }
  }

  /**
   * Un círculo que late; apagado mientras no tiene pareja.
   * @param {number} px @param {number} py @param {number} ts @param {boolean} linked
   */
  _drawTeleporter (px, py, ts, linked) {
    const ctx = this.ctx
    const pulse = linked ? 0.5 + 0.5 * Math.sin(performance.now() / 250) : 0
    ctx.fillStyle = linked ? `rgba(150, 90, 255, ${0.55 + 0.35 * pulse})` : 'rgba(120, 120, 140, 0.6)'
    ctx.beginPath()
    ctx.ellipse(px + ts / 2, py + ts / 2, ts * 0.38, ts * 0.26, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = linked ? '#e6d8ff' : '#999'
    ctx.lineWidth = Math.max(1, ts / 16)
    ctx.stroke()
  }

  /**
   * @param {ResolvedTile} r
   * @param {number} px
   * @param {number} py
   * @param {number} ts
   */
  _drawCell (r, px, py, ts) {
    const ctx = this.ctx
    if (r.ground.winner) {
      const t = r.ground.winner.payload?.type || 'grass'
      if (!this.sheet.draw(ctx, t, px, py, ts)) {
        ctx.fillStyle = ProceduralGround.colorFor(t)
        ctx.fillRect(px, py, ts, ts)
      }
    }
    if (r.prop.winner) {
      const pw = r.prop.winner
      const kind = pw.payload?.kind || 'prop_chest'
      if (kind === 'teleporter') this._drawTeleporter(px, py, ts, !!pw.payload?.to)
      else if (!this.sheet.draw(ctx, kind, px, py, ts)) {
        ctx.fillStyle = '#5a3a1a'
        ctx.fillRect(px + ts * 0.15, py + ts * 0.15, ts * 0.7, ts * 0.7)
      }
      const php = pw.payload?.hp
      if (pw.payload?.max_hp && php !== undefined && php < pw.payload.max_hp) this._hpBar(px, py, ts, php, pw.payload.max_hp, '#e0a030')
    }
    for (const it of r.items) {
      const kind = it.payload?.kind
      if (!this.sheet.draw(ctx, kind, px, py, ts)) {
        ctx.fillStyle = it.payload?.procedural ? '#ffd24a' : '#9b59ff'
        ctx.beginPath()
        ctx.arc(px + ts / 2, py + ts / 2, ts * 0.18, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    if (r.actors.winner) {
      this._drawActor(/** @type {PlacedObject} */ (r.actors.winner), px, py, ts)
      for (const ghost of /** @type {PlacedObject[]} */ (r.actors.others)) {
        ctx.save()
        ctx.globalAlpha = 0.35
        this._drawActor(ghost, px, py, ts)
        ctx.restore()
      }
    }
  }

  /** Un actor: su sprite con sombra; sin sprite (o mientras carga), un rectángulo de su color. */
  /**
   * @param {PlacedObject} a
   * @param {number} px
   * @param {number} py
   * @param {number} ts
   */
  _drawActor (a, px, py, ts) {
    const ctx = this.ctx
    // Deslizarse hacia su casilla en vez de saltar: un paso dura 0,6 s, así que en ~0,2 s
    // ya está casi en su sitio.
    let sh = this._actorShown.get(a.id)
    if (!sh || Math.abs(sh.x - a.pos.x) + Math.abs(sh.y - a.pos.y) > 3) sh = { x: a.pos.x, y: a.pos.y }
    const k = 1 - Math.exp(-this._dt / 70)
    sh.x += (a.pos.x - sh.x) * k
    sh.y += (a.pos.y - sh.y) * k
    sh.seen = this._lastDrawAt
    this._actorShown.set(a.id, sh)
    px += (sh.x - a.pos.x) * ts
    py += (sh.y - a.pos.y) * ts
    const row = actorRow(a)
    if (row !== null && this.actors.ready) {
      // Tamaño según su papel en el grupo (esbirro más pequeño, líder y jefe más grandes),
      // con los pies en el mismo sitio: crece hacia arriba y hacia los lados.
      const scale = a.payload?.scale || 1
      const size = Math.round(ts * scale)
      const dx = Math.floor(px + ts / 2 - size / 2)
      const dy = Math.floor(py + ts - size)
      ctx.fillStyle = 'rgba(0,0,0,0.25)'
      ctx.beginPath()
      ctx.ellipse(px + ts / 2, py + ts * 0.92, ts * 0.3 * scale, ts * 0.11 * scale, 0, 0, Math.PI * 2)
      ctx.fill()
      const role = a.payload?.role
      const tint = role === undefined ? undefined : ROLE_TINT[role]
      if (tint) ctx.filter = tint
      this.actors.draw(ctx, row, idleFrame(performance.now(), phaseOf(a.id)), dx, dy, size)
      if (tint) ctx.filter = 'none'
      this._actorHp(a, dx, dy, size)
      return
    }
    if (this.sheet.draw(ctx, a.type, px, py, ts)) return
    ctx.fillStyle = a.type === 'enemy' ? '#c0392b' : (a.type === 'npc' ? '#2ecc71' : '#3498db')
    ctx.fillRect(px + ts * 0.25, py + ts * 0.1, ts * 0.5, ts * 0.8)
    this._actorHp(a, px, py, ts)
  }

  /** Barra de vida de un actor, solo si está herido. */
  /**
   * @param {WorldObject} a
   * @param {number} px
   * @param {number} py
   * @param {number} ts
   */
  _actorHp (a, px, py, ts) {
    const p = a.payload
    // El jefe enseña su vida siempre; los demás, solo heridos.
    // `hp` ausente cuenta como herido, como hacía la comparación con undefined.
    if (!p?.max_hp || ((p.hp ?? NaN) >= p.max_hp && p.role !== 'boss')) return
    this._hpBar(px, py, ts, p.hp ?? NaN, p.max_hp, a.type === 'enemy' ? '#e04040' : '#e0a030')
  }

  /** Barra fina sobre la casilla (px, py). */
  /**
   * @param {number} px
   * @param {number} py
   * @param {number} ts
   * @param {number} hp
   * @param {number} max
   * @param {string} color
   */
  _hpBar (px, py, ts, hp, max, color) {
    const ctx = this.ctx
    const w = ts * 0.8
    const x = px + (ts - w) / 2
    const y = py - 4
    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    ctx.fillRect(x - 1, y - 1, w + 2, 5)
    ctx.fillStyle = color
    ctx.fillRect(x, y, w * Math.max(0, hp) / max, 3)
  }
}
