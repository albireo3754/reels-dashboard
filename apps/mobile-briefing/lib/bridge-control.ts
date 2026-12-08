// The socket belongs to one authenticated Mac. The shared job queues remain in D1.
export function bridgeControl(request: Request, handleApi: (request: Request) => Promise<Response>) {
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('WebSocket upgrade required', { status: 426 });
  }
  if (request.headers.has('origin')) return new Response(null, { status: 403 });

  const [client, server] = Object.values(new WebSocketPair());
  const inFlight = new Set<number>();
  server.accept();
  server.addEventListener('message', async ({ data }) => {
    if (typeof data !== 'string' || data.length > 4096) {
      server.close(1009, 'Invalid control frame');
      return;
    }
    try {
      const { id, op, revision, body } = JSON.parse(data);
      if (!Number.isSafeInteger(id) || id < 1 || inFlight.has(id) || inFlight.size >= 4) {
        server.close(1008, 'Invalid request');
        return;
      }
      let path: string;
      const headers = new Headers({ 'X-Reels-Bridge-Key': request.headers.get('X-Reels-Bridge-Key')! });
      const init: RequestInit = { headers };
      switch (op) {
        case 'heartbeat':
          path = '/api/bridge/heartbeat';
          if (typeof body !== 'string' || typeof revision !== 'string') throw new Error();
          headers.set('Content-Type', 'application/json');
          headers.set('X-Reels-Projected-Revision', revision);
          init.method = 'POST';
          init.body = body;
          break;
        case 'previews': path = '/api/bridge/preview-jobs'; break;
        case 'originals': path = '/api/bridge/jobs'; break;
        default: throw new Error();
      }
      inFlight.add(id);
      try {
        const response = await handleApi(new Request(new URL(path, request.url), init));
        if (server.readyState === 1) server.send(JSON.stringify({ id, status: response.status, payload: await response.json() }));
      } finally {
        inFlight.delete(id);
      }
    } catch {
      if (server.readyState === 1) server.close(1008, 'Invalid control request');
    }
  });
  return new Response(null, { status: 101, webSocket: client });
}
