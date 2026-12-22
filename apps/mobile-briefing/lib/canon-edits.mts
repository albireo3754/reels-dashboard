// Edit proposals for the Mac's canonical manuscripts. The site never owns a manuscript: it keeps the last
// paragraph list the Mac uploaded and the one-paragraph proposals waiting for the Mac to apply.
// Anyone the Site lets in may propose/cancel/list (same rule as instructions); only the bridge key can sync
// outlines or report results. Nothing here logs manuscript text or owner ids.
import {cleanText,isObject,onlyKeys,owner,readBody,sameOrigin,UUID,type Check,type InstructionEnv} from './instructions.mjs';

export type BlogEditEnv={BLOG_EDITS_ENABLED?:string;BLOG_EDIT_CHAT_KEY?:string};
export type OutlineParagraph={id:string;bundle:string;text:string;locked?:true};
export type Outline={contentId:string;title:string;revision:string;updatedAt:string;paragraphs:OutlineParagraph[]};
export type OutlineSummary={contentId:string;title:string;revision:string;updatedAt:string;paragraphCount:number};
export type BlogEditOrigin='mobile'|'chat';
export type BlogEditItem={
 id:string;contentId:string;paragraphId:string;baseRevision:string;
 before:string;text:string;origin:BlogEditOrigin;
 status:'queued'|'applied'|'conflict'|'rejected'|'cancelled';
 createdAt:string;updatedAt:string;finishedAt:string|null;
 resultRevision:string|null;errorCode:string|null;warning:string|null;
};
export const EDIT_LIMITS={
 textChars:1200,bodyBytes:16*1024,
 queueMax:30,perMinute:10,listSize:30,
 syncEdits:10,syncOutlines:300,syncBytes:64*1024,
 outlineParagraphs:600,outlineBytes:1024*1024,
 onlineMs:45_000,contentIdChars:160,
} as const;
export const RESULT_ERRORS={
 conflict:['PARAGRAPH_CHANGED','PARAGRAPH_MISSING'],
 rejected:['CONTENT_UNAVAILABLE','TEXT_INVALID','VALIDATION_FAILED','APPLY_FAILED'],
} as const;
const ITEM_COLUMNS='id,content_id AS contentId,paragraph_id AS paragraphId,base_revision AS baseRevision,before,text,origin,status,created_at AS createdAt,updated_at AS updatedAt,finished_at AS finishedAt,result_revision AS resultRevision,error_code AS errorCode,warning';
const REVISION=/^[a-f0-9]{64}$/;
const PARAGRAPH_ID=/^[A-Za-z0-9_-]{1,40}$/;

const json=(v:unknown,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
const iso=(ms:number)=>new Date(ms).toISOString();
export const editsEnabled=(env:BlogEditEnv)=>env.BLOG_EDITS_ENABLED==='true';

// ---- validation -----------------------------------------------------------
export const validContentId=(v:unknown):v is string=>typeof v==='string'&&v.length>=1&&v.length<=EDIT_LIMITS.contentIdChars;
export const validRevision=(v:unknown):v is string=>typeof v==='string'&&REVISION.test(v);
export const validParagraphId=(v:unknown):v is string=>typeof v==='string'&&PARAGRAPH_ID.test(v);
export type EditInput={idempotencyKey:string;contentId:string;baseRevision:string;paragraphId:string;before:string;text:string};
/** `before` is compared byte for byte with the outline, so it is never trimmed or normalised. */
export function cleanEdit(v:unknown):Check<EditInput>{
 const bad=(error:string,status:400|413=400)=>({ok:false as const,status,error});
 if(!isObject(v)||!onlyKeys(v,['idempotencyKey','contentId','baseRevision','paragraphId','before','text']))return bad('INVALID_REQUEST');
 if(!validContentId(v.contentId)||typeof v.before!=='string'||!v.before)return bad('INVALID_REQUEST');
 if(typeof v.idempotencyKey!=='string'||!UUID.test(v.idempotencyKey))return bad('IDEMPOTENCY_KEY_REQUIRED');
 if(!validRevision(v.baseRevision))return bad('REVISION_INVALID');
 if(!validParagraphId(v.paragraphId))return bad('PARAGRAPH_INVALID');
 const text=cleanText(v.text);if(!text.ok)return text;
 if(text.value===v.before||v.text===v.before)return bad('NO_CHANGE');
 if(text.value.length>EDIT_LIMITS.textChars||v.before.length>EDIT_LIMITS.textChars)return bad('TEXT_TOO_LONG',413);
 return {ok:true,value:{idempotencyKey:v.idempotencyKey.toLowerCase(),contentId:v.contentId,baseRevision:v.baseRevision,paragraphId:v.paragraphId,before:v.before,text:text.value}};
}
// Bridge bodies: fields this version does not know are ignored, not refused, so a newer bridge keeps working
// with an older site. Known fields are checked strictly and only known fields are stored.
export function cleanOutline(v:unknown):Omit<Outline,'updatedAt'>|null{
 if(!isObject(v)||!validContentId(v.contentId)||typeof v.title!=='string'||!validRevision(v.revision))return null;
 if(!Array.isArray(v.paragraphs)||v.paragraphs.length>EDIT_LIMITS.outlineParagraphs)return null;
 const paragraphs:OutlineParagraph[]=[],seen=new Set<string>();
 for(const p of v.paragraphs as unknown[]){
  if(!isObject(p)||!validParagraphId(p.id)||seen.has(p.id)||typeof p.bundle!=='string'||typeof p.text!=='string')return null;
  if(p.locked!==undefined&&typeof p.locked!=='boolean')return null;
  seen.add(p.id);
  paragraphs.push({id:p.id,bundle:p.bundle,text:p.text,...(p.locked?{locked:true as const}:{})});
 }
 return {contentId:v.contentId,title:v.title,revision:v.revision,paragraphs};
}
export type EditResult={status:'applied'|'conflict'|'rejected';resultRevision:string|null;errorCode:string|null;warning:string|null};
export function cleanResult(v:unknown):EditResult|null{
 if(!isObject(v))return null;
 if(v.status==='applied'){
  if(!validRevision(v.resultRevision)||(v.warning!=null&&v.warning!=='CONCURRENT_EDIT'))return null;
  return {status:'applied',resultRevision:v.resultRevision,errorCode:null,warning:v.warning==null?null:'CONCURRENT_EDIT'};
 }
 if(v.status!=='conflict'&&v.status!=='rejected')return null;
 if(!(RESULT_ERRORS[v.status] as readonly unknown[]).includes(v.errorCode))return null;
 return {status:v.status,resultRevision:null,errorCode:v.errorCode as string,warning:null};
}

// ---- shared by the mobile API and the chat tools ----------------------------
export async function applierOnline(db:D1Database){
 const src=await db.prepare('SELECT blog_edits_at AS at FROM sources WHERE id=?').bind('primary-mac').first<{at:string|null}>();
 return !!src?.at&&Date.now()-Date.parse(src.at)<EDIT_LIMITS.onlineMs;
}
export async function listContents(db:D1Database):Promise<OutlineSummary[]>{
 return (await db.prepare('SELECT content_id AS contentId,title,revision,updated_at AS updatedAt,json_array_length(paragraphs) AS paragraphCount FROM blog_outlines ORDER BY updated_at DESC,content_id').all<OutlineSummary>()).results;
}
async function readOutline(db:D1Database,contentId:string):Promise<Outline|null>{
 const row=await db.prepare('SELECT content_id AS contentId,title,revision,updated_at AS updatedAt,paragraphs FROM blog_outlines WHERE content_id=?').bind(contentId).first<Omit<Outline,'paragraphs'>&{paragraphs:string}>();
 return row?{...row,paragraphs:JSON.parse(row.paragraphs) as OutlineParagraph[]}:null;
}
export async function readManuscript(db:D1Database,contentId:string):Promise<{outline:Outline|null;items:BlogEditItem[]}>{
 const [outline,items]=await Promise.all([
  readOutline(db,contentId),
  db.prepare('SELECT '+ITEM_COLUMNS+' FROM blog_edits WHERE content_id=? ORDER BY created_at DESC,id LIMIT ?').bind(contentId,EDIT_LIMITS.listSize).all<BlogEditItem>(),
 ]);
 return {outline,items:items.results};
}
export type ProposeResult={ok:true;status:200|201;item:BlogEditItem;duplicate?:true}|{ok:false;status:number;error:string;detail?:Record<string,string>};
export async function proposeEdit(env:BlogEditEnv,db:D1Database,who:{ownerId:string;origin:BlogEditOrigin},input:unknown):Promise<ProposeResult>{
 const fail=(status:number,error:string,detail?:Record<string,string>):ProposeResult=>({ok:false,status,error,...(detail?{detail}:{})});
 if(!editsEnabled(env))return fail(403,'DISABLED');
 const parsed=cleanEdit(input);if(!parsed.ok)return fail(parsed.status,parsed.error);
 const v=parsed.value,{ownerId,origin}=who;
 // Idempotency before everything else: a resend answers with the first proposal, whatever became of it.
 const existing=async():Promise<ProposeResult|null>=>{
  const row=await db.prepare('SELECT '+ITEM_COLUMNS+' FROM blog_edits WHERE owner_id=? AND idempotency_key=?').bind(ownerId,v.idempotencyKey).first<BlogEditItem>();
  if(!row)return null;
  const same=row.contentId===v.contentId&&row.paragraphId===v.paragraphId&&row.baseRevision===v.baseRevision&&row.before===v.before&&row.text===v.text;
  return same?{ok:true,status:200,item:row,duplicate:true}:fail(409,'IDEMPOTENCY_CONFLICT');
 };
 const prior=await existing();if(prior)return prior;
 const outline=await readOutline(db,v.contentId);if(!outline)return fail(404,'CONTENT_UNKNOWN');
 const paragraph=outline.paragraphs.find(p=>p.id===v.paragraphId);
 if(!paragraph||paragraph.text!==v.before)return fail(409,'PARAGRAPH_CHANGED',{revision:outline.revision});
 if(paragraph.locked)return fail(409,'PARAGRAPH_LOCKED');
 const count=async(sql:string,...args:unknown[])=>(await db.prepare(sql).bind(...args).first<{n:number}>())?.n??0;
 // A second round only happens when the blocking proposal was settled between the insert and the lookups.
 for(let round=0;round<2;round++){
  const nowMs=Date.now(),at=iso(nowMs),minute=iso(nowMs-60_000);
  // Limits and the insert are one statement; both unique indexes (resend, one queued per paragraph) refuse quietly.
  const item=await db.prepare("INSERT INTO blog_edits(id,owner_id,idempotency_key,origin,content_id,paragraph_id,base_revision,before,text,status,created_at,updated_at) SELECT ?,?,?,?,?,?,?,?,?,'queued',?,? WHERE (SELECT count(*) FROM blog_edits WHERE owner_id=? AND created_at>?)<? AND (SELECT count(*) FROM blog_edits WHERE status='queued')<? ON CONFLICT DO NOTHING RETURNING "+ITEM_COLUMNS)
   .bind(crypto.randomUUID(),ownerId,v.idempotencyKey,origin,v.contentId,v.paragraphId,v.baseRevision,v.before,v.text,at,at,ownerId,minute,EDIT_LIMITS.perMinute,EDIT_LIMITS.queueMax).first<BlogEditItem>();
  if(item)return {ok:true,status:201,item};
  const raced=await existing();if(raced)return raced;
  const pending=await db.prepare('SELECT '+ITEM_COLUMNS+" FROM blog_edits WHERE content_id=? AND paragraph_id=? AND status='queued'").bind(v.contentId,v.paragraphId).first<BlogEditItem>();
  if(pending?.text===v.text)return {ok:true,status:200,item:pending,duplicate:true};
  if(await count('SELECT count(*) AS n FROM blog_edits WHERE owner_id=? AND created_at>?',ownerId,minute)>=EDIT_LIMITS.perMinute)return fail(429,'RATE_LIMITED');
  if(await count("SELECT count(*) AS n FROM blog_edits WHERE status='queued'")>=EDIT_LIMITS.queueMax)return fail(429,'QUEUE_FULL');
  if(pending)return fail(409,'PARAGRAPH_PENDING',{id:pending.id});
 }
 return fail(429,'RATE_LIMITED');
}

// ---- site user API ----------------------------------------------------------
export async function handleBlogEdits(req:Request,env:InstructionEnv&BlogEditEnv,db:D1Database,path:string):Promise<Response|null>{
 const cancel=/^\/api\/blog-edits\/([0-9a-f-]{36})\/cancel$/.exec(path);
 if(path!=='/api/blog-edits'&&!cancel)return null;
 const who=owner(req,env);if(!who.ok)return json({error:who.error},who.status);
 if(!cancel&&req.method==='GET'){
  const contentId=new URL(req.url).searchParams.get('content'),enabled=editsEnabled(env);
  if(contentId===null){
   const [online,contents,items]=await Promise.all([applierOnline(db),listContents(db),db.prepare('SELECT '+ITEM_COLUMNS+' FROM blog_edits ORDER BY created_at DESC,id LIMIT ?').bind(EDIT_LIMITS.listSize).all<BlogEditItem>()]);
   return json({enabled,applierOnline:online,contents,items:items.results});
  }
  if(!validContentId(contentId))return json({error:'INVALID_REQUEST'},400);
  const [online,manuscript]=await Promise.all([applierOnline(db),readManuscript(db,contentId)]);
  return json({enabled,applierOnline:online,...manuscript});
 }
 if(req.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405);
 if(!sameOrigin(req))return json({error:'CROSS_SITE'},403);
 if(!cancel&&!editsEnabled(env))return json({error:'DISABLED'},403);
 const body=await readBody(req,EDIT_LIMITS.bodyBytes);if(!body.ok)return json({error:body.error},body.status);
 if(cancel){
  // Cancelling stays possible while the feature is off.
  if(!isObject(body.value)||Object.keys(body.value).length)return json({error:'INVALID_REQUEST'},400);
  const at=iso(Date.now());
  const item=await db.prepare("UPDATE blog_edits SET status='cancelled',updated_at=?,finished_at=? WHERE id=? AND status='queued' RETURNING "+ITEM_COLUMNS).bind(at,at,cancel[1]).first<BlogEditItem>();
  if(item)return json({item});
  const row=await db.prepare('SELECT status FROM blog_edits WHERE id=?').bind(cancel[1]).first<{status:string}>();
  return row?json({error:'NOT_CANCELLABLE',status:row.status},409):json({error:'NOT_FOUND'},404);
 }
 const r=await proposeEdit(env,db,{ownerId:who.id,origin:'mobile'},body.value);
 return r.ok?json({item:r.item,...(r.duplicate?{duplicate:true}:{})},r.status):json({error:r.error,...r.detail},r.status);
}

// ---- bridge API (service key only; the caller has already checked it) --------
export async function handleBridgeBlogEdits(req:Request,env:BlogEditEnv,db:D1Database,path:string):Promise<Response|null>{
 const result=/^\/api\/bridge\/blog-edits\/([0-9a-f-]{36})\/result$/.exec(path);
 if(path==='/api/bridge/blog-edits/sync')return req.method==='POST'?sync(req,env,db):json({error:'METHOD_NOT_ALLOWED'},405);
 if(path==='/api/bridge/blog-edits/outline')return req.method==='PUT'?putOutline(req,db):json({error:'METHOD_NOT_ALLOWED'},405);
 if(result)return req.method==='POST'?report(req,db,result[1]):json({error:'METHOD_NOT_ALLOWED'},405);
 return null;
}
async function sync(req:Request,env:BlogEditEnv,db:D1Database){
 const body=await readBody(req,EDIT_LIMITS.syncBytes);if(!body.ok)return json({error:body.error},body.status);
 const list=isObject(body.value)?body.value.outlines:null;
 if(!Array.isArray(list)||list.length>EDIT_LIMITS.syncOutlines)return json({error:'INVALID_REQUEST'},400);
 const outlines=new Map<string,string>();
 for(const o of list as unknown[]){
  if(!isObject(o)||!validContentId(o.contentId)||!validRevision(o.revision))return json({error:'INVALID_REQUEST'},400);
  outlines.set(o.contentId,o.revision);
 }
 if(!editsEnabled(env))return json({enabled:false,want:[],edits:[]});
 // The id list travels as one JSON parameter: D1 allows only 100 bound parameters per statement.
 const [,,stored,edits]=await db.batch<Record<string,unknown>>([
  db.prepare('UPDATE sources SET blog_edits_at=? WHERE id=?').bind(iso(Date.now()),'primary-mac'),
  db.prepare('DELETE FROM blog_outlines WHERE content_id NOT IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...outlines.keys()])),
  db.prepare('SELECT content_id AS contentId,revision FROM blog_outlines'),
  db.prepare("SELECT id,content_id AS contentId,paragraph_id AS paragraphId,base_revision AS baseRevision,before,text,origin,created_at AS createdAt FROM blog_edits WHERE status='queued' ORDER BY created_at,id LIMIT ?").bind(EDIT_LIMITS.syncEdits),
 ]);
 const have=new Map(stored.results.map(r=>[r.contentId,r.revision]));
 return json({enabled:true,want:[...outlines].filter(([id,revision])=>have.get(id)!==revision).map(([id])=>id),edits:edits.results});
}
async function putOutline(req:Request,db:D1Database){
 const body=await readBody(req,EDIT_LIMITS.outlineBytes);if(!body.ok)return json({error:body.error},body.status);
 const o=cleanOutline(body.value);if(!o)return json({error:'INVALID_OUTLINE'},400);
 await db.prepare('INSERT INTO blog_outlines(content_id,title,revision,paragraphs,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(content_id) DO UPDATE SET title=excluded.title,revision=excluded.revision,paragraphs=excluded.paragraphs,updated_at=excluded.updated_at')
  .bind(o.contentId,o.title,o.revision,JSON.stringify(o.paragraphs),iso(Date.now())).run();
 return json({ok:true});
}
async function report(req:Request,db:D1Database,id:string){
 const body=await readBody(req,EDIT_LIMITS.bodyBytes);if(!body.ok)return json({error:body.error},body.status);
 const next=cleanResult(body.value);if(!next)return json({error:'INVALID_REQUEST'},400);
 const at=iso(Date.now());
 // The manuscript is the fact: an edit the Mac applied is applied even if it was cancelled here meanwhile.
 const from=next.status==='applied'?"status IN ('queued','cancelled')":"status='queued'";
 const item=await db.prepare('UPDATE blog_edits SET status=?,updated_at=?,finished_at=?,result_revision=?,error_code=?,warning=? WHERE id=? AND '+from+' RETURNING '+ITEM_COLUMNS)
  .bind(next.status,at,at,next.resultRevision,next.errorCode,next.warning,id).first<BlogEditItem>();
 if(item)return json({item});
 const row=await db.prepare('SELECT '+ITEM_COLUMNS+' FROM blog_edits WHERE id=?').bind(id).first<BlogEditItem>();
 if(!row)return json({error:'NOT_FOUND'},404);
 if(row.status===next.status||row.status==='cancelled')return json({item:row,unchanged:true});
 return json({error:'TRANSITION_NOT_ALLOWED',status:row.status},409);
}
