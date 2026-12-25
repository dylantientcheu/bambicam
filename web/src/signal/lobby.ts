import { agree, commitment, newKeys, openSecret, sealSecret, type Agreement, type Keys } from './handover';

type Message = { type?: string; code?: string; babies?: string[] };
type Step = { commit?: string; key?: string; secret?: string };
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Handlers {
  control: (message: Message) => void;
  /** Runs one at a time. Throwing cancels the current introduction. */
  step: (step: Step, current: () => boolean) => Promise<void>;
  onDown: () => void;
}

// One reconnecting socket. `current()` goes false once an introduction ends, so
// slow key work from an old request can never answer a newer one.
function openLobby(relay: string, role: 'baby' | 'parent', handlers: Handlers) {
  let stopped = false;
  let ws: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let link = 0;
  let work = Promise.resolve();

  function enqueue(task: (current: () => boolean) => Promise<void>) {
    const id = link;
    const current = () => !stopped && id === link;
    work = work.then(() => (current() ? task(current) : undefined)).catch(() => {
      if (current()) control({ cancel: true });
    });
  }
  function control(message: object) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  function connect() {
    if (stopped) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(relay);
    } catch {
      return handlers.onDown(); // An invalid address in Advanced; editing it starts over.
    }
    ws = socket;
    socket.binaryType = 'arraybuffer';
    const timeout = setTimeout(() => socket.close(), 12_000);
    socket.onopen = () => {
      clearTimeout(timeout);
      control({ lobby: role });
    };
    socket.onmessage = ({ data }) => {
      if (stopped) return;
      try {
        if (typeof data !== 'string') {
          const step = JSON.parse(decoder.decode(data)) as Step;
          enqueue((current) => handlers.step(step, current));
          return;
        }
        const message = JSON.parse(data) as Message;
        attempts = 0;
        if (message.type === 'linked' || message.type === 'ended') link++;
        handlers.control(message);
      } catch {
        socket.close();
      }
    };
    socket.onclose = () => {
      clearTimeout(timeout);
      if (stopped) return;
      link++;
      handlers.onDown();
      retry = setTimeout(connect, Math.min(15_000, 1_000 * 2 ** Math.min(attempts++, 4)) + Math.random() * 500);
    };
  }
  connect();
  return {
    control,
    enqueue,
    send(step: Step) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(encoder.encode(JSON.stringify(step)));
    },
    close() {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    },
  };
}

export interface PairRequest {
  number: string;
  allow: () => void;
  deny: () => void;
}

/** Baby phone: be discoverable, and hand over the secret only after `allow`. */
export function waitForParent(options: {
  relay: string;
  secret: () => string;
  onCode: (code: string | null) => void;
  onRequest: (request: PairRequest | null) => void;
}): () => void {
  let keys: Keys | undefined;
  const lobby = openLobby(options.relay, 'baby', {
    control(message) {
      if (message.type === 'listed') options.onCode(message.code ?? null);
      else if (message.type === 'linked') {
        // A new key per request: a key revealed earlier could be matched.
        keys = undefined;
        lobby.enqueue(async (current) => {
          const fresh = await newKeys();
          const commit = await commitment(fresh.publicKey);
          if (!current()) return;
          keys = fresh;
          lobby.send({ commit });
        });
      } else if (message.type === 'ended') options.onRequest(null);
    },
    async step({ key }, current) {
      const own = keys;
      keys = undefined; // Accept one parent key per request.
      if (!own || !key) throw new Error('Unexpected pairing step.');
      const agreement = await agree(own, own.publicKey, key);
      if (!current()) return;
      lobby.send({ key: own.publicKey });
      options.onRequest({
        number: agreement.number,
        allow: () => lobby.enqueue(async (still) => {
          const secret = await sealSecret(agreement, options.secret());
          if (still()) lobby.send({ secret });
        }),
        deny: () => lobby.control({ cancel: true }),
      });
    },
    onDown() {
      options.onCode(null);
      options.onRequest(null);
    },
  });
  return lobby.close;
}

export type FindState =
  | { step: 'offline' }
  | { step: 'asking' }
  | { step: 'looking'; babies: string[]; problem?: 'gone' | 'busy' | 'slow-down' | 'ended' }
  | { step: 'confirm'; number: string };

/** Parent phone: list baby phones at home, ask one, and receive its secret. */
export function findBaby(options: {
  relay: string;
  onState: (state: FindState) => void;
  onPaired: (secret: string) => void;
}) {
  let babies: string[] = [];
  let looking = true;
  let cancelled = false;
  let commit: string | undefined;
  let keys: Keys | undefined;
  let agreement: Agreement | undefined;
  const show = (problem?: 'gone' | 'busy' | 'slow-down' | 'ended') => {
    looking = true;
    options.onState({ step: 'looking', babies, problem });
  };
  const lobby = openLobby(options.relay, 'parent', {
    control(message) {
      switch (message.type) {
        case 'nearby':
          babies = message.babies ?? [];
          if (looking) show();
          break;
        case 'linked':
          commit = keys = agreement = undefined;
          break;
        case 'gone':
        case 'busy':
        case 'slow-down':
        case 'ended':
          show(cancelled ? undefined : message.type);
      }
    },
    async step(step, current) {
      if (step.commit && !commit) {
        commit = step.commit;
        const fresh = await newKeys();
        if (!current()) return;
        keys = fresh;
        lobby.send({ key: fresh.publicKey });
      } else if (step.key && keys && !agreement) {
        if ((await commitment(step.key)) !== commit) throw new Error('The baby phone changed its key.');
        const agreed = await agree(keys, step.key, keys.publicKey);
        if (!current()) return;
        agreement = agreed;
        options.onState({ step: 'confirm', number: agreed.number });
      } else if (step.secret && agreement) {
        const secret = await openSecret(agreement, step.secret);
        if (!current()) return;
        lobby.close();
        options.onPaired(secret);
      } else throw new Error('Unexpected pairing step.');
    },
    onDown() {
      babies = [];
      looking = true;
      options.onState({ step: 'offline' });
    },
  });
  return {
    close: lobby.close,
    ask(target: string) {
      looking = cancelled = false;
      options.onState({ step: 'asking' });
      lobby.control({ ask: target });
    },
    cancel() {
      cancelled = true;
      lobby.control({ cancel: true });
    },
  };
}
