// Local-only API checks for manuscript edit proposals: the real lib/api.ts runs inside workerd (Miniflare)
// with an in-memory D1 per scenario. No network, no production D1. Run: npm run test:blog-edits
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

const root=path.resolve(import.meta.dirname,'..');
const bundled=(await build({stdin:{contents:"import {handleApi} from './lib/api.ts';export default {fetch:req=>handleApi(req)};",resolveDir:root,loader:'ts'},bundle:true,alias:{zod:path.join(root,'node_modules/zod')},write:false,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','import'],external:['cloudflare:workers'],target:'es2022',logLevel:'silent'})).outputFiles[0].text;
const migrations=[];for(const f of (await readdir(path.join(root,'drizzle'))).filter(f=>f.endsWith('.sql')).sort())migrations.push(...(await readFile(path.join(root,'drizzle',f),'utf8')).split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean));

const ORIGIN='http://sites.local.test',KEY='bridge-test-key',OWNER='owner-1b7e-test',OTHER='someone-else-9f2c',CHAT_KEY='chat-test-key-'+'0'.repeat(24);
const responses=[],checks=[],instances=[];let runtimeOutput='';
const ok=name=>checks.push(name);
async function boot(vars={}){
 const mf=new Miniflare({modules:true,script:bundled,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'blog-edits-test'},r2Buckets:['BUCKET'],
  bindings:{BRIDGE_SECRET:KEY,BLOG_EDITS_ENABLED:'true',...vars},
  handleRuntimeStdio(out,err){for(const s of [out,err])s.on('data',d=>{runtimeOutput+=d;});}});
 instances.push(mf);
 const db=await mf.getD1Database('DB');for(const s of migrations)await db.prepare(s).run();
 await db.prepare("INSERT INTO sources(id,label,heartbeat_at,status) VALUES('primary-mac','로컬 검증',?,'online')").bind(new Date().toISOString()).run();
 const call=async(method,route,{user,bridge,origin=ORIGIN,site='same-origin',body,raw,type='application/json',headers={}}={})=>{
  const h={...headers};
  if(user)h['oai-authenticated-user-id']=user;
  if(bridge)h['x-reels-bridge-key']=bridge===true?KEY:bridge;
  if(method!=='GET'){if(origin)h.origin=origin;if(site)h['sec-fetch-site']=site;if(type)h['content-type']=type;}
  const r=await mf.dispatchFetch(ORIGIN+route,{method,headers:h,body:method==='GET'?undefined:raw??(body===undefined?undefined:JSON.stringify(body))});
  const text=await r.text();responses.push(text);let data=null;try{data=JSON.parse(text);}catch{}
  return {status:r.status,data,text,headers:r.headers};
 };
 const mac={bridge:true,origin:null,site:null};
 let nextId=1;
 return {db,call,
  list:(user=OWNER)=>call('GET','/api/blog-edits',{user}),
  read:(contentId=POST,user=OWNER)=>call('GET','/api/blog-edits?content='+encodeURIComponent(contentId),{user}),
  propose:(body,opts={})=>call('POST','/api/blog-edits',{user:OWNER,body:{idempotencyKey:crypto.randomUUID(),contentId:POST,baseRevision:REV_A,paragraphId:'P1',before:P1,text:P1+' 추가',...body},...opts}),
  cancel:(id,opts={})=>call('POST','/api/blog-edits/'+id+'/cancel',{user:OWNER,body:{},...opts}),
  sync:(outlines,opts={})=>call('POST','/api/bridge/blog-edits/sync',{...mac,body:{outlines},...opts}),
  outline:(body,opts={})=>call('PUT','/api/bridge/blog-edits/outline',{...mac,body:{...outlineA(),...body},...opts}),
  result:(id,body,opts={})=>call('POST','/api/bridge/blog-edits/'+id+'/result',{...mac,body,...opts}),
  rpc:(method,params,opts={})=>call('POST','/api/mcp',{origin:null,site:null,headers:{authorization:'Bearer '+CHAT_KEY},body:{jsonrpc:'2.0',id:nextId++,method,...(params?{params}:{})},...opts}),
 };
}
// Contract fixtures (DESIGN 6.1): the JSON shapes are fixed literally here and in the Mac tests.
const POST='blog-합성-원고',REV_A='a'.repeat(64),REV_B='b'.repeat(64);
const P1='첫 문단이에요.\n둘째 줄 끝 공백 ',P2='고칠 수 없는 **문단**',P3='셋째 문단이에요.';
const outlineA=()=>({contentId:POST,title:'합성 원고',revision:REV_A,paragraphs:[{id:'P1',bundle:'도입',text:P1},{id:'P2',bundle:'도입',text:P2,locked:true},{id:'P3',bundle:'기본찬',text:P3}]});
const ITEM_KEYS=['baseRevision','before','contentId','createdAt','errorCode','finishedAt','id','origin','paragraphId','resultRevision','status','text','updatedAt','warning'];
const is=(r,status,error)=>assert.deepEqual([r.status,r.data?.error],[status,error],r.text);
const release=(t)=>t.db.prepare("UPDATE blog_edits SET created_at='2026-01-01T00:00:00.000Z',status='cancelled' WHERE status='queued'").run();

try{
 // ---- identity, same origin, switch
 {const t=await boot();await t.outline();
  is(await t.call('GET','/api/blog-edits'),401,'UNAUTHORIZED');
  is(await t.call('GET','/api/blog-edits',{bridge:true}),401,'UNAUTHORIZED');
  is(await t.propose({},{user:null}),401,'UNAUTHORIZED');
  is(await t.cancel(crypto.randomUUID(),{user:null}),401,'UNAUTHORIZED');
  for(const opts of [{origin:'https://evil.test'},{site:'cross-site'},{site:'same-site'},{origin:null,site:null}]){
   is(await t.propose({},opts),403,'CROSS_SITE');is(await t.cancel(crypto.randomUUID(),opts),403,'CROSS_SITE');
  }
  is(await t.call('PUT','/api/blog-edits',{user:OWNER,body:{}}),405,'METHOD_NOT_ALLOWED');
  is(await t.call('GET','/api/blog-edits/'+crypto.randomUUID()+'/cancel',{user:OWNER}),405,'METHOD_NOT_ALLOWED');
  is(await t.call('GET','/api/blog-edits/else',{user:OWNER}),404,'NOT_FOUND');
  for(const [method,route] of [['POST','sync'],['PUT','outline'],['POST',crypto.randomUUID()+'/result']]){
   is(await t.call(method,'/api/bridge/blog-edits/'+route,{user:OWNER,body:{}}),401,'UNAUTHORIZED');
   is(await t.call(method,'/api/bridge/blog-edits/'+route,{bridge:'wrong-key',body:{}}),401,'UNAUTHORIZED');
   is(await t.call(method==='PUT'?'POST':'PUT','/api/bridge/blog-edits/'+route,{bridge:true,body:{}}),405,'METHOD_NOT_ALLOWED');
  }
  ok('no login 401, other origin 403, wrong method 405, site user cannot use bridge routes');}
 {const off=await boot({BLOG_EDITS_ENABLED:'',BLOG_EDIT_CHAT_KEY:CHAT_KEY});
  assert.equal((await off.outline()).status,200);
  is(await off.propose({}),403,'DISABLED');
  let r=await off.sync([]);assert.deepEqual([r.status,r.data],[200,{enabled:false,want:[],edits:[]}]);
  r=await off.list();assert.deepEqual([r.data.enabled,r.data.applierOnline,r.data.contents.length],[false,false,1],'a disabled sync neither deletes outlines nor marks the applier online');
  for(const [name,args] of [['blog_list_manuscripts',{}],['blog_get_manuscript',{contentId:POST}],['blog_propose_edit',{}]]){
   r=await off.rpc('tools/call',{name,arguments:args});assert.deepEqual([r.status,r.data.result.isError,r.data.result.structuredContent],[200,true,{error:'DISABLED'}]);}
  ok('switch off: propose 403 DISABLED, sync empty without side effects, GET says enabled:false, chat tools DISABLED');}

 // ---- request validation
 {const t=await boot();await t.outline();
  is(await t.call('POST','/api/blog-edits',{user:OWNER,raw:'{}',type:'text/plain'}),415,'JSON_REQUIRED');
  is(await t.call('POST','/api/blog-edits',{user:OWNER,raw:'x'.repeat(16*1024+1)}),413,'BODY_TOO_LARGE');
  is(await t.call('POST','/api/blog-edits',{user:OWNER,raw:'{'}),400,'INVALID_JSON');
  for(const bad of [{extra:1},{contentId:''},{contentId:'x'.repeat(161)},{contentId:1},{before:''},{before:undefined},{before:3}])is(await t.propose(bad),400,'INVALID_REQUEST');
  is(await t.call('POST','/api/blog-edits',{user:OWNER,body:[]}),400,'INVALID_REQUEST');
  for(const idempotencyKey of [undefined,'nope',7])is(await t.propose({idempotencyKey}),400,'IDEMPOTENCY_KEY_REQUIRED');
  for(const baseRevision of [undefined,'a'.repeat(63),'A'.repeat(64)])is(await t.propose({baseRevision}),400,'REVISION_INVALID');
  for(const paragraphId of [undefined,'','P 1','x'.repeat(41)])is(await t.propose({paragraphId}),400,'PARAGRAPH_INVALID');
  for(const text of [undefined,5,'','  \n '])is(await t.propose({text}),400,'TEXT_REQUIRED');
  for(const text of ['a\u0000b','a\u001b[31m','a\ud800'])is(await t.propose({text}),400,'TEXT_INVALID');
  is(await t.propose({text:P1}),400,'NO_CHANGE');
  is(await t.propose({paragraphId:'P3',before:P3,text:'  '+P3+'\r\n'}),400,'NO_CHANGE');
  is(await t.propose({text:'가'.repeat(1201)}),413,'TEXT_TOO_LONG');
  is(await t.propose({text:'\u{1F34B}'.repeat(601)}),413,'TEXT_TOO_LONG');
  is(await t.propose({before:'가'.repeat(1201)}),413,'TEXT_TOO_LONG');
  is(await t.call('GET','/api/blog-edits?content=',{user:OWNER}),400,'INVALID_REQUEST');
  assert.equal((await t.db.prepare('SELECT count(*) AS n FROM blog_edits').first()).n,0);
  const r=await t.propose({text:'가'.repeat(1200)});assert.equal(r.status,201,'1200 is allowed');
  ok('format errors: 415/413/400 codes, unknown key, key, revision, paragraph, text required/invalid, no change, 1200 limit by .length');}

 // ---- outline upsert, sync want/delete, applierOnline
 {const t=await boot();
  let r=await t.list();assert.deepEqual([r.status,r.data],[200,{enabled:true,applierOnline:false,contents:[],items:[]}]);
  r=await t.read();assert.deepEqual(r.data,{enabled:true,applierOnline:false,outline:null,items:[]});
  r=await t.sync([{contentId:POST,revision:REV_A},{contentId:'other',revision:REV_A}]);assert.deepEqual([r.status,r.data],[200,{enabled:true,want:[POST,'other'],edits:[]}]);
  r=await t.outline();assert.deepEqual([r.status,r.data],[200,{ok:true}]);await t.outline({contentId:'other'});
  r=await t.sync([{contentId:POST,revision:REV_A},{contentId:'other',revision:REV_B}]);assert.deepEqual(r.data.want,['other'],'only the changed revision');
  r=await t.read();const {updatedAt,...rest}=r.data.outline;assert.deepEqual(rest,outlineA(),'text comes back byte for byte');assert.ok(Date.parse(updatedAt));
  r=await t.list();assert.deepEqual(Object.keys(r.data.contents[0]).sort(),['contentId','paragraphCount','revision','title','updatedAt']);assert.equal(r.data.contents.find(c=>c.contentId===POST).paragraphCount,3);assert.equal(r.data.applierOnline,true);
  await t.outline({title:'새 제목',revision:REV_B,paragraphs:[{id:'P1',bundle:'도입',text:'새 글',locked:false,later:1}],futureField:true});
  r=await t.read();assert.deepEqual([r.data.outline.title,r.data.outline.revision,r.data.outline.paragraphs],['새 제목',REV_B,[{id:'P1',bundle:'도입',text:'새 글'}]],'upsert replaces; unknown fields are ignored, not stored');
  // more ids than D1's 100 bound parameters
  const many=Array.from({length:300},(_,i)=>({contentId:'c'+i,revision:REV_A}));
  r=await t.sync([...many.slice(0,299),{contentId:POST,revision:REV_B}]);assert.equal(r.status,200,r.text);assert.equal(r.data.want.length,299);
  r=await t.list();assert.deepEqual(r.data.contents.map(c=>c.contentId),[POST],'an outline missing from sync is deleted');
  for(const [ago,online] of [[44_000,true],[46_000,false]]){
   await t.db.prepare('UPDATE sources SET blog_edits_at=?').bind(new Date(Date.now()-ago).toISOString()).run();
   assert.equal((await t.list()).data.applierOnline,online,ago+'ms');assert.equal((await t.read()).data.applierOnline,online);
  }
  is(await t.sync([...many,{contentId:'x',revision:REV_A}]),400,'INVALID_REQUEST');
  is(await t.sync('x'),400,'INVALID_REQUEST');is(await t.sync([{contentId:POST,revision:'x'}]),400,'INVALID_REQUEST');is(await t.sync([{contentId:'',revision:REV_A}]),400,'INVALID_REQUEST');
  is(await t.sync(null,{raw:'x'.repeat(64*1024+1)}),413,'BODY_TOO_LARGE');
  const para={id:'P1',bundle:'b',text:'t'};
  for(const bad of [{contentId:''},{title:1},{revision:'x'},{paragraphs:{}},{paragraphs:[{...para,id:'P 1'}]},{paragraphs:[para,para]},{paragraphs:[{...para,text:1}]},{paragraphs:[{...para,bundle:null}]},{paragraphs:[{...para,locked:'yes'}]},{paragraphs:Array.from({length:601},(_,i)=>({...para,id:'P'+i}))}])is(await t.outline(bad),400,'INVALID_OUTLINE');
  assert.equal((await t.outline({paragraphs:Array.from({length:600},(_,i)=>({...para,id:'P'+i}))})).status,200);
  is(await t.outline({title:'x'.repeat(1024*1024)}),413,'BODY_TOO_LARGE');
  assert.equal((await t.sync([])).status,200);assert.deepEqual((await t.list()).data.contents,[]);
  ok('outline upsert/validation/600 and 1MiB limits; sync want, delete, 300 ids; applierOnline 45s window');}

 // ---- propose, resend, conflicts
 {const t=await boot();await t.outline();
  const idempotencyKey=crypto.randomUUID();
  let r=await t.propose({idempotencyKey,text:' 고친 글\r\n둘째 줄 '});assert.equal(r.status,201,r.text);
  const item=r.data.item;assert.deepEqual(Object.keys(r.data),['item']);assert.deepEqual(Object.keys(item).sort(),ITEM_KEYS);
  assert.deepEqual([item.contentId,item.paragraphId,item.baseRevision,item.before,item.text,item.origin,item.status,item.finishedAt,item.resultRevision,item.errorCode,item.warning],[POST,'P1',REV_A,P1,'고친 글\n둘째 줄','mobile','queued',null,null,null,null]);
  r=await t.propose({idempotencyKey:idempotencyKey.toUpperCase(),text:'고친 글\n둘째 줄'});assert.deepEqual([r.status,r.data],[200,{item,duplicate:true}]);
  is(await t.propose({idempotencyKey,text:'다른 글'}),409,'IDEMPOTENCY_CONFLICT');
  is(await t.propose({idempotencyKey,baseRevision:REV_B,text:'고친 글\n둘째 줄'}),409,'IDEMPOTENCY_CONFLICT');
  r=await t.propose({text:'고친 글\n둘째 줄'},{user:OTHER});assert.deepEqual([r.status,r.data],[200,{item,duplicate:true}],'same text, other person, same queued proposal');
  r=await t.propose({text:'다른 글'});assert.deepEqual([r.status,r.data],[409,{error:'PARAGRAPH_PENDING',id:item.id}]);
  is(await t.propose({contentId:'없는 글'}),404,'CONTENT_UNKNOWN');
  for(const bad of [{before:P1.trim()},{paragraphId:'P9'}]){r=await t.propose(bad);assert.deepEqual([r.status,r.data],[409,{error:'PARAGRAPH_CHANGED',revision:REV_A}]);}
  is(await t.propose({paragraphId:'P2',before:P2,text:'잠긴 문단'}),409,'PARAGRAPH_LOCKED');
  r=await t.sync([{contentId:POST,revision:REV_A}]);assert.deepEqual(r.data.edits,[{id:item.id,contentId:POST,paragraphId:'P1',baseRevision:REV_A,before:P1,text:'고친 글\n둘째 줄',origin:'mobile',createdAt:item.createdAt}]);
  // a resend is answered even after the outline moved on
  await t.outline({revision:REV_B,paragraphs:[{id:'P1',bundle:'도입',text:'Mac에서 바뀐 글'}]});
  assert.equal((await t.propose({idempotencyKey,text:'고친 글\n둘째 줄'})).status,200);
  r=await t.propose({text:'다른 글'});assert.deepEqual(r.data,{error:'PARAGRAPH_CHANGED',revision:REV_B});
  assert.equal((await t.db.prepare('SELECT count(*) AS n FROM blog_edits').first()).n,1);
  r=await t.read();assert.deepEqual(r.data.items,[item]);assert.deepEqual((await t.list(OTHER)).data.items,[item],'shared list');
  const race=await boot();await race.outline();
  const pair=await Promise.all(['가','나'].map(text=>race.propose({text})));assert.deepEqual(pair.map(p=>p.status).sort(),[201,409]);assert.equal(pair.find(p=>p.status===409).data.error,'PARAGRAPH_PENDING');
  const key=crypto.randomUUID(),twice=await Promise.all([1,2].map(()=>race.propose({idempotencyKey:key,paragraphId:'P3',before:P3})));assert.deepEqual(twice.map(p=>p.status).sort(),[200,201]);assert.equal(twice[0].data.item.id,twice[1].data.item.id);
  ok('create, resend, key conflict, same-text duplicate, PARAGRAPH_PENDING with id, PARAGRAPH_CHANGED with revision, locked, unknown content, concurrent sends → one queued');}

 // ---- limits
 {const t=await boot();const paragraphs=Array.from({length:40},(_,i)=>({id:'P'+i,bundle:'b',text:'문단 '+i}));await t.outline({paragraphs});
  const send=(i,opts)=>t.propose({paragraphId:'P'+i,before:'문단 '+i,text:'고침 '+i},opts);
  for(let i=0;i<10;i++)assert.equal((await send(i)).status,201);
  is(await send(10),429,'RATE_LIMITED');
  assert.equal((await send(3)).data.duplicate,true,'a duplicate is not limited');
  assert.equal((await send(10,{user:OTHER})).status,201,'the limit is per person');
  for(let i=11;i<30;i++)assert.equal((await send(i,{user:'user-'+(i%4)})).status,201);
  is(await send(30,{user:'user-9'}),429,'QUEUE_FULL');
  let r=await t.sync([{contentId:POST,revision:REV_A}]);assert.deepEqual(r.data.edits.map(e=>e.paragraphId),Array.from({length:10},(_,i)=>'P'+i),'10 oldest first');
  await release(t);assert.equal((await send(30)).status,201);
  r=await t.read();assert.equal(r.data.items.length,30);assert.equal(r.data.items[0].paragraphId,'P30','newest first');assert.equal((await t.list()).data.items.length,30);
  ok('10 per person per minute, 30 queued in total, sync hands out the 10 oldest, lists show the 30 newest');}

 // ---- cancel and results
 {const t=await boot();await t.outline();
  const make=async(text='고침 '+Math.random())=>{await release(t);const r=await t.propose({text});assert.equal(r.status,201,r.text);await t.db.prepare("UPDATE blog_edits SET created_at='2026-01-01T00:00:00.000Z' WHERE id=?").bind(r.data.item.id).run();return r.data.item;};
  let a=await make(),r;
  is(await t.cancel(a.id,{body:{x:1}}),400,'INVALID_REQUEST');
  r=await t.cancel(a.id,{user:OTHER});assert.deepEqual([r.status,r.data.item.status],[200,'cancelled']);assert.ok(r.data.item.finishedAt);assert.deepEqual(Object.keys(r.data.item).sort(),ITEM_KEYS);
  r=await t.cancel(a.id);assert.deepEqual([r.status,r.data],[409,{error:'NOT_CANCELLABLE',status:'cancelled'}]);
  is(await t.cancel(crypto.randomUUID()),404,'NOT_FOUND');
  assert.deepEqual((await t.sync([{contentId:POST,revision:REV_A}])).data.edits,[],'a cancelled proposal is not handed out');
  const applied={status:'applied',resultRevision:REV_B},conflict={status:'conflict',errorCode:'PARAGRAPH_CHANGED'},rejected={status:'rejected',errorCode:'APPLY_FAILED'};
  // cancelled: conflict/rejected leave it, applied wins
  for(const body of [conflict,rejected]){r=await t.result(a.id,body);assert.deepEqual([r.status,r.data.unchanged,r.data.item.status,r.data.item.errorCode],[200,true,'cancelled',null]);}
  r=await t.result(a.id,{...applied,warning:'CONCURRENT_EDIT'});assert.deepEqual([r.status,r.data.unchanged,r.data.item.status,r.data.item.resultRevision,r.data.item.warning],[200,undefined,'applied',REV_B,'CONCURRENT_EDIT']);
  // queued → each end state; the same state again is unchanged; anything else 409
  const all={applied,conflict,rejected};
  for(const [status,body] of Object.entries(all)){
   const e=await make();r=await t.result(e.id,body);
   assert.deepEqual([r.status,r.data.item.status,r.data.item.resultRevision,r.data.item.errorCode,r.data.item.warning],[200,status,body.resultRevision??null,body.errorCode??null,null]);assert.ok(r.data.item.finishedAt);
   const done=r.data.item;r=await t.result(e.id,body);assert.deepEqual([r.status,r.data],[200,{item:done,unchanged:true}]);
   for(const other of Object.keys(all).filter(s=>s!==status)){r=await t.result(e.id,all[other]);assert.deepEqual([r.status,r.data],[409,{error:'TRANSITION_NOT_ALLOWED',status}]);}
   r=await t.cancel(e.id);assert.deepEqual([r.status,r.data.status],[409,status]);
   assert.equal((await t.propose({text:'다음 제안'})).status,201,'a settled proposal frees the paragraph');
  }
  for(const errorCode of ['PARAGRAPH_CHANGED','PARAGRAPH_MISSING'])assert.equal((await t.result((await make()).id,{status:'conflict',errorCode})).data.item.errorCode,errorCode);
  for(const errorCode of ['CONTENT_UNAVAILABLE','TEXT_INVALID','VALIDATION_FAILED','APPLY_FAILED'])assert.equal((await t.result((await make()).id,{status:'rejected',errorCode})).data.item.errorCode,errorCode);
  a=await make();
  for(const bad of [{},{status:'queued'},{status:'cancelled'},{status:'applied'},{status:'applied',resultRevision:'x'},{...applied,warning:'OTHER'},{status:'conflict'},{status:'conflict',errorCode:'APPLY_FAILED'},{status:'rejected',errorCode:'PARAGRAPH_CHANGED'},[]])is(await t.result(a.id,bad),400,'INVALID_REQUEST');
  is(await t.result(crypto.randomUUID(),applied),404,'NOT_FOUND');
  ok('cancel; results queued→applied/conflict/rejected, repeat unchanged, cancelled→applied, cancelled keeps conflict/rejected, 409 otherwise, all error codes');}

 // ---- chat tools
 {for(const vars of [{},{BLOG_EDIT_CHAT_KEY:'short'}]){const closed=await boot(vars);is(await closed.rpc('ping'),404,'NOT_FOUND');is(await closed.rpc('ping',null,{headers:{authorization:'Bearer short'}}),404,'NOT_FOUND');}
  const t=await boot({BLOG_EDIT_CHAT_KEY:CHAT_KEY});await t.outline();await t.sync([{contentId:POST,revision:REV_A}]);
  for(const headers of [{},{authorization:'Bearer wrong'},{authorization:CHAT_KEY}])is(await t.rpc('ping',null,{headers}),401,'UNAUTHORIZED');
  is(await t.rpc('ping',null,{headers:{},user:OWNER}),401,'UNAUTHORIZED');
  is(await t.call('GET','/api/mcp',{headers:{authorization:'Bearer '+CHAT_KEY}}),405,'METHOD_NOT_ALLOWED');
  const raw=(body,extra={})=>t.rpc('',null,{raw:body,...extra});
  let r=await raw('{');assert.deepEqual([r.status,r.data.error.code,r.data.id],[400,-32700,null]);
  for(const body of ['[]',JSON.stringify([{jsonrpc:'2.0',id:1,method:'ping'}]),'{"id":1,"method":"ping"}','{"jsonrpc":"2.0","id":null,"method":"ping"}','{"jsonrpc":"2.0","id":1}']){r=await raw(body);assert.equal(r.data.error.code,-32600,body);}
  is(await raw('{}',{type:'text/plain'}),415,'JSON_REQUIRED');is(await raw('x'.repeat(64*1024+1)),413,'BODY_TOO_LARGE');
  r=await t.rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'check',version:'1'}});
  assert.deepEqual([r.status,r.data.jsonrpc,r.data.result.protocolVersion,r.data.result.capabilities],[200,'2.0','2025-06-18',{tools:{}}]);assert.ok(r.data.result.serverInfo.name);assert.match(r.headers.get('content-type'),/^application\/json/);
  r=await t.rpc('initialize',{protocolVersion:'1999-01-01'});assert.equal(r.data.result.protocolVersion,'2025-11-25');
  r=await raw(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}));assert.deepEqual([r.status,r.text],[202,'']);
  assert.deepEqual((await t.rpc('ping')).data.result,{});
  assert.equal((await t.rpc('resources/list')).data.error.code,-32601);
  r=await t.rpc('tools/list');assert.deepEqual(r.data.result.tools.map(x=>[x.name,Object.keys(x.inputSchema.properties)]),[['blog_list_manuscripts',[]],['blog_get_manuscript',['contentId']],['blog_propose_edit',['contentId','baseRevision','paragraphId','before','text']]]);
  const tool=async(name,args)=>{const r=await t.rpc('tools/call',{name,arguments:args});assert.equal(r.status,200,r.text);const v=r.data.result;assert.deepEqual(JSON.parse(v.content[0].text),v.structuredContent);return v;};
  assert.equal((await t.rpc('tools/call',{name:'nope',arguments:{}})).data.error.code,-32602);
  assert.equal((await t.rpc('tools/call',{name:'blog_list_manuscripts',arguments:[]})).data.error.code,-32602);
  let v=(await tool('blog_list_manuscripts')).structuredContent;assert.equal(v.applierOnline,true);assert.deepEqual([v.contents[0].contentId,v.contents[0].paragraphCount],[POST,3]);
  v=(await tool('blog_get_manuscript',{contentId:POST})).structuredContent;assert.deepEqual([v.applierOnline,v.outline.paragraphs,v.items],[true,outlineA().paragraphs,[]]);
  const args={contentId:POST,baseRevision:v.outline.revision,paragraphId:'P3',before:v.outline.paragraphs[2].text,text:P3+'\n\n새 문단이에요.'};
  let res=await tool('blog_propose_edit',args);assert.equal(res.isError,undefined);v=res.structuredContent;
  assert.deepEqual([v.item.status,v.item.origin,v.item.text,v.applierOnline,v.previewPath,v.duplicate],['queued','chat',args.text,true,'/blog/edit?content='+encodeURIComponent(POST),undefined]);assert.deepEqual(Object.keys(v.item).sort(),ITEM_KEYS);
  const id=v.item.id;v=(await tool('blog_propose_edit',args)).structuredContent;assert.deepEqual([v.item.id,v.duplicate],[id,true]);
  const failing=async(name,a,expected)=>{const r=await tool(name,a);assert.equal(r.isError,true);assert.deepEqual(r.structuredContent,expected);};
  await failing('blog_propose_edit',{...args,text:'다른 글'},{error:'PARAGRAPH_PENDING',id});
  await failing('blog_propose_edit',{...args,before:'옛 글'},{error:'PARAGRAPH_CHANGED',revision:REV_A});
  await failing('blog_propose_edit',{...args,paragraphId:'P2',before:P2},{error:'PARAGRAPH_LOCKED'});
  await failing('blog_propose_edit',{...args,text:'가'.repeat(1201)},{error:'TEXT_TOO_LONG'});
  await failing('blog_propose_edit',{...args,idempotencyKey:crypto.randomUUID()},{error:'INVALID_REQUEST'});
  await failing('blog_get_manuscript',{contentId:'없는 글'},{error:'CONTENT_UNKNOWN'});
  await failing('blog_get_manuscript',{},{error:'INVALID_REQUEST'});
  assert.deepEqual((await t.read()).data.items.map(i=>i.id),[id],'the mobile screen sees chat proposals');
  await t.result(id,{status:'applied',resultRevision:REV_B});
  v=(await tool('blog_get_manuscript',{contentId:POST})).structuredContent;assert.deepEqual([v.items[0].status,v.items[0].resultRevision],['applied',REV_B]);
  ok('/api/mcp: closed 404, bad key 401, GET 405, batch -32600, initialize/ping/tools list, three tools, isError with the API error codes');}

 // ---- nothing sensitive leaves the server
 for(const text of responses)for(const s of [OWNER,OTHER,'owner_id','ownerId','idempotency_key','idempotencyKey',CHAT_KEY,KEY])assert.ok(!text.includes(s),s+' in a response');
 assert.ok(![P1,P3,OWNER,OTHER,CHAT_KEY,KEY].some(s=>runtimeOutput.includes(s)),'worker output contains manuscript text, an owner id or a key');
 ok(responses.length+' responses and the worker console without owner ids, idempotency keys or secrets');
 for(const c of checks)console.log('ok -',c);
 console.log('PASS: blog edits API —',checks.length,'groups');
}finally{await Promise.all(instances.map(m=>m.dispose()));}
