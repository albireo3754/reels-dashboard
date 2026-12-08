import { WebSocket } from 'undici';

// Only heartbeat and queue reads use the socket. Media, snapshots and job writes
// keep their HTTP streaming, concurrency and retry semantics.
export function createBridgeControl(origin, token, shutdown) {
  const url = new URL('/api/bridge/control', origin);
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  const headers = { 'OAI-Sites-Authorization': 'Bearer ' + token, 'X-Reels-Bridge-Key': token };
  const pending = new Map();
  let current;
  let nextAttempt = 0;
  let backoff = 1000;
  let sequence = 0;

  function disconnect(socket) {
    if (socket !== current) return;
    current = undefined;
    nextAttempt = Date.now() + backoff;
    backoff = Math.min(backoff * 2, 300_000);
    for (const finish of [...pending.values()]) finish(undefined, new Error('Bridge socket disconnected'));
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  }
  shutdown.addEventListener('abort', () => { if (current) disconnect(current); }, { once: true });

  function connect() {
    const socket = new WebSocket(url, { headers });
    current = socket;
    const timer = setTimeout(() => disconnect(socket), 5000);
    socket.addEventListener('open', () => clearTimeout(timer), { once: true });
    socket.addEventListener('error', () => disconnect(socket), { once: true });
    socket.addEventListener('close', () => { clearTimeout(timer); disconnect(socket); }, { once: true });
    socket.addEventListener('message', ({ data }) => {
      if (socket !== current) return;
      try {
        const { id, status, payload } = JSON.parse(data);
        if (!Number.isInteger(status) || status < 200 || status > 599) throw new Error();
        backoff = 1000;
        pending.get(id)?.(Response.json(payload, { status }));
      } catch { disconnect(socket); }
    });
  }

  return function control(route, options = {}) {
    let message;
    if (route === '/api/bridge/heartbeat' && options.method === 'POST') {
      message = { op: 'heartbeat', body: options.body, revision: options.headers?.['X-Reels-Projected-Revision'] ?? '' };
    } else if (!options.method && route === '/api/bridge/preview-jobs') {
      message = { op: 'previews' };
    } else if (!options.method && route === '/api/bridge/jobs') {
      message = { op: 'originals' };
    } else return null;

    shutdown.throwIfAborted();
    options.signal?.throwIfAborted();
    if (!current && Date.now() >= nextAttempt) connect();
    const socket = current;
    // Older Sites deployments and intermittent connectivity retain the HTTP path.
    if (socket?.readyState !== WebSocket.OPEN) return null;
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => disconnect(socket), 15_000);
      const abort = () => finish(undefined, options.signal.reason);
      function finish(response, error) {
        clearTimeout(timer);
        pending.delete(id);
        options.signal?.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(response);
      }
      pending.set(id, finish);
      options.signal?.addEventListener('abort', abort, { once: true });
      try { socket.send(JSON.stringify({ id, ...message })); }
      catch { disconnect(socket); }
    });
  };
}
