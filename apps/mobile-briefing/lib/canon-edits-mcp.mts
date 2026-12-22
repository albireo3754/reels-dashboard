// Stateless MCP endpoint (POST /api/mcp) that lets a chat client read manuscripts and propose edits through the
// same functions as the mobile API. Closed (404) until BLOG_EDIT_CHAT_KEY is set. One JSON-RPC message per
// request, one JSON response; no sessions and no SSE.
import {isObject,onlyKeys,readBody} from './instructions.mjs';
import {applierOnline,editsEnabled,listContents,proposeEdit,readManuscript,validContentId,type BlogEditEnv} from './canon-edits.mjs';

const KEY_MIN=32,BODY_BYTES=64*1024;
const PROTOCOLS=['2025-11-25','2025-06-18','2025-03-26'];
const CHAT={ownerId:'chat',origin:'chat'} as const;
const INSTRUCTIONS=[
 '블로그 원고의 문단 하나를 고치는 제안을 보내는 도구다. 정본은 사용자의 Mac에 있고, 제안은 Mac이 반영한다.',
 '순서: blog_list_manuscripts로 글을 찾고, blog_get_manuscript로 최신 문단을 읽고, blog_propose_edit로 한 문단을 제안한다.',
 '제안 뒤 blog_get_manuscript의 items에서 상태를 확인한다. applied를 보기 전에는 반영됐다고 말하지 않는다. applierOnline이 false면 Mac이 켜질 때 반영된다고 알린다.',
].join('\n');
const CONTENT_ID={type:'string',minLength:1,maxLength:160,description:'blog_list_manuscripts가 준 contentId'};
const TOOLS=[
 {
  name:'blog_list_manuscripts',title:'블로그 원고 목록',
  description:'고칠 수 있는 블로그 원고 목록을 돌려준다. 발행된 글은 없다. applierOnline은 Mac이 지금 제안을 반영할 수 있는지다.',
  inputSchema:{type:'object',properties:{},additionalProperties:false},
  annotations:{readOnlyHint:true,openWorldHint:false},
 },
 {
  name:'blog_get_manuscript',title:'블로그 원고 읽기',
  description:'원고의 최신 문단 목록(outline)과 최근 수정 제안(items)을 돌려준다. bundle은 문단이 속한 묶음 이름이다. locked 문단은 고칠 수 없다. 제안의 결과는 items의 status로 확인하고, applied를 보기 전에는 반영됐다고 말하지 않는다.',
  inputSchema:{type:'object',properties:{contentId:CONTENT_ID},required:['contentId'],additionalProperties:false},
  annotations:{readOnlyHint:true,openWorldHint:false},
 },
 {
  name:'blog_propose_edit',title:'블로그 문단 수정 제안',
  description:'문단 하나의 글을 바꾸는 제안을 보낸다. 한 번에 한 문단이다. 문단을 추가하려면 앞 문단의 text 끝에 빈 줄을 두고 새 문단을 이어 쓴다. locked 문단은 고칠 수 없다. 결과가 queued면 아직 반영되지 않은 것이다. blog_get_manuscript로 applied를 확인하고, applierOnline이 false면 Mac이 켜질 때 반영된다고 알린다. PARAGRAPH_CHANGED가 나오면 원고를 다시 읽고 새로 제안한다.',
  inputSchema:{type:'object',properties:{
   contentId:CONTENT_ID,
   baseRevision:{type:'string',pattern:'^[a-f0-9]{64}$',description:'before를 읽었을 때 outline의 revision'},
   paragraphId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,40}$',description:'고칠 문단의 id'},
   before:{type:'string',minLength:1,maxLength:1200,description:'blog_get_manuscript가 준 그 문단의 text를 글자 하나 바꾸지 않고 그대로 복사한 값'},
   text:{type:'string',minLength:1,maxLength:1200,description:'문단 전체의 새 글'},
  },required:['contentId','baseRevision','paragraphId','before','text'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
 },
];

const json=(v:unknown,status=200,headers:Record<string,string>={})=>Response.json(v,{status,headers:{'Cache-Control':'no-store',...headers}});
type Id=string|number|null;
const reply=(id:Id,result:unknown)=>json({jsonrpc:'2.0',id,result});
const refuse=(id:Id,code:number,message:string,status=200)=>json({jsonrpc:'2.0',id,error:{code,message}},status);
const toolResult=(value:Record<string,unknown>,isError=false)=>({content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,...(isError?{isError:true}:{})});
const toolError=(error:string,detail?:Record<string,string>)=>toolResult({error,...detail},true);

async function callTool(name:string,args:Record<string,unknown>,env:BlogEditEnv,db:D1Database){
 if(!editsEnabled(env))return toolError('DISABLED');
 if(name==='blog_list_manuscripts'){
  if(!onlyKeys(args,[]))return toolError('INVALID_REQUEST');
  const [online,contents]=await Promise.all([applierOnline(db),listContents(db)]);
  return toolResult({applierOnline:online,contents});
 }
 if(name==='blog_get_manuscript'){
  if(!onlyKeys(args,['contentId'])||!validContentId(args.contentId))return toolError('INVALID_REQUEST');
  const [online,{outline,items}]=await Promise.all([applierOnline(db),readManuscript(db,args.contentId)]);
  return outline?toolResult({applierOnline:online,outline,items}):toolError('CONTENT_UNKNOWN');
 }
 if(!onlyKeys(args,['contentId','baseRevision','paragraphId','before','text']))return toolError('INVALID_REQUEST');
 // The chat client has no key of its own; one queued proposal per paragraph keeps a repeated call from doubling.
 const r=await proposeEdit(env,db,CHAT,{...args,idempotencyKey:crypto.randomUUID()});
 if(!r.ok)return toolError(r.error,r.detail);
 return toolResult({item:r.item,...(r.duplicate?{duplicate:true}:{}),applierOnline:await applierOnline(db),previewPath:'/blog/edit?content='+encodeURIComponent(r.item.contentId)});
}

export async function handleBlogEditMcp(req:Request,env:BlogEditEnv,db:()=>D1Database):Promise<Response>{
 const key=env.BLOG_EDIT_CHAT_KEY;
 if(!key||key.length<KEY_MIN)return json({error:'NOT_FOUND'},404);
 if(req.headers.get('authorization')!=='Bearer '+key)return json({error:'UNAUTHORIZED'},401,{'WWW-Authenticate':'Bearer'});
 if(req.method!=='POST')return json({error:'METHOD_NOT_ALLOWED'},405,{Allow:'POST'});
 const body=await readBody(req,BODY_BYTES);
 if(!body.ok)return body.error==='INVALID_JSON'?refuse(null,-32700,'Parse error',400):json({error:body.error},body.status);
 const m=body.value;
 if(!isObject(m)||m.jsonrpc!=='2.0')return refuse(null,-32600,'Invalid Request',400);
 // Notifications and client responses are accepted without a body.
 if(m.id===undefined&&typeof m.method==='string')return new Response(null,{status:202});
 if((typeof m.id!=='string'&&typeof m.id!=='number')||typeof m.method!=='string')return refuse(null,-32600,'Invalid Request',400);
 const id=m.id,params=isObject(m.params)?m.params:{};
 if(m.method==='initialize'){
  const asked=params.protocolVersion;
  return reply(id,{protocolVersion:PROTOCOLS.find(v=>v===asked)??PROTOCOLS[0],capabilities:{tools:{}},serverInfo:{name:'reels-blog-edits',version:'1.0.0'},instructions:INSTRUCTIONS});
 }
 if(m.method==='ping')return reply(id,{});
 if(m.method==='tools/list')return reply(id,{tools:TOOLS});
 if(m.method!=='tools/call')return refuse(id,-32601,'Method not found');
 if(!TOOLS.some(t=>t.name===params.name))return refuse(id,-32602,'Unknown tool');
 if(params.arguments!==undefined&&!isObject(params.arguments))return refuse(id,-32602,'Invalid arguments');
 return reply(id,await callTool(params.name as string,isObject(params.arguments)?params.arguments:{},env,db()));
}
