// Original-file relay checks: the real lib/api.ts runs inside workerd (Miniflare) with an
// in-memory D1 and R2, and a fake bridge that never touches a real file. Run: npm run test:media
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

const root=path.resolve(import.meta.dirname,'..');
const bundled=(await build({stdin:{contents:"import {handleApi} from './lib/api.ts';export default {fetch:req=>handleApi(req)};",resolveDir:root,loader:'ts'},bundle:true,write:false,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','import'],external:['cloudflare:workers'],target:'es2022',logLevel:'silent'})).outputFiles[0].text;
const migrations=[];
for(const file of (await readdir(path.join(root,'drizzle'))).filter(file=>file.endsWith('.sql')).sort())migrations.push(...(await readFile(path.join(root,'drizzle',file),'utf8')).split('--> statement-breakpoint').map(statement=>statement.trim()).filter(Boolean));

const ORIGIN='http://sites.local.test',KEY='bridge-media-key',VIEWER='viewer-1a2b',OTHER='someone-else-4c5d';
const contentId='relay-qa',contentId2='relay-qa-next';
const photoId='a'.repeat(64),videoId='b'.repeat(64),archiveId='c'.repeat(64),folderId='d'.repeat(64),goneId='e'.repeat(64);
const photoKey='1'.repeat(64),videoKey='2'.repeat(64),archiveKey='3'.repeat(64),folderKey='4'.repeat(64),goneKey='5'.repeat(64);
const chunkSize=2*1024*1024;
const etagFor=key=>'etag-'+key.slice(0,6);
const httpEtagFor=key=>'"'+etagFor(key)+'"';
const seq=(length,seed)=>{const bytes=new Uint8Array(length);for(let i=0;i<length;i++)bytes[i]=(i*31+seed)&255;return bytes;};
const photo=seq(700_000,7),video=seq(5_000_000,13),archive=seq(4_096,29);
const bytesFor=key=>key===photoKey?photo:key===videoKey?video:key===archiveKey?archive:new Uint8Array(0);

const instances=[];const checks=[];const ok=name=>{checks.push(name);console.error('· '+name);};
async function boot(vars={}){
 const mf=new Miniflare({modules:true,script:bundled,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'media-relay-test'},r2Buckets:['BUCKET'],bindings:{BRIDGE_SECRET:KEY,MEDIA_READS_ENABLED:'true',...vars},handleRuntimeStdio(){}});
 instances.push(mf);
 const db=await mf.getD1Database('DB');const bucket=await mf.getR2Bucket('BUCKET');
 for(const statement of migrations)await db.prepare(statement).run();
 const call=(method,route,{user,headers={},body,raw,origin=ORIGIN,site='same-origin'}={})=>{
  const h={...headers};
  if(user)h['oai-authenticated-user-id']=user;
  if(method!=='GET'&&method!=='HEAD'){if(origin)h.origin=origin;if(site)h['sec-fetch-site']=site;if(!h['content-type'])h['content-type']='application/json';}
  return mf.dispatchFetch(ORIGIN+route,{method,headers:h,body:method==='GET'||method==='HEAD'?undefined:raw??(body===undefined?undefined:JSON.stringify(body))});
 };
 const json=async(...args)=>{const r=await call(...args);const text=await r.text();let data=null;try{data=JSON.parse(text);}catch{}return {status:r.status,data,text,headers:r.headers};};
 const bridge=(method,route,options={})=>json(method,route,{...options,headers:{'x-reels-bridge-key':KEY,...options.headers},origin:null,site:null});
 return {mf,db,bucket,json,bridge,call};
}
const asset=(id,objectKey,label,mimeType,{isDirectory=false,available=true,bytes=0,owner=contentId}={})=>({id,contentId:owner,objectKey,role:'footage',label,fileName:label,mimeType,bytes,isDirectory,available,itemCount:isDirectory?3:null,etag:etagFor(objectKey)});
function snapshot(revision,{withVideo=true}={}){
 const assets=[
  asset(photoId,photoKey,'합성 사진.jpg','image/jpeg',{bytes:photo.length}),
  asset(archiveId,archiveKey,'합성 자료.zip','application/zip',{bytes:archive.length}),
  asset(folderId,folderKey,'합성 폴더','video/mp4',{isDirectory:true}),
  asset(goneId,goneKey,'지운 사진.heic','image/heic',{available:false,bytes:9000}),
 ];
 if(withVideo)assets.unshift(asset(videoId,videoKey,'합성 영상.mp4','video/mp4',{bytes:video.length}));
 return {sourceId:'primary-mac',sourceLabel:'합성 Mac',sourceRevision:revision,sourceUpdatedAt:new Date().toISOString(),
  contents:[{id:contentId,title:'원본 중계 검증',date:'2026-01-02',dateBasis:'record',stage:'editing',nextAction:'',publicURL:''},{id:contentId2,title:'다음 검증',date:'2026-01-03',dateBasis:'record',stage:'editing',nextAction:'',publicURL:''}],
  assets};
}
const rows=t=>t.db.prepare('SELECT id,status,error,range_start,range_end,expires_at FROM media_requests ORDER BY created_at').all().then(r=>r.results);
const relayKeys=async t=>(await t.bucket.list({prefix:'relay/'})).objects.map(object=>object.key);
const waitNoObjects=async(t,label)=>{const deadline=Date.now()+8_000;for(;;){const keys=await relayKeys(t);if(!keys.length)return;if(Date.now()>deadline)assert.fail(label+': '+JSON.stringify({keys}));await sleep(60);}};
const waitEmpty=async(t,label)=>{const deadline=Date.now()+8_000;for(;;){const left=await rows(t);const keys=await relayKeys(t);if(!left.length&&!keys.length)return;if(Date.now()>deadline)assert.fail(label+': '+JSON.stringify({left,keys}));await sleep(60);}};

// A fake Mac answers the queue the way the bridge does, with synthetic bytes or a named failure.
async function withBridge(t,run){
 const state={hold:()=>false,failures:[],uploads:0,polls:0};
 let running=true;
 const loop=(async()=>{
  while(running){
   try{
    state.polls++;
    const {jobs=[]}=await t.bridge('GET','/api/bridge/jobs').then(r=>r.data??{});
    for(const job of jobs){
     if(state.hold(job))continue;
     const code=state.failures.shift();
     if(code){await t.bridge('PUT','/api/bridge/jobs/'+job.id,{headers:{'x-reels-source-error':code},body:'',raw:''});continue;}
     state.uploads++;
     await t.bridge('PUT','/api/bridge/jobs/'+job.id,{headers:{'content-type':'application/octet-stream'},raw:bytesFor(job.object_key).subarray(job.range_start,job.range_end+1)});
    }
   }catch{}
   await sleep(40);
  }
 })();
 try{return await run(state);}finally{running=false;await loop;}
}

try{
 const t=await boot();
 {const seeded=await t.bridge('PUT','/api/bridge/snapshot',{body:snapshot('rev-1')});assert.equal(seeded.status,200,seeded.text);}
 assert.equal((await t.bridge('POST','/api/bridge/heartbeat')).status,200);

 // ---- server switch and site audience
 {
  const off=await boot({MEDIA_READS_ENABLED:'false'});
  assert.equal((await off.bridge('PUT','/api/bridge/snapshot',{body:snapshot('rev-off')})).status,200);
  for(const route of ['/api/media/'+photoId,'/api/media/'+photoId+'/state']){
   const r=await off.json('GET',route,{user:VIEWER});
   assert.deepEqual([r.status,r.data.error],[503,'MEDIA_NOT_ENABLED'],route);
  }
  // HEAD answers the same status without a body.
  assert.equal((await off.call('HEAD','/api/media/'+photoId,{user:VIEWER})).status,503);
  for(const [method,route] of [['GET','/api/media/'+photoId],['HEAD','/api/media/'+photoId],['GET','/api/media/'+photoId+'/state']]){
   assert.equal((await t.json(method,route)).status,401,method+' '+route+' without a site user');
  }
  assert.equal((await t.json('GET','/api/media/'+photoId+'/state',{user:OTHER})).status,200,'any signed-in site user asks');
  ok('switch off answers MEDIA_NOT_ENABLED on read, HEAD and state; a missing site user answers 401; a signed-in one reads');
 }

 // ---- what the state probe says
 {
  const state=async id=>t.json('GET','/api/media/'+id+'/state',{user:VIEWER});
  let r=await state(photoId);
  assert.deepEqual([r.status,r.data], [200,{state:'ready'}]);
  r=await state('f'.repeat(64));
  assert.deepEqual([r.status,r.data.error],[404,'NOT_FOUND']);
  r=await state(folderId);
  assert.deepEqual([r.status,r.data.error],[400,'DIRECTORY']);
  r=await state(goneId);
  assert.deepEqual([r.status,r.data.error],[404,'SOURCE_UNAVAILABLE']);
  for(const secret of [photoKey,videoKey,'relay/','/Users/','object_key','etag','bytes']){
   assert.equal(r.text.includes(secret),false,'state must not expose '+secret);
  }
  await t.db.prepare("UPDATE sources SET heartbeat_at='2000-01-01T00:00:00.000Z' WHERE id='primary-mac'").run();
  r=await state(photoId);
  assert.deepEqual([r.status,r.data.error],[503,'LOCAL_OFFLINE']);
  await t.bridge('POST','/api/bridge/heartbeat');
  ok('state: ready, not found, directory, missing file, Mac offline; no key, path or ETag in the body');
 }

 // ---- whole file, ranges, MIME and cache headers
 {
  await withBridge(t,async()=>{
   const read=await t.call('GET','/api/media/'+photoId,{user:VIEWER});
   assert.equal(read.status,200);
   assert.equal(read.headers.get('content-type'),'image/jpeg');
   assert.equal(read.headers.get('content-length'),String(photo.length));
   assert.equal(read.headers.get('accept-ranges'),'bytes');
   assert.equal(read.headers.get('cache-control'),'private, no-store');
   assert.equal(read.headers.get('x-content-type-options'),'nosniff');
   assert.equal(read.headers.get('etag'),httpEtagFor(photoKey));
   assert.match(read.headers.get('content-disposition'),/^inline; filename\*=UTF-8''/);
   assert.deepEqual(Buffer.from(await read.arrayBuffer()),Buffer.from(photo));

   const head=await t.call('HEAD','/api/media/'+photoId,{user:VIEWER});
   assert.equal(head.status,200);
   assert.equal(head.headers.get('content-length'),String(photo.length));
   assert.equal((await head.arrayBuffer()).byteLength,0,'HEAD carries no body');

   const range=await t.call('GET','/api/media/'+photoId,{user:VIEWER,headers:{range:'bytes=100-199'}});
   assert.equal(range.status,206);
   assert.equal(range.headers.get('content-range'),`bytes 100-199/${photo.length}`);
   assert.equal(range.headers.get('content-length'),'100');
   assert.deepEqual(Buffer.from(await range.arrayBuffer()),Buffer.from(photo.subarray(100,200)));

   const tail=await t.call('GET','/api/media/'+photoId,{user:VIEWER,headers:{range:'bytes=-50'}});
   assert.equal(tail.status,206);
   assert.deepEqual(Buffer.from(await tail.arrayBuffer()),Buffer.from(photo.subarray(photo.length-50)));

   const invalid=await t.call('GET','/api/media/'+photoId,{user:VIEWER,headers:{range:`bytes=${photo.length}-`}});
   assert.equal(invalid.status,416);
   assert.equal(invalid.headers.get('content-range'),'bytes */'+photo.length);

   // An open-ended range is one relay chunk, so a seek never waits for a whole file.
   const open=await t.call('GET','/api/media/'+videoId,{user:VIEWER,headers:{range:'bytes=0-'}});
   assert.equal(open.status,206);
   assert.equal(open.headers.get('content-length'),String(chunkSize));
   assert.equal(open.headers.get('content-range'),`bytes 0-${chunkSize-1}/${video.length}`);
   assert.deepEqual(Buffer.from(await open.arrayBuffer()),Buffer.from(video.subarray(0,chunkSize)));

   const matched=await t.call('GET','/api/media/'+photoId,{user:VIEWER,headers:{range:'bytes=0-9','if-range':httpEtagFor(photoKey)}});
   assert.equal(matched.status,206,'a matching If-Range keeps the range');
   const stale=await t.call('GET','/api/media/'+photoId,{user:VIEWER,headers:{range:'bytes=0-9','if-range':'"etag-older"'}});
   assert.equal(stale.status,200,'a changed ETag falls back to the whole file');
   assert.equal(stale.headers.get('content-length'),String(photo.length));
  });
  await waitEmpty(t,'rows after the range checks');
  ok('whole photo and HEAD with MIME, length, ETag, no-store, nosniff; byte range, tail, 416 and a 2MiB open-ended chunk; If-Range match and mismatch');

  await withBridge(t,async()=>{
   const other=await t.call('GET','/api/media/'+archiveId,{user:VIEWER});
   assert.equal(other.status,200);
   assert.equal(other.headers.get('content-type'),'application/octet-stream');
   assert.match(other.headers.get('content-disposition'),/^attachment;/);
   assert.deepEqual(Buffer.from(await other.arrayBuffer()),Buffer.from(archive));
  });
  ok('a MIME type outside the viewer list downloads as application/octet-stream');
 }

 // ---- a file larger than one chunk
 {
  await withBridge(t,async bridge=>{
   const response=await t.call('GET','/api/media/'+videoId,{user:VIEWER});
   assert.equal(response.status,200);
   assert.equal(response.headers.get('content-length'),String(video.length));
   const reader=response.body.getReader();const chunks=[];let received=0;
   for(;;){const {value,done}=await reader.read();if(done)break;chunks.push(Buffer.from(value));received+=value.byteLength;}
   assert.equal(received,video.length);
   assert.deepEqual(Buffer.concat(chunks),Buffer.from(video));
   assert.ok(bridge.uploads>=3,'a '+video.length+'-byte file needs more than one relay chunk');
  });
  await waitEmpty(t,'rows and relay objects after a complete read');
  ok('a 5MB video is relayed chunk by chunk, and its queue rows and relay objects are gone afterwards');
 }

 // ---- Mac-side failures keep their identity
 {
  const cases=[['NOT_LOCAL',503],['SOURCE_CHANGED',409],['READ_TIMEOUT',504],['SOURCE_UNAVAILABLE',503]];
  for(const [code,status] of cases){
   await withBridge(t,async bridge=>{
    bridge.failures.push(code);
    const read=await t.call('GET','/api/media/'+photoId,{user:VIEWER});
    assert.equal(read.status,status,code);
    const body=JSON.parse(await read.text());
    assert.equal(body.error,code);
    assert.ok(body.message&&!body.message.includes('/'),'a sentence for the phone, not a path');
    const state=await t.json('GET','/api/media/'+photoId+'/state',{user:VIEWER});
    assert.deepEqual([state.status,state.data.error],[status,code],code+' is visible to the state probe');
    await t.db.prepare('DELETE FROM media_requests').run();
   });
  }
  ok('NOT_LOCAL, SOURCE_CHANGED, READ_TIMEOUT and SOURCE_UNAVAILABLE answer their own status and reach the state probe');
 }

 // ---- a stalled bridge, while heartbeat and metadata sync keep going
 {
  await withBridge(t,async bridge=>{
   bridge.hold=()=>true;
   const started=Date.now();
   const reading=t.call('GET','/api/media/'+photoId,{user:VIEWER});
   await sleep(500);
   assert.equal((await t.bridge('POST','/api/bridge/heartbeat')).status,200,'heartbeat while a read waits');
   assert.equal((await t.bridge('PUT','/api/bridge/snapshot',{body:snapshot('rev-during-read')})).status,200,'snapshot while a read waits');
   const briefing=await t.json('GET','/api/briefing',{user:VIEWER});
   assert.equal(briefing.status,200);
   assert.equal(briefing.data.assets.some(item=>item.id===videoId),true,'the snapshot saved during the wait is readable');
   const timed=await reading;
   assert.equal(timed.status,504,'a stalled bridge times out');
   assert.equal((await timed.json()).error,'RELAY_TIMEOUT');
   assert.ok(Date.now()-started>=15_000,'the waiter keeps its full window');
   const state=await t.json('GET','/api/media/'+photoId+'/state',{user:VIEWER});
   assert.equal(state.data.error,'RELAY_TIMEOUT');
  });
  await waitNoObjects(t,'relay objects after a relay timeout');
  const leftover=await rows(t);
  assert.deepEqual(leftover.map(row=>[row.status,row.error]),[['error','RELAY_TIMEOUT']],'the failure row stays long enough for the state probe');
  await t.db.prepare('DELETE FROM media_requests').run();
  ok('a stalled bridge ends as RELAY_TIMEOUT (504) while heartbeat, snapshot sync and the briefing keep working');
 }

 // ---- the viewer leaving, a late upload, and the reaper
 {
  await withBridge(t,async bridge=>{
   // Allow the first bytes through but keep the next request pending. Without this
   // gate a fast worker can finish the entire stream before the test checks it.
   bridge.hold=job=>job.range_start>0;
   const response=await t.call('GET','/api/media/'+videoId,{user:VIEWER});
   const reader=response.body.getReader();
   let firstBytes=0;
   while(firstBytes<2*1024*1024){
    const first=await reader.read();
    assert.equal(first.done,false);
    firstBytes+=first.value.byteLength;
   }
   const waitingRead=reader.read().catch(()=>null);
   const pendingBy=Date.now()+2_500;
   let pending;
   do {
    pending=(await rows(t)).find(row=>row.range_start>0&&row.status==='pending');
    if(!pending)await sleep(30);
   }while(!pending&&Date.now()<pendingBy);
   assert.ok(pending,'a later range is pending while the viewer reads');
   await reader.cancel();
   await waitingRead;
   bridge.hold=()=>true;
   // No cancel API exists: a viewer that goes away leaves its lease, and the next authenticated
   // poll removes the row and its relay object.
   const expire=()=>t.db.prepare("UPDATE media_requests SET expires_at='2000-01-01T00:00:00.000Z' WHERE status <> 'uploading'").run();
   const deadline=Date.now()+8_000;
   for(;;){
    await expire();
    await t.bridge('POST','/api/bridge/heartbeat');
    const left=await rows(t);const keys=await relayKeys(t);
    if(!left.length&&!keys.length)break;
    if(Date.now()>deadline)assert.fail('rows after the viewer closes: '+JSON.stringify({left,keys}));
    await sleep(150);
   }
  });
  ok('closing original-file viewer mid-stream removes its queue row and relay object');

  await withBridge(t,async bridge=>{
   bridge.hold=()=>true;
   const reading=t.call('GET','/api/media/'+photoId,{user:VIEWER});
   await sleep(600);
   const [row]=await rows(t);
   assert.ok(row,'a pending range exists');
   const wrongLength=await t.bridge('PUT','/api/bridge/jobs/'+row.id,{headers:{'content-type':'application/octet-stream'},raw:new Uint8Array([1,2,3])});
   assert.deepEqual([wrongLength.status,wrongLength.data.error],[400,'INVALID_CHUNK']);
   const unknown=await t.bridge('PUT','/api/bridge/jobs/'+crypto.randomUUID(),{headers:{'content-type':'application/octet-stream'},raw:new Uint8Array([1])});
   assert.deepEqual([unknown.status,unknown.data.error],[409,'EXPIRED']);
   bridge.hold=()=>false;
   assert.equal((await reading).status,200,'the held read finishes once the bridge answers');
  });
  await waitEmpty(t,'rows after a late upload');
  ok('a chunk of the wrong length is refused (400) and an unknown or expired job is refused (409)');

  {
   const long='2000-01-01T00:00:00.000Z';
   const insert=(id,status,expiresAt,error=null)=>t.db.prepare('INSERT INTO media_requests (id,object_key,etag,range_start,range_end,status,created_at,expires_at,error) VALUES (?,?,?,0,1,?,?,?,?)')
    .bind(id,photoKey,etagFor(photoKey),status,long,expiresAt,error).run();
   const iso=offset=>new Date(Date.now()+offset).toISOString();
   assert.equal((await t.bridge('POST','/api/bridge/heartbeat')).status,200);
   await insert('expired-pending','pending',long);
   await insert('expired-complete','complete',long);
   await insert('stale-uploading','uploading',iso(-120_000));
   await insert('grace-uploading','uploading',iso(-5_000));
   await insert('live-pending','pending',iso(30_000));
   for(const id of ['expired-pending','expired-complete','stale-uploading','grace-uploading','live-pending'])await t.bucket.put('relay/'+id,new Uint8Array(2));
   assert.equal((await t.bridge('POST','/api/bridge/heartbeat')).status,200);
   const left=(await rows(t)).map(row=>row.id);
   assert.deepEqual(left.sort(),['grace-uploading','live-pending'],'expired rows and their objects are reaped, a live claim is kept');
   const keys=(await relayKeys(t)).sort();
   const kept=await Promise.all(['grace-uploading','live-pending'].map(async id=>[id,!!(await t.bucket.head('relay/'+id))]));
   assert.deepEqual(kept.map(([id,exists])=>[id,exists]),[['grace-uploading',true],['live-pending',true]],JSON.stringify({left,keys}));
   await t.db.prepare('DELETE FROM media_requests').run();
   for(const id of ['grace-uploading','live-pending'])await t.bucket.delete('relay/'+id);
  }
  ok('the heartbeat reaps expired queue rows with their relay objects (including an abandoned complete row) and keeps a live or freshly claimed one');
 }

 // ---- only the snapshot the source points at can be read
 {
  assert.equal((await t.bridge('PUT','/api/bridge/snapshot',{body:snapshot('rev-2',{withVideo:false})})).status,200);
  await t.bridge('POST','/api/bridge/heartbeat');
  const gone=await t.json('GET','/api/media/'+videoId,{user:VIEWER});
  assert.deepEqual([gone.status,gone.data.error],[404,'NOT_FOUND'],'an asset of the previous snapshot is not readable');
  const photoStill=await t.json('GET','/api/media/'+photoId+'/state',{user:VIEWER});
  assert.deepEqual([photoStill.status,photoStill.data],[200,{state:'ready'}]);
  ok('after a new snapshot the removed asset answers NOT_FOUND while the current one still reads');
 }
}finally{
 await Promise.race([
  Promise.all(instances.map(instance=>instance.dispose().catch(()=>{}))),
  sleep(10_000),
 ]);
}
const report=`PASS: ${checks.length} relay check groups\n- `+checks.join('\n- ');
process.stdout.write(report+'\n',()=>process.exit(0));
