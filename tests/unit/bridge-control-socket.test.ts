import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// @ts-expect-error The plain Node bridge is also the production entry point.
import { createBridgeControl } from '../../scripts/mobile-briefing/control-socket.mjs';

// Accepts the upgrade, then lets each test decide how the first frame ends the socket.
async function fakeSite(onFrame: (socket: Socket) => void) {
  const server = createServer();
  server.on('upgrade', (req, socket: Socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.once('data', () => onFrame(socket));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: new URL('http://127.0.0.1:' + (server.address() as AddressInfo).port) };
}

async function opened(control: (route: string, options?: object) => Promise<Response | null> | null) {
  for (let i = 0; i < 100; i++) {
    const call = control('/api/bridge/preview-jobs');
    if (call) return call;
    await sleep(10);
  }
  assert.fail('socket did not open');
}

test('a dropped control socket hands pending requests back to HTTPS', async () => {
  const { server, origin } = await fakeSite(socket => socket.destroy());
  const shutdown = new AbortController();
  try {
    const control = createBridgeControl(origin, { 'X-Reels-Bridge-Key': 'synthetic' }, shutdown.signal);
    assert.equal(await opened(control), null);
    assert.equal(control('/api/bridge/preview-jobs'), null, 'reconnect waits for its backoff');
  } finally {
    shutdown.abort();
    server.close();
  }
});

test('a Site that closes with 1009 keeps preview results on HTTPS', async t => {
  const { server, origin } = await fakeSite(socket => socket.end(Buffer.from([0x88, 0x02, 0x03, 0xf1])));
  const shutdown = new AbortController();
  const result = { method: 'PUT', body: new Uint8Array(1), headers: { 'Content-Type': 'application/octet-stream' } };
  try {
    const control = createBridgeControl(origin, { 'X-Reels-Bridge-Key': 'synthetic' }, shutdown.signal);
    assert.equal(await opened(control), null);
    const now = Date.now() + 1000;
    t.mock.method(Date, 'now', () => now);
    assert.equal(control('/api/bridge/preview-jobs/00000000-0000-4000-8000-000000000000', result), null);
    assert.notEqual(await opened(control), undefined, 'control messages reconnect');
  } finally {
    shutdown.abort();
    server.close();
  }
});

test('a 500 on a still-open socket falls back to HTTPS with backoff',async()=>{
 const {server,origin}=await fakeSite(socket=>{
  const data=Buffer.from(JSON.stringify({id:1,status:500,payload:{error:'REQUEST_FAILED'}}));
  socket.write(Buffer.concat([Buffer.from([0x81,data.length]),data]));
  socket.on('data',()=>socket.destroy());
 });
 const shutdown=new AbortController();
 try{
  const control=createBridgeControl(origin,{},shutdown.signal);
  assert.equal(await opened(control),null);
  assert.equal(control('/api/bridge/jobs'),null);
 }finally{shutdown.abort();server.close();}
});
