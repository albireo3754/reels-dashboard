// Exercise the deployed API handler with real Worker, D1 and R2 semantics.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const built = await build({
  stdin: { contents: "import {handleApi} from './lib/api.ts';export default {fetch:handleApi}", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'neutral', conditions: ['workerd','worker','import'],
  external: ['cloudflare:workers'], target: 'es2022',
});
const mf = new Miniflare({ modules: true, script: built.outputFiles[0].text, compatibilityDate: '2026-05-15',
  d1Databases: ['DB'], r2Buckets: ['BUCKET'], bindings: { BRIDGE_SECRET: 'fixture-key' } });
try {
  const db = await mf.getD1Database('DB');
  await db.exec("CREATE TABLE sources (id TEXT, latest_run_id TEXT); CREATE TABLE contents (id TEXT, run_id TEXT); INSERT INTO sources VALUES ('primary-mac','s1'); INSERT INTO contents VALUES ('content:test','s1');");
  const video = Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom-media-sample')]);
  const cover = new Uint8Array([255,216,255,224,0,16]);
  const copy = '## 검토본\n\n최종 장면';
  const base = 'https://site.test/api/';
  const write = base + 'bridge/drafts/content%3Atest', read = base + 'drafts/content%3Atest';
  const service = { 'x-reels-bridge-key': 'fixture-key' };
  async function put(text, headers, url = write, rawVideo = video) {
    const data = new FormData();
    data.set('video',new Blob([rawVideo], { type:'video/mp4' }),'clip.mp4');
    data.set('cover',new Blob([cover], {type:'image/jpeg'}),'cover.jpg');
    data.set('copy',new Blob([text],{type:'text/plain;charset=utf-8'}),'copy.md');
    const encoded=new Response(data);
    return mf.dispatchFetch(url,{method:'PUT',headers:{...service,...headers,'content-type':encoded.headers.get('content-type')},body:await encoded.arrayBuffer()});
  }
  const get = (url, headers={}, method='GET') => mf.dispatchFetch(url,{method,headers:{...service,...headers}});
  const noPrevious = {'If-None-Match':'*'};
  assert.equal((await mf.dispatchFetch(read)).status,401);
  assert.equal((await mf.dispatchFetch(write,{method:'PUT'})).status,401);
  const viewer = { 'oai-authenticated-user-id': 'fixture-owner' };
  assert.equal((await mf.dispatchFetch(write,{method:'PUT',headers:viewer})).status,401);
  assert.equal((await get(read)).status,404);
  assert.equal((await put(copy,{})).status,428);
  assert.equal((await put(copy,noPrevious,write+'-unknown')).status,404);
  assert.equal((await put(copy,noPrevious,write,Buffer.from('not a movie'))).status,415);
  assert.equal((await put('x'.repeat(65537),noPrevious)).status,413);
  const first = await put(copy,noPrevious);
  assert.equal(first.status,200,await first.clone().text());
  const {revision,unchanged}=await first.json();
  assert.equal(unchanged,false);
  assert.match(revision,/^[a-f0-9]{64}$/);
  assert.equal((await (await put(copy,noPrevious)).json()).unchanged,true);
  const manifest=await (await get(read)).json();
  assert.equal(manifest.revision,revision);
  assert.equal(manifest.copy,copy);
  assert.equal((await mf.dispatchFetch(read,{headers:viewer})).status,200);
  const conflict = await put('different',noPrevious);
  assert.equal(conflict.status,412);
  assert.equal((await conflict.json()).revision,revision);
  assert.equal(manifest.video.bytes,video.length);
  assert.equal(manifest.hasCover,true);
  assert.deepEqual(new Uint8Array(await (await get(read+'/cover')).arrayBuffer()),cover);
  const range=await get(read+'/video?v='+revision,{Range:'bytes=2-6'});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('content-range'),`bytes 2-6/${video.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),video.subarray(2,7));
  assert.equal((await get(read+'/video',{Range:'bytes=9999-'})).status,416);
  assert.equal((await get(read+'/video',{},'HEAD')).headers.get('content-length'),String(video.length));
  const condition={'If-Match':'"'+revision+'"'};
  const edits=await Promise.all([put('two',condition),put('three',condition)]);
  assert.deepEqual(edits.map(r=>r.status).sort(),[200,412]);
  assert.equal((await get(read+'/video?v='+revision)).status,409);
  assert.equal((await (await mf.getR2Bucket('BUCKET')).list()).objects.length,1);
  await db.prepare("UPDATE sources SET latest_run_id='s2'").run();
  assert.equal((await get(read+'/video')).status,404);
  console.log('Card draft upload, auth, conditional replacement, integrity, ranges and current snapshot passed.');
} finally { await mf.dispose(); }
