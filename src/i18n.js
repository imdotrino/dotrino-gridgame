// Bilingüe es/en (CONVENCIONES §9). Español neutro / tuteo, SIN voseo.
// Lenguaje llano (§9.1): nombramos lo que el jugador ve, no la implementación
// (nada de "proxy", "peer", "pubkey" ni "store" en la pantalla).
//
// El idioma lo MANDA el <dotrino-topbar>: él persiste 'dotrino.lang' y avisa con
// el evento 'dotrino-lang'. Aquí solo reflejamos su valor; la app no tiene
// toggle propio ni clave propia.

export const LANG_KEY = 'dotrino.lang'

/** @typedef {'es' | 'en'} Lang */

/** @returns {Lang} */
export function detectLang () {
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (saved === 'es' || saved === 'en') return saved
  } catch (_) {}
  return (navigator.language || 'es').toLowerCase().startsWith('en') ? 'en' : 'es'
}

export const messages = {
  es: {
    // Línea de estado bajo las teclas: en qué anda la partida. Antes terminaba
    // en un trozo de la llave del jugador ("pk=…"), que ni se entiende (§9.1) ni
    // se veía bien (salía el JSON en crudo). Basta con decir si hay conexión.
    status: {
      booting: 'iniciando…',
      identity: 'preparando tu perfil…',
      connecting: 'conectando…',
      online: 'en línea',
      offline: 'sin conexión',
      soloNoVault: 'partida de un jugador: sin tu perfil no se juega en red',
      saveFailed: 'no se puede guardar dónde estás: al recargar volverás al inicio',
    },
    // Cuando a alguien no se le puede mandar nada porque no hay con qué protegerlo.
    // Se dice en vez de callarlo: si no, ese jugador parece estar y no recibe nada.
    unreachable: {
      head: (/** @type {number} */ n) => (n === 1 ? 'Un jugador no recibe lo tuyo:' : `${n} jugadores no reciben lo tuyo:`),
      'no-encpub': 'su app todavía no publica con qué protegerlo.',
      'encpub-unverified': 'lo que llegó de él no cuadra con su perfil.',
      'no-encpub-support': 'el servidor por el que pasa la partida es antiguo.',
      'no-peer-identity': 'aún no ha dicho quién es.',
      unknown: 'no se pudo proteger el envío.',
    },
    // Recordatorio de teclas. Las letras (WASD, Q, E, F, T) son las teclas
    // físicas: no se traducen, solo lo que hace cada una.
    life: {
      defeated: 'Te derrotaron',
      respawnIn: 'reapareces en el punto de partida',
      protected: (/** @type {number} */ n) => `protegido ${n} s`,
    },
    hint: {
      move: 'moverte',
      rock: 'poner roca',
      merchant: 'poner mercader',
      attack: 'atacar',
      tiles: 'ver dibujos',
    },
    roster: {
      title: 'Jugadores',
      open: 'Ver su perfil',
    },
    // El directo de TikTok: el tuyo (chat y regalos) o el de otro jugador (enlazar tu TikTok).
    craft: {
      open: 'Craftear',
      close: 'Cerrar',
      with: (/** @type {string} */ s) => `Con lo regalado en el directo de @${s}`,
      material: (/** @type {number} */ n) => `${n} de material`,
      weapons: (/** @type {number} */ n) => n === 1 ? '1 arma' : `${n} armas`,
      groups: /** @type {Record<string, string>} */ ({ build: 'Para el mapa', monster: 'Monstruos', weapon: 'Armas' }),
      names: /** @type {Record<string, string>} */ ({ wall: 'Muro', flowers: 'Flores', mushroom: 'Hongo', bush: 'Arbusto', tree: 'Árbol', teleporter: 'Teletransportador', minion: 'Esbirro', leader: 'Líder', boss: 'Jefe', sword: 'Espada', fine_sword: 'Espada fina', legend_sword: 'Espada legendaria' }),
      done: (/** @type {string} */ n) => `Hecho: ${n}`,
      notEnough: 'No te alcanza el material de ese directo.',
      blocked: 'Ahí no cabe: mira hacia una casilla libre.',
      failed: 'No se pudo craftear. Inténtalo otra vez.',
    },
    live: {
      title: (/** @type {string} */ s) => `Directo de @${s}`,
      waiting: 'Tu directo de TikTok',
      onAir: 'en el aire',
      offAir: 'no está en el aire',
      sent: (/** @type {number} */ n, /** @type {string} */ name) => `envió ${n}× ${name}`,
      follow: 'te sigue',
      share: 'compartió el directo',
      linkedBadge: 'Dotrino',
      linkBtn: (/** @type {string} */ s) => `Enlazar mi TikTok (directo de @${s})`,
      unlink: 'Quitar el enlace',
      codeHint: (/** @type {string} */ s) => `Escribe este código en el chat del directo de @${s}. Vale 5 minutos.`,
      linked: (/** @type {string} */ u) => `Tu TikTok @${u} quedó enlazado con tu perfil.`,
      unlinked: 'Quitaste el enlace con tu TikTok.',
      nothingToUnlink: 'No tenías un TikTok enlazado en este directo.',
      error: 'No se pudo. Inténtalo otra vez.',
      received: (/** @type {number} */ n, /** @type {string} */ name, /** @type {string} */ s) => `Tu regalo en el directo de @${s} ya está en tu inventario: ${n}× ${name}`,
      inventory: 'Inventario',
      signedBy: (/** @type {string} */ s) => `Regalo en el directo de @${s}, firmado por su cuenta`,
    },
    // Tablero de dibujos: sirve para copiar la posición de un dibujo del mapa.
    picker: {
      tile: 'dibujo',
      copy: 'pulsa para copiar',
      close: 'ESC para cerrar',
    },
    // Datos de la partida dibujados sobre el mundo.
    hud: {
      pos: 'posición',
      seed: 'mundo',
      objects: 'objetos',
      own: 'tuyos',
      others: 'de otros',
      saved: 'guardados',
      total: 'total',
    },
  },
  en: {
    status: {
      booting: 'starting…',
      identity: 'setting up your profile…',
      connecting: 'connecting…',
      online: 'online',
      offline: 'offline',
      soloNoVault: 'single player: without your profile there is no online play',
      saveFailed: 'your position cannot be saved: reloading takes you back to the start',
    },
    unreachable: {
      head: (/** @type {number} */ n) => (n === 1 ? 'One player is not getting what you do:' : `${n} players are not getting what you do:`),
      'no-encpub': 'their app does not publish what it takes to protect it yet.',
      'encpub-unverified': 'what came from them does not match their profile.',
      'no-encpub-support': 'the server you go through is an old one.',
      'no-peer-identity': 'they have not said who they are yet.',
      unknown: 'the message could not be protected.',
    },
    life: {
      defeated: 'You were defeated',
      respawnIn: 'you will reappear at the starting point',
      protected: (/** @type {number} */ n) => `protected ${n} s`,
    },
    hint: {
      move: 'to move',
      rock: 'place rock',
      merchant: 'place merchant',
      attack: 'attack',
      tiles: 'browse tiles',
    },
    roster: {
      title: 'Players',
      open: 'View their profile',
    },
    craft: {
      open: 'Craft',
      close: 'Close',
      with: (/** @type {string} */ s) => `With your gifts on @${s}'s live`,
      material: (/** @type {number} */ n) => `${n} material`,
      weapons: (/** @type {number} */ n) => n === 1 ? '1 weapon' : `${n} weapons`,
      groups: /** @type {Record<string, string>} */ ({ build: 'For the map', monster: 'Monsters', weapon: 'Weapons' }),
      names: /** @type {Record<string, string>} */ ({ wall: 'Wall', flowers: 'Flowers', mushroom: 'Mushroom', bush: 'Bush', tree: 'Tree', teleporter: 'Teleporter', minion: 'Minion', leader: 'Leader', boss: 'Boss', sword: 'Sword', fine_sword: 'Fine sword', legend_sword: 'Legendary sword' }),
      done: (/** @type {string} */ n) => `Done: ${n}`,
      notEnough: 'Not enough material from that live.',
      blocked: 'It does not fit there: face a free tile.',
      failed: 'Could not craft. Try again.',
    },
    live: {
      title: (/** @type {string} */ s) => `@${s} live`,
      waiting: 'Your TikTok live',
      onAir: 'on air',
      offAir: 'not on air',
      sent: (/** @type {number} */ n, /** @type {string} */ name) => `sent ${n}× ${name}`,
      follow: 'follows you',
      share: 'shared the live',
      linkedBadge: 'Dotrino',
      linkBtn: (/** @type {string} */ s) => `Link my TikTok (@${s} live)`,
      unlink: 'Remove the link',
      codeHint: (/** @type {string} */ s) => `Type this code in the chat of @${s}'s live. It lasts 5 minutes.`,
      linked: (/** @type {string} */ u) => `Your TikTok @${u} is now linked to your profile.`,
      unlinked: 'You removed the link to your TikTok.',
      nothingToUnlink: 'You had no TikTok linked on this live.',
      error: 'That did not work. Try again.',
      received: (/** @type {number} */ n, /** @type {string} */ name, /** @type {string} */ s) => `Your gift on @${s}'s live is in your inventory: ${n}× ${name}`,
      inventory: 'Inventory',
      signedBy: (/** @type {string} */ s) => `Gift on @${s}'s live, signed by their account`,
    },
    picker: {
      tile: 'tile',
      copy: 'click to copy',
      close: 'ESC to close',
    },
    hud: {
      pos: 'position',
      seed: 'world',
      objects: 'objects',
      own: 'yours',
      others: 'others',
      saved: 'saved',
      total: 'total',
    },
  },
}
