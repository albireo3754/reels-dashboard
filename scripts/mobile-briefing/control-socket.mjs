import { WebSocket } from 'undici';

const maxInFlight = 4;
const previewResult = /^\/api\/bridge\/preview-jobs\/[a-f0-9-]{36}$/;
const forwarded = ['content-type', 'x-reels-projected-revision', 'x-reels-source-error'];

// Heartbeats, queue reads and preview results use the socket. Snapshots,
// original-file reads and job leases keep their HTTP semantics. Every call
// returns null when the caller should use HTTPS instead.
export function createBridgeControl(origin, headers, shutdown) {
  const url = new URL('/api/bridge/control', origin);
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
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
        // A live but exhausted Worker socket can return 5xx indefinitely.
        // Retry safe routed calls over HTTPS and start a fresh connection.
        if (status >= 500) return disconnect(socket);
        backoff = 1000;
        pending.get(id)?.(Response.json(payload, { status }));
      } catch { disconnect(socket); }
    });
  }

  function routed(route, method) {
    if (method === 'POST') return route === '/api/bridge/heartbeat';
    if (method === 'GET') return route === '/api/bridge/preview-jobs' || route === '/api/bridge/jobs';
    return method === 'PUT' && socketResults && previewResult.test(route);
  }

  return function control(route, options = {}) {
    const method = options.method ?? 'GET';
    if (!routed(route, method)) return null;

    shutdown.throwIfAborted();
    options.signal?.throwIfAborted();
    if (!current && Date.now() >= nextAttempt) connect();
    const socket = current;
    // Older Sites deployments, reconnects and a full socket keep using HTTPS.
    if (socket?.readyState !== WebSocket.OPEN || pending.size >= maxInFlight) return null;
    const id = ++sequence;
    const given = new Headers(options.headers);
    const frameHeaders = Object.fromEntries(forwarded.filter(name => given.has(name)).map(name => [name, given.get(name)]));
    const header = Buffer.from(JSON.stringify({ id, method, path: route, headers: frameHeaders }) + '\n');
    const body = options.body ?? '';
    return new Promise((resolve, reject) => {
      // Match the HTTPS request timeout for a 2 MiB result; control messages are small.
      const timer = setTimeout(() => disconnect(socket), method === 'PUT' ? 30_000 : 15_000);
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
      try { socket.send(Buffer.concat([header, typeof body === 'string' ? Buffer.from(body) : body])); }
      catch { disconnect(socket); }
    });
  };
}
