import { randomBytes, randomInt } from 'node:crypto';

const RATE_WINDOW_MS = 60_000;

// The lobby introduces phones that have not paired yet. It lists waiting baby
// phones to parents behind the same public address, and passes a few opaque
// messages between one parent and one baby. It learns no pairing secret.
export function createLobby({ send, maxBabies, maxBabiesPerSource, maxAsksPerSource, linkTimeoutMs }) {
  const ids = new Map();
  const codes = new Map();
  const tell = (ws, message) => send(ws, JSON.stringify(message));

  function announce(source) {
    const nearby = [...(source.babies ?? [])].map((ws) => ws.lobby.id);
    for (const parent of source.parents ?? []) tell(parent, { type: 'nearby', babies: nearby });
  }
  function unlink(ws) {
    const { peer, linkTimer } = ws.lobby;
    if (!peer) return;
    clearTimeout(linkTimer);
    for (const side of [ws, peer]) {
      side.lobby.peer = undefined;
      side.waitForPeer();
      tell(side, { type: 'ended' });
    }
  }
  function ask(ws, target) {
    const { source } = ws.lobby;
    const now = performance.now();
    if (!source.askWindow || now - source.askWindow >= RATE_WINDOW_MS) {
      source.askWindow = now;
      source.asks = 0;
    }
    // Codes are short, so bound guessing across every socket of one source.
    if (++source.asks > maxAsksPerSource) return tell(ws, { type: 'slow-down' });
    const listed = ids.get(target);
    const baby = codes.get(target) ?? (listed?.lobby.source === source ? listed : undefined);
    if (!baby) return tell(ws, { type: 'gone' });
    if (baby.lobby.peer) return tell(ws, { type: 'busy' });
    const linkTimer = setTimeout(() => unlink(ws), linkTimeoutMs);
    linkTimer.unref();
    for (const [side, peer] of [[ws, baby], [baby, ws]]) {
      side.stopWaiting();
      Object.assign(side.lobby, { peer, linkTimer });
      tell(side, { type: 'linked' });
    }
  }

  return {
    enter(ws, role, source) {
      ws.lobby = { role, source };
      if (role === 'parent') {
        (source.parents ??= new Set()).add(ws);
        tell(ws, { type: 'nearby', babies: [...(source.babies ?? [])].map((baby) => baby.lobby.id) });
      } else {
        source.babies ??= new Set();
        if (codes.size >= maxBabies || source.babies.size >= maxBabiesPerSource)
          return ws.close(1013, 'Relay busy');
        let code;
        do code = String(randomInt(10_000)).padStart(4, '0'); while (codes.has(code));
        Object.assign(ws.lobby, { id: randomBytes(16).toString('hex'), code });
        ids.set(ws.lobby.id, ws);
        codes.set(code, ws);
        source.babies.add(ws);
        tell(ws, { type: 'listed', code });
        announce(source);
      }
      ws.waitForPeer();
    },
    message(ws, data, binary) {
      const { peer, role } = ws.lobby;
      if (binary) {
        if (data.length > 512) return ws.close(1008, 'Invalid lobby message');
        if (peer) send(peer, data, true);
        return;
      }
      let message;
      try {
        message = data.length <= 128 ? JSON.parse(data.toString()) : null;
      } catch { /* Rejected below. */ }
      if (message?.cancel === true) return unlink(ws);
      if (role !== 'parent' || typeof message?.ask !== 'string' || !/^([a-f0-9]{32}|\d{4})$/.test(message.ask))
        return ws.close(1008, 'Invalid lobby message');
      if (!peer) ask(ws, message.ask);
    },
    leave(ws) {
      if (!ws.lobby) return;
      unlink(ws);
      ws.stopWaiting();
      const { source, id, code } = ws.lobby;
      source.parents?.delete(ws);
      if (!source.babies?.delete(ws)) return;
      ids.delete(id);
      codes.delete(code);
      announce(source);
    },
  };
}
