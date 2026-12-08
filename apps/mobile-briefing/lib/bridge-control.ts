// The socket belongs to one authenticated Mac. The shared job queues remain in D1,
// and every message is answered by the same handler as its HTTPS request.
const maxInFlight = 4;
// A preview result frame is one JSON header line followed by at most one 2 MiB range.
const maxHeader = 1024;
const maxResult = maxHeader + 2 * 1024 * 1024;
const jobId = /^[a-f0-9-]{36}$/;

type Message = { id: number; op: string; revision?: unknown; body?: unknown; job?: unknown; type?: unknown; error?: unknown };

// Newer compatibility dates deliver binary frames as a Blob.
async function decode(data: string | ArrayBuffer | Blob): Promise<{ message: Message; bytes?: Uint8Array<ArrayBuffer> }> {
  if (typeof data === 'string') {
    if (data.length > 4096) throw new RangeError();
    return { message: JSON.parse(data) };
  }
  if ((data instanceof Blob ? data.size : data.byteLength) > maxResult) throw new RangeError();
  const frame = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  const end = frame.subarray(0, maxHeader).indexOf(10);
  if (end < 0) throw new Error();
  return { message: JSON.parse(new TextDecoder().decode(frame.subarray(0, end))), bytes: frame.subarray(end + 1) };
}

function toRequest({ op, revision, body, job, type, error }: Message, bytes: Uint8Array<ArrayBuffer> | undefined, headers: Headers): [string, RequestInit] {
  if (op === 'heartbeat' && !bytes && typeof body === 'string' && typeof revision === 'string') {
    headers.set('Content-Type', 'application/json');
    headers.set('X-Reels-Projected-Revision', revision);
    return ['/api/bridge/heartbeat', { method: 'POST', headers, body }];
  }
  if (op === 'previews' && !bytes) return ['/api/bridge/preview-jobs', { headers }];
  if (op === 'originals' && !bytes) return ['/api/bridge/jobs', { headers }];
  if (op === 'preview-result' && bytes && typeof job === 'string' && jobId.test(job)) {
    if (typeof type === 'string') headers.set('Content-Type', type);
    if (typeof error === 'string') headers.set('X-Reels-Source-Error', error);
    return ['/api/bridge/preview-jobs/' + job, { method: 'PUT', headers, body: bytes.byteLength ? bytes : null }];
  }
  throw new Error();
}

export function bridgeControl(request: Request, handleApi: (request: Request) => Promise<Response>) {
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('WebSocket upgrade required', { status: 426 });
  }
  if (request.headers.has('origin')) return new Response(null, { status: 403 });

  const [client, server] = Object.values(new WebSocketPair());
  const key = request.headers.get('X-Reels-Bridge-Key')!;
  const inFlight = new Set<number>();
  server.accept();
  server.addEventListener('message', async ({ data }) => {
    let id: number, path: string, init: RequestInit;
    try {
      const { message, bytes } = await decode(data);
      id = message.id;
      if (!Number.isSafeInteger(id) || id < 1 || inFlight.has(id) || inFlight.size >= maxInFlight) throw new Error();
      [path, init] = toRequest(message, bytes, new Headers({ 'X-Reels-Bridge-Key': key }));
    } catch (error) {
      // 1009 tells the Mac to send preview results over HTTPS instead.
      if (server.readyState === 1) server.close(error instanceof RangeError ? 1009 : 1008, 'Invalid control frame');
      return;
    }
    inFlight.add(id);
    let reply;
    try {
      const response = await handleApi(new Request(new URL(path, request.url), init));
      reply = { id, status: response.status, payload: await response.json() };
    } catch {
      // A failed handler answers like an HTTP 500 and leaves the connection open.
      reply = { id, status: 500, payload: { error: 'CONTROL_FAILED' } };
    } finally {
      inFlight.delete(id);
    }
    if (server.readyState === 1) server.send(JSON.stringify(reply));
  });
  return new Response(null, { status: 101, webSocket: client });
}
