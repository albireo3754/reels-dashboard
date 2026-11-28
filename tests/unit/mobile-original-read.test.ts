import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test, {type TestContext} from 'node:test';

// @ts-expect-error The plain Node bridge is also the production entry point.
import {createOriginalReader, MAX_RANGE_BYTES, originalReadError, READ_TIMEOUT_MS} from '../../scripts/mobile-briefing/media-original.mjs';
// @ts-expect-error The SDK deliberately has no build dependency.
import {LocalObjectStore} from '../../packages/icloud-object-sdk/index.mjs';

const readerScript = resolve('scripts/mobile-briefing/read-object.mjs');

// The bridge distinguishes a stalled read from a missing file; a path in stderr must never be
// forwarded, so only the known codes survive.
test('original read failures keep their code and never carry stderr text', () => {
  const stderr = (text: string) => ({stderr: Buffer.from(text, 'utf8')});
  assert.equal(originalReadError(stderr('SOURCE_CHANGED')), 'SOURCE_CHANGED');
  assert.equal(originalReadError(stderr('NOT_LOCAL\n')), 'NOT_LOCAL');
  assert.equal(originalReadError(stderr('SOURCE_UNAVAILABLE\n')), 'SOURCE_UNAVAILABLE');
  assert.equal(originalReadError(stderr('INVALID_RANGE')), 'SOURCE_CHANGED', 'a moved file reads as changed');
  assert.equal(originalReadError({killed: true, stderr: Buffer.from('')}), 'READ_TIMEOUT');
  assert.equal(originalReadError({signal: 'SIGKILL'}), 'READ_TIMEOUT');
  assert.equal(originalReadError(stderr('/Users/example/Movies/take.mp4: EACCES')), 'SOURCE_UNAVAILABLE');
  assert.equal(originalReadError({message: 'spawn node ENOENT'}), 'SOURCE_UNAVAILABLE');
  assert.equal(originalReadError(undefined), 'SOURCE_UNAVAILABLE');
});

// A job's range is bounded before a process is started, so a bad queue row cannot read the disk.
test('a read is refused without a process when the job is malformed or too long', async () => {
  let started = 0;
  const read = createOriginalReader({
    registry: '/nonexistent/registry.json',
    exec: async () => { started++; return {stdout: Buffer.alloc(0), stderr: Buffer.alloc(0)}; },
  });
  const valid = {object_key: 'a'.repeat(64), etag: '"etag"', range_start: 0, range_end: MAX_RANGE_BYTES - 1};
  for (const job of [
    {...valid, object_key: ''},
    {...valid, etag: ''},
    {...valid, range_start: -1},
    {...valid, range_end: 1.5},
    {...valid, range_end: MAX_RANGE_BYTES},
  ]) {
    await assert.rejects(read(job), {message: 'SOURCE_UNAVAILABLE'});
  }
  assert.equal(started, 0);
});

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'reels-original-read-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const store = new LocalObjectStore();
  const file = join(dir, 'synthetic.mp4');
  const bytes = Buffer.alloc(4096);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255;
  await writeFile(file, bytes);
  const record = await store.register(file);
  const registry = join(dir, 'registry.json');
  await writeFile(registry, JSON.stringify({objects: store.exportRegistry()}), {mode: 0o600});
  return {dir, bytes, record, registry, read: createOriginalReader({registry})};
}

// The real read-object.mjs child process is exercised: argv order, the SDK etag check and the
// exact byte slice the site asked for.
test('the child process returns exactly the requested range', async t => {
  const {bytes, record, read} = await fixture(t);
  const body = await read({object_key: record.key, etag: record.etag, range_start: 10, range_end: 19});
  assert.equal(body.length, 10);
  assert.deepEqual(Buffer.from(body), bytes.subarray(10, 20));

  const tail = await read({object_key: record.key, etag: record.etag, range_start: 4090, range_end: 4095});
  assert.deepEqual(Buffer.from(tail), bytes.subarray(4090));
});

test('a replaced file and a range past the end are reported, not read', async t => {
  const {bytes, dir, record, read} = await fixture(t);
  await writeFile(join(dir, 'synthetic.mp4'), Buffer.concat([bytes, Buffer.from('extra')]));
  await assert.rejects(
    read({object_key: record.key, etag: record.etag, range_start: 0, range_end: 9}).catch(error => {
      throw new Error(originalReadError(error));
    }),
    {message: 'SOURCE_CHANGED'},
  );
  const registry = JSON.parse(await readFile(join(dir, 'registry.json'), 'utf8'));
  const reregistered = await new LocalObjectStore(registry.objects).register(join(dir, 'synthetic.mp4'));
  const fresh = createOriginalReader({registry: join(dir, 'registry.json')});
  await assert.rejects(
    fresh({object_key: reregistered.key, etag: reregistered.etag, range_start: 4100, range_end: 4105}).catch(error => {
      throw new Error(originalReadError(error));
    }),
    {message: 'SOURCE_CHANGED'},
  );
});

test('the read timeout stays inside the site wait window', () => {
  assert.ok(READ_TIMEOUT_MS > 0 && READ_TIMEOUT_MS < 16_000, 'a slow read must answer before the relay gives up');
});
