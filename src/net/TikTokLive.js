// El directo de TikTok en la partida (agente `dotrino-tiktok-live`, contrato en su
// src/protocol.js).
//
// Dos papeles, según de quién es el agente:
//   · el MÍO (un aparato de mi cuenta con la etiqueta `tiktok-live`): me suscribo y veo el chat
//     y los regalos de mi directo. Y se lo digo a los demás jugadores (`live_agent`).
//   · el de OTRO jugador (me lo dijo él): puedo enlazar mi cuenta de TikTok con mi perfil.
//     Pido un código, lo escribo en el chat de su directo, y el agente lo ve. Me suscribo
//     también a ese agente: me manda SOLO mis regalos, cada uno con su recibo firmado por la
//     cuenta del que transmite, y entra en MI inventario (`onGift`, src/inventory.js).
//
// Lo que llega solo se cree si viene de un agente que conozco. Cada petición va firmada por mi
// cuenta y dirigida a ESE agente (`signedFor`), para que sepa de qué perfil es.

import { listAgentsByLabel } from '@dotrino/remote-agent/discover'
import { signedFor } from '@dotrino/identity/assertion'

export const LABEL = 'tiktok-live'
const SUBSCRIBE_EVERY_MS = 60 * 1000
const FEED_MAX = 40
/** @param {string} agent */
const audienceOf = (agent) => 'dotrino-tiktok-live:' + agent

/**
 * @typedef {import('../types').LiveEvent} LiveEvent
 * @typedef {import('../types').AgentMessage} AgentMessage
 * @typedef {import('../inventory.js').GiftReceipt} GiftReceipt
 * @typedef {{ id: number, ev: LiveEvent, linked: boolean }} FeedItem
 * @typedef {{ agent: string, streamer: string,
 *   phase: 'asking' | 'code' | 'linked' | 'unlinking' | 'unlinked' | 'error', code?: string, uniqueId?: string, removed?: number }} Linking
 * @typedef {{ mine: { agent: string, streamer: string | null, connected: boolean } | null,
 *   feed: FeedItem[], others: { agent: string, streamer: string }[], linking: Linking | null }} LiveState
 */

export class TikTokLive {
  /**
   * @param {{ link: import('./PeerLink.js').PeerLink, identity: import('@dotrino/identity').Identity, onChange: (s: LiveState) => void,
   *   onGift?: (receipt: GiftReceipt, agent: string) => void }} o
   */
  constructor ({ link, identity, onChange, onGift }) {
    this.link = link
    this.identity = identity
    this.onChange = onChange
    this.onGift = onGift || (() => {})
    /** @type {LiveState['mine']} */
    this.mine = null
    /** @type {FeedItem[]} */
    this.feed = []
    /** @type {Map<string, { agent: string, streamer: string }>} jugador → su directo */
    this.others = new Map()
    /** @type {Linking | null} */
    this.linking = null
    this._seq = 0
    /** @type {ReturnType<typeof setInterval> | null} */
    this._timer = null
  }

  async start () {
    /** @type {string | null} */
    let agent = null
    try {
      const list = await listAgentsByLabel(this.identity, LABEL, { fresh: false })
      agent = list[0]?.sub || null
    } catch (e) {
      // Sin acta no se sabe si hay agente: no es «no hay», pero la partida sigue sin directo.
      console.warn('[gridgame] could not look for a TikTok live agent', e)
    }
    this._timer = setInterval(() => this._subscribe(), SUBSCRIBE_EVERY_MS)
    if (!agent) return
    this.mine = { agent, streamer: null, connected: false }
    this._subscribe()
    this._changed()
  }

  stop () { if (this._timer) clearInterval(this._timer) }

  /** @param {string} agent @param {string} op */
  async _signed (agent, op) {
    return signedFor(this.identity, { aud: audienceOf(agent), fields: { op } })
  }

  /** A mi agente y a los de los directos de los demás: cada uno me manda lo que me toca. */
  _subscribe () {
    const agents = new Set([...(this.mine ? [this.mine.agent] : []), ...[...this.others.values()].map((o) => o.agent)])
    for (const agent of agents) this._subscribeTo(agent)
  }

  /** @param {string} agent */
  _subscribeTo (agent) {
    this._signed(agent, 'tiktok-live-subscribe')
      .then((req) => this.link.sendToAgent(agent, { type: 'tiktok_live_subscribe', req }))
      .catch((e) => console.warn('[gridgame] could not reach a TikTok live agent', e))
  }

  /** @param {import('../types').NetEvent} e */
  handle (e) {
    if (e.kind === 'live-agent') {
      if (this.mine && e.agent === this.mine.agent) return
      const known = [...this.others.values()].some((o) => o.agent === e.agent)
      this.others.set(e.pk, { agent: e.agent, streamer: e.streamer })
      if (!known) this._subscribeTo(e.agent)
      this._changed()
    } else if (e.kind === 'peer-offline') {
      if (this.others.delete(e.pk)) this._changed()
    } else if (e.kind === 'tiktok') {
      this._fromAgent(e.from, e.msg)
    }
  }

  /** @param {string | null} from @param {AgentMessage} msg */
  _fromAgent (from, msg) {
    if (!from) return
    const mine = this.mine && from === this.mine.agent ? this.mine : null
    const other = mine ? null : [...this.others.values()].find((o) => o.agent === from) || null
    const linking = this.linking && from === this.linking.agent ? this.linking : null
    if (!mine && !other && !linking) return

    // Un regalo MÍO en el directo de otro (el agente solo me manda los míos), con su recibo.
    if (other && msg.type === 'tiktok_live_event' && msg.ev?.kind === 'gift' && msg.receipt) {
      this.onGift(msg.receipt, from)
      return
    }
    if (!mine && !linking) return
    if (mine && msg.type === 'tiktok_live_event' && msg.receipt) this.onGift(msg.receipt, from)

    if (mine && msg.type === 'tiktok_live_status') {
      mine.streamer = typeof msg.streamer === 'string' ? msg.streamer : mine.streamer
      mine.connected = !!msg.connected
      if (mine.streamer) this.link.setLiveAgent({ agent: mine.agent, streamer: mine.streamer })
    } else if (mine && msg.type === 'tiktok_live_event' && msg.ev?.user) {
      if (msg.ev.kind === 'like' || msg.ev.kind === 'member') return
      this.feed = [{ id: ++this._seq, ev: msg.ev, linked: typeof msg.profile === 'string' }, ...this.feed].slice(0, FEED_MAX)
    } else if (linking && msg.type === 'tiktok_link_code' && typeof msg.code === 'string') {
      this.linking = { ...linking, phase: 'code', code: msg.code }
    } else if (linking && msg.type === 'tiktok_linked') {
      this.linking = { ...linking, phase: 'linked', uniqueId: String(msg.uniqueId || '') }
    } else if (linking && msg.type === 'tiktok_unlinked') {
      this.linking = { ...linking, phase: 'unlinked', removed: Number(msg.removed) || 0 }
    } else if (linking && msg.type === 'tiktok_error') {
      console.warn('[gridgame] TikTok live agent said no', msg)
      this.linking = { ...linking, phase: 'error' }
    } else return
    this._changed()
  }

  /** @param {{ agent: string, streamer: string }} live */
  async requestLink (live) {
    this.linking = { ...live, phase: 'asking' }
    this._changed()
    try {
      const req = await this._signed(live.agent, 'tiktok-link')
      await this.link.sendToAgent(live.agent, { type: 'tiktok_link_request', req })
    } catch (e) {
      console.warn('[gridgame] could not ask for a TikTok link code', e)
      this.linking = { ...live, phase: 'error' }
      this._changed()
    }
  }

  /** @param {{ agent: string, streamer: string }} live */
  async unlink (live) {
    this.linking = { ...live, phase: 'unlinking' }
    this._changed()
    try {
      const req = await this._signed(live.agent, 'tiktok-unlink')
      await this.link.sendToAgent(live.agent, { type: 'tiktok_unlink', req })
    } catch (e) {
      console.warn('[gridgame] could not undo the TikTok link', e)
      this.linking = { ...live, phase: 'error' }
      this._changed()
    }
  }

  _changed () {
    this.onChange({ mine: this.mine ? { ...this.mine } : null, feed: this.feed, others: [...new Map([...this.others.values()].map((o) => [o.agent, o])).values()], linking: this.linking })
  }
}
