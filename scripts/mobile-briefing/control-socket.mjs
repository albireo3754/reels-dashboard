import { WebSocket } from 'undici';

const maxInFlight = 4;
const previewResult = /^\/api\/bridge\/preview-jobs\/[a-f0-9-]{36}$/;

// Heartbeats, queue reads and preview results use the socket. Snapshots,
// original-file reads and job leases keep their HTTP semantics. Every call
// returns null when the caller should use HTTPS instead.
export function createBridgeControl(origin, token, shutdown) {
  const url = new URL('/api/bridge/control', origin);
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  const headers = { 'OAI-Sites-Authorization': 'Bearer ' + token, 'X-Reels-Bridge-Key': token };
  const pending = new Map();
  let current;
  let nextAttempt = 0;
  let backoff = 1000;
  let sequence = 0;
  // A deployment that rejects result frames as too large keeps the HTTPS upload.
  let socketResults = true;

  function disconnect(socket) {
    if (socket !== current) return;
    current = undefined;
    nextAttempt = Date.now() + backoff;
    backoff = Math.min(backoff * 2, 300_000);
    // The request may have reached the Site; every socket operation is safe to repeat over HTTPS.
    for (const finish of [...pending.values()]) finish(null);
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  }
  shutdown.addEventListener('abort', () => { if (current) disconnect(current); }, { once: true });

  function connect() {
    const socket = new WebSocket(url, { headers });
    current = socket;
    const timer = setTimeout(() => disconnect(socket), 5000);
    socket.addEventListener('open', () => clearTimeout(timer), { once: true });
    socket.addEventListener('error', () => disconnect(socket), { once: true });
    socket.addEventListener('close', ({ code }) => {
      clearTimeout(timer);
      if (code === 1009) socketResults = false;
      disconnect(socket);
    }, { once: true });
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

  function encode(route, options) {
    const method = options.method ?? 'GET';
    if (route === '/api/bridge/heartbeat' && method === 'POST') {
      return { op: 'heartbeat', body: options.body, revision: options.headers?.['X-Reels-Projected-Revision'] ?? '' };
    }
    if (route === '/api/bridge/preview-jobs' && method === 'GET') return { op: 'previews' };
    if (route === '/api/bridge/jobs' && method === 'GET') return { op: 'originals' };
    if (socketResults && method === 'PUT' && previewResult.test(route)) {
      const { body = '', headers: { 'Content-Type': type, 'X-Reels-Source-Error': error } = {} } = options;
      const bytes = typeof body === 'string' ? Buffer.from(body) : body;
      return { op: 'preview-result', job: route.slice(route.lastIndexOf('/') + 1), type, error, bytes };
    }
    return null;
  }

  return function control(route, options = {}) {
    const message = encode(route, options);
    if (!message) return null;

    shutdown.throwIfAborted();
    options.signal?.throwIfAborted();
    if (!current && Date.now() >= nextAttempt) connect();
    const socket = current;
    // Older Sites deployments, reconnects and a full socket keep using HTTPS.
    if (socket?.readyState !== WebSocket.OPEN || pending.size >= maxInFlight) return null;
    const id = ++sequence;
    const { bytes, ...header } = message;
    return new Promise((resolve, reject) => {
      // Match the HTTPS request timeout for a 2 MiB result; control messages are small.
      const timer = setTimeout(() => disconnect(socket), bytes ? 30_000 : 15_000);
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
      const text = JSON.stringify({ id, ...header });
      try { socket.send(bytes ? Buffer.concat([Buffer.from(text + '\n'), bytes]) : text); }
      catch { disconnect(socket); }
    });
  };
}
