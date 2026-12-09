import { chunkSize, previewJobPath } from './previews';

// The socket belongs to one authenticated Mac. The shared job queues remain in D1,
// and every frame is answered by the same handler and checks as its HTTPS request.
const maxInFlight = 4;
// A frame is one JSON header line, then the body: at most one relayed preview range.
const maxHeader = 1024;
const maxFrame = maxHeader + chunkSize;
const forwarded = ['content-type', 'x-reels-projected-revision', 'x-reels-source-error'];
const decoder = new TextDecoder();

type Frame = { id: number; method: string; path: string; headers: Record<string, string> };

const allowed = ({ method, path }: Frame) =>
  (method === 'POST' && path === '/api/bridge/heartbeat') ||
  (method === 'GET' && (path === '/api/bridge/preview-jobs' || path === '/api/bridge/jobs')) ||
  (method === 'PUT' && previewJobPath.test(path));

// Workers deliver binary frames as a Blob under the current compatibility date.
async function decode(data: string | ArrayBuffer | Blob) {
  if (typeof data === 'string') throw new Error();
  if ((data instanceof Blob ? data.size : data.byteLength) > maxFrame) throw new RangeError();
  const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  const end = bytes.subarray(0, maxHeader).indexOf(10);
  if (end < 0) throw new Error();
  const frame: Frame = JSON.parse(decoder.decode(bytes.subarray(0, end)));
  if (!allowed(frame) || typeof frame.headers !== 'object') throw new Error();
  return { frame, body: bytes.subarray(end + 1) };
}

export function bridgeControl(request: Request, handleApi: (request: Request) => Promise<Response>) {
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('WebSocket upgrade required', { status: 426 });
  }
  if (request.headers.has('origin')) return new Response(null, { status: 403 });

  const [client, server] = Object.values(new WebSocketPair());
  const base = request.url;
  const key = request.headers.get('X-Reels-Bridge-Key')!;
  const inFlight = new Set<number>();
  server.accept();
  server.addEventListener('message', async ({ data }) => {
    let id: number, inner: Request;
    try {
      const { frame, body } = await decode(data);
      id = frame.id;
      if (!Number.isSafeInteger(id) || id < 1 || inFlight.has(id) || inFlight.size >= maxInFlight) throw new Error();
      const headers = new Headers({ 'X-Reels-Bridge-Key': key });
      for (const name of forwarded) {
        const value = frame.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      inner = new Request(new URL(frame.path, base), {
        method: frame.method, headers, body: frame.method === 'GET' || !body.byteLength ? null : body,
      });
    } catch (error) {
      // 1009 tells the Mac to send preview results over HTTPS instead.
      if (server.readyState === 1) server.close(error instanceof RangeError ? 1009 : 1008, 'Invalid control frame');
      return;
    }
    inFlight.add(id);
    let reply;
    try {
      const response = await handleApi(inner);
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
