import {blogReader} from './blog-reader';
import { bridgeConnected, revisionState, workflowSnapshotVersion } from "@briefing/model";
import { bridgeControl } from './bridge-control';
import { env } from 'cloudflare:workers';
import { handleDraft, isDraftRequest } from './drafts';
import { snapshotSchema } from './contracts';
import { acceptPreviewResult, listPreviewJobs, previewJobPath, previewMedia, previewStatus, reapExpiredPreviews } from './previews';
import { acceptMediaJob, mediaState, readMedia, reapExpiredMedia } from './media';
import { handleBlogEdits, handleBridgeBlogEdits, type BlogEditEnv } from './canon-edits.mjs';
import { handleBlogEditMcp } from './canon-edits-mcp.mjs';
import { handleBridgeInstructions, handleInstructions, heartbeatReadiness, readable as readableFor, whoami, service as serviceFor, type InstructionEnv } from './instructions.mjs';
const E=()=>env as Cloudflare.Env & InstructionEnv & BlogEditEnv & {MEDIA_READS_ENABLED?:string;MEDIA_PREVIEWS_ENABLED?:string};
const db=()=>{if(!E().DB)throw new Error('DATABASE_UNAVAILABLE');return E().DB!;};
const previewsEnabled=()=>E().MEDIA_PREVIEWS_ENABLED==='true';
function previewBindings(){
 const bucket=E().BUCKET;
 if(!bucket)throw new Error('RELAY_UNAVAILABLE');
 return {db:db(),bucket};
}
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
const previewPath=/^\/api\/previews\/([a-f0-9]{64})(\/media)?$/;
const mediaPath=/^\/api\/media\/([a-f0-9]{64})(\/state)?$/;
const controlPath='/api/bridge/control';
// The WebSocket upgrade answers beside the framework, which cannot return a 101.
export const isBridgeControlRequest=(req:Request)=>new URL(req.url).pathname===controlPath;
export function isPreviewMediaRequest(req:Request){
 return (req.method==='GET'||req.method==='HEAD')&&previewPath.exec(new URL(req.url).pathname)?.[2]==='/media';
}
// The original file streams with a fixed length, so it answers beside the framework like previews.
export function isMediaRequest(req:Request){
 if(req.method!=='GET'&&req.method!=='HEAD')return false;
 const match=mediaPath.exec(new URL(req.url).pathname);return !!match&&!match[2];
}
function mediaBindings(){const bucket=E().BUCKET;if(!bucket)throw new Error('RELAY_UNAVAILABLE');return {db:db(),bucket};}
const service=(req:Request)=>serviceFor(req,E());
// Bridge key or any signed-in Sites user (the Site access policy decides who that is).
const readable=(req:Request)=>readableFor(req,E());
const now=()=>new Date().toISOString();
async function source(){return await db().prepare('SELECT * FROM sources WHERE id=?').bind('primary-mac').first<any>();}
async function batch(statements:D1PreparedStatement[]){for(let i=0;i<statements.length;i+=40)await db().batch(statements.slice(i,i+40));}
async function ingest(req:Request){
 const length=Number(req.headers.get('content-length')||0);if(length>4*1024*1024)return json({error:'SNAPSHOT_TOO_LARGE'},413);
 const raw=await req.text();if(new TextEncoder().encode(raw).byteLength>4*1024*1024)return json({error:'SNAPSHOT_TOO_LARGE'},413);
 let jsonData:unknown;try{jsonData=JSON.parse(raw);}catch{return json({error:'INVALID_SNAPSHOT'},400);}
 const parsed=snapshotSchema.safeParse(jsonData);if(!parsed.success)return json({error:'INVALID_SNAPSHOT'},400);const data=parsed.data;
 const ids=new Set(data.contents.map(p=>p.id));if(ids.size!==data.contents.length||new Set(data.assets.map(a=>a.id)).size!==data.assets.length||data.assets.some(a=>!ids.has(a.contentId)))return json({error:'INVALID_REFERENCES'},400);
 const baseline=await source();
 const baselineId=baseline?.latest_run_id??null;
 const existing=baselineId?await db().prepare("SELECT source_revision,created_at,content_count,asset_count FROM sync_runs WHERE id=? AND status='complete'").bind(baselineId).first<{source_revision:string;created_at:string;content_count:number;asset_count:number}>():null;
 if(existing?.source_revision===data.sourceRevision)return json({runId:baselineId,contents:existing.content_count,assets:existing.asset_count,syncedAt:existing.created_at});
 const expected=req.headers.get('X-Reels-Base-Revision');
 if(expected!==null&&expected!==(existing?.source_revision??''))return json({error:'STALE_BASE_REVISION'},409);
 const t=now(),runId=crypto.randomUUID();
 await db().prepare('INSERT INTO sources(id,label,heartbeat_at,status) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,heartbeat_at=excluded.heartbeat_at,status=excluded.status').bind(data.sourceId,data.sourceLabel,t,'online').run();
 await db().prepare('INSERT INTO sync_runs(id,source_id,source_revision,created_at,status,content_count,asset_count,monitor) VALUES(?,?,?,?,?,?,?,?)').bind(runId,data.sourceId,data.sourceRevision,t,'importing',data.contents.length,data.assets.length,data.monitor?JSON.stringify(data.monitor):null).run();
 try{
 await batch(data.contents.map(p=>db().prepare('INSERT INTO contents(run_id,id,title,date,date_basis,stage,next_action,public_url,publishing_copy,route_map,route_map_status,progress) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(runId,p.id,p.title,p.date,p.dateBasis,p.stage,p.nextAction,p.publicURL,p.publishingCopy?JSON.stringify(p.publishingCopy):null,p.routeMap?JSON.stringify(p.routeMap):null,p.routeMap?'ready':p.routeMapStatus==='unavailable'?'unavailable':null,JSON.stringify({kind:p.kind,priority:p.priority,state:p.state,publications:p.publications,workflow:p.workflow}))));
 await batch(data.assets.map(a=>db().prepare('INSERT INTO assets(run_id,id,content_id,object_key,role,label,file_name,mime_type,bytes,is_directory,available,item_count,etag) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(runId,a.id,a.contentId,a.objectKey,a.role,a.label,a.fileName,a.mimeType,a.bytes,a.isDirectory?1:0,a.available?1:0,a.itemCount,a.etag)));
 const [switched]=await db().batch([
  db().prepare('UPDATE sources SET latest_run_id=?,source_updated_at=?,heartbeat_at=?,status=? WHERE id=? AND latest_run_id IS ?').bind(runId,data.sourceUpdatedAt,t,'online',data.sourceId,baselineId),
  db().prepare("UPDATE sync_runs SET status=CASE WHEN EXISTS(SELECT 1 FROM sources WHERE latest_run_id=?) THEN 'complete' ELSE 'superseded' END WHERE id=?").bind(runId,runId),
 ]);
 if(switched.meta.changes!==1){
  await db().batch([db().prepare('DELETE FROM assets WHERE run_id=?').bind(runId),db().prepare('DELETE FROM contents WHERE run_id=?').bind(runId),db().prepare("DELETE FROM sync_runs WHERE id=? AND status='superseded'").bind(runId)]);
  return json({error:'STALE_BASE_REVISION'},409);
 }
 }catch(error){
  await db().prepare("UPDATE sync_runs SET status='failed' WHERE id=? AND status='importing'").bind(runId).run();
  throw error;
 }
 // Cleanup never invalidates the receipt or deletes the currently visible snapshot.
 try{
  const obsolete=await db().prepare("SELECT id FROM sync_runs WHERE source_id=? AND status='complete' ORDER BY created_at DESC LIMIT 100 OFFSET 2").bind(data.sourceId).all<{id:string}>();
  for(const r of obsolete.results){
   const guard=' AND NOT EXISTS(SELECT 1 FROM sources WHERE latest_run_id=?)';
   await db().batch([db().prepare('DELETE FROM assets WHERE run_id=?'+guard).bind(r.id,r.id),db().prepare('DELETE FROM contents WHERE run_id=?'+guard).bind(r.id,r.id),db().prepare('DELETE FROM sync_runs WHERE id=?'+guard).bind(r.id,r.id)]);
  }
 }catch{console.error('snapshot-cleanup-failed');}
 return json({runId,contents:data.contents.length,assets:data.assets.length,syncedAt:t});
}
const mediaEnabled=()=>E().MEDIA_READS_ENABLED==="true";
import {recall} from './recall';
export async function handleApi(req:Request){
 try{
 const url=new URL(req.url),p=url.pathname;
 if(p==='/api/blog-reader'||p==='/api/bridge/blog-reader')return blogReader(req,E());
 if(/^\/api\/(bridge\/)?recall(\/draft)?$/.test(p))return await recall(req,E());
 if(p.startsWith('/api/bridge/')){
  if(!service(req))return json({error:'UNAUTHORIZED'},401);
  if(p===controlPath)return bridgeControl(req,handleApi);
  if(isDraftRequest(req))return await handleDraft(req,db(),E().BUCKET);
  if(p==='/api/bridge/snapshot'&&req.method==='PUT')return ingest(req);
  if(p==='/api/bridge/heartbeat'&&req.method==='POST'){
   const readiness=await heartbeatReadiness(req);if(!readiness.ok)return json({error:readiness.error},readiness.status);
   const t=now();
   const projected=req.headers.get('X-Reels-Projected-Revision');
   if(projected!==null&&projected!==''&&!/^[a-f0-9]{64}$/.test(projected))return json({error:'INVALID_PROJECTED_REVISION'},400);
   const projectionFields='projected_revision=?,projection_reported_at=?';
   const projection=[projected||null,projected?t:null];
   if(readiness.value)await db().prepare('UPDATE sources SET heartbeat_at=?,status=?,instructions_ready=?,instructions_reason=?,instructions_at=?,'+projectionFields+' WHERE id=?').bind(t,'online',readiness.value.ready?1:0,readiness.value.reason,t,...projection,'primary-mac').run();
   else await db().prepare('UPDATE sources SET heartbeat_at=?,status=?,'+projectionFields+' WHERE id=?').bind(t,'online',...projection,'primary-mac').run();
   if(E().BUCKET)await reapExpiredPreviews(previewBindings()).catch(()=>console.error('preview-expiry-cleanup-failed'));
   if(E().BUCKET)await reapExpiredMedia(mediaBindings()).catch(()=>console.error('media-expiry-cleanup-failed'));
   const src=await source();
   const run=src?.latest_run_id?await db().prepare('SELECT source_revision FROM sync_runs WHERE id=?').bind(src.latest_run_id).first<{source_revision:string}>():null;
   return json({ok:true,mediaEnabled:E().MEDIA_READS_ENABLED==="true",previewsEnabled:previewsEnabled(),instructionsEnabled:E().INSTRUCTIONS_ENABLED==="true",sourceRevision:run?.source_revision??null,snapshotVersion:workflowSnapshotVersion});
  }
  if(p==='/api/bridge/preview-jobs'&&req.method==='GET')return await listPreviewJobs(previewBindings(),previewsEnabled());
  const previewJob=previewJobPath.exec(p);
  if(previewJob&&req.method==='PUT'){
   if(!previewsEnabled())return json({error:'PREVIEWS_NOT_ENABLED'},503);
   return await acceptPreviewResult(req,previewJob[1],previewBindings());
  }
  if(p==='/api/bridge/jobs'&&req.method==='GET'){
   if(E().BUCKET)await reapExpiredMedia(mediaBindings()).catch(()=>console.error('media-expiry-cleanup-failed'));
   const jobs=await db().prepare("SELECT * FROM media_requests WHERE status='pending' AND expires_at>? ORDER BY created_at LIMIT 4").bind(now()).all();return json({jobs:jobs.results});
  }
  const instructions=await handleBridgeInstructions(req,E(),db(),p);if(instructions)return instructions;
  const blogEdits=await handleBridgeBlogEdits(req,E(),db(),p);if(blogEdits)return blogEdits;
  const match=/^\/api\/bridge\/jobs\/([a-f0-9-]{36})$/.exec(p);
  if(match&&req.method==='PUT'){
   if(!E().BUCKET)return json({error:'RELAY_UNAVAILABLE'},503);
   return await acceptMediaJob(req,match[1],mediaBindings());
  }
  return json({error:'NOT_FOUND'},404);
 }
 // Booleans only, never an id.
 if(p==='/api/whoami'&&req.method==='GET')return whoami(req,E());
 if(p==='/api/instructions'||p.startsWith('/api/instructions/')){const r=await handleInstructions(req,E(),db(),p);if(r)return r;}
 if(p==='/api/blog-edits'||p.startsWith('/api/blog-edits/')){const r=await handleBlogEdits(req,E(),db(),p);if(r)return r;}
 if(p==='/api/mcp')return await handleBlogEditMcp(req,E(),db);
 if(!readable(req))return json({error:'UNAUTHORIZED'},401);
 if(isDraftRequest(req))return await handleDraft(req,db(),E().BUCKET);
 if(p==='/api/briefing'&&req.method==='GET'){
  // Read the pointer, its content and its assets in the same database transaction.
  // A promotion/cleanup between separate SELECTs must not produce a partial view.
  const current="(SELECT latest_run_id FROM sources WHERE id='primary-mac')";
  const [srcRows,c,a,runs]=await db().batch<any>([
   db().prepare("SELECT label,heartbeat_at,source_updated_at,latest_run_id,projected_revision,projection_reported_at FROM sources WHERE id='primary-mac'"),
   db().prepare('SELECT * FROM contents WHERE run_id='+current+' ORDER BY date DESC,title'),
   db().prepare('SELECT id,content_id,role,label,file_name,mime_type,bytes,is_directory,available,item_count FROM assets WHERE run_id='+current),
   db().prepare("SELECT created_at,monitor,source_revision FROM sync_runs WHERE status='complete' AND id="+current),
  ]);
  const src=srcRows.results[0],run=runs.results[0];
  const online=bridgeConnected(src?.heartbeat_at,Date.now());
  if(!run)return json({source:null,contents:[],assets:[],syncedAt:null,sourceRevision:null,revisionState:online?revisionState(src?.projected_revision,null,src?.projection_reported_at):'unknown',online,mediaEnabled:false,previewsEnabled:previewsEnabled()});
  return json({mediaEnabled:E().MEDIA_READS_ENABLED==="true",previewsEnabled:previewsEnabled(),source:{label:src.label,lastSeen:src.heartbeat_at,sourceUpdatedAt:src.source_updated_at},online,sourceRevision:run.source_revision,revisionState:online?revisionState(src.projected_revision,run.source_revision,src.projection_reported_at):'unknown',syncedAt:run.created_at,monitor:run.monitor?JSON.parse(run.monitor):null,contents:c.results.map((row:any)=>({...row,...(row.progress?JSON.parse(row.progress):{}),progress:undefined,publishing_copy:row.publishing_copy?JSON.parse(row.publishing_copy):null,route_map:row.route_map?JSON.parse(row.route_map):null})),assets:a.results});
 }
 const preview=previewPath.exec(p);
 if(preview&&(preview[2]?['GET','HEAD']:['GET','POST']).includes(req.method)){
  if(!previewsEnabled())return json({error:'PREVIEWS_NOT_ENABLED'},503);
  const bindings=previewBindings();
  return await (preview[2]?previewMedia(req,url,preview[1],bindings):previewStatus(req,preview[1],bindings));
 }
 const mediaRead=mediaPath.exec(p);
 if(mediaRead&&['GET','HEAD'].includes(req.method)){
  const bindings={...mediaBindings(),enabled:mediaEnabled()};
  if(mediaRead[2])return req.method==='GET'?await mediaState(mediaRead[1],bindings):json({error:'METHOD_NOT_ALLOWED'},405);
  return await readMedia(req,mediaRead[1],bindings);
 }
 return json({error:'NOT_FOUND'},404);
 }catch(error){console.error('briefing-api',error instanceof Error?error.name:'Error');return json({error:'REQUEST_FAILED'},500);}
}
