import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,rename,lstat} from 'node:fs/promises';
import path from 'node:path';
import {tsImport} from 'tsx/esm/api';
const {readMonitor,mobileWorkflows}=await tsImport('./monitor.ts',import.meta.url);
const {bridgeConnected,workflowSnapshotVersion}=await tsImport('../../packages/briefing/model.ts',import.meta.url);
const {InstructionRunner,PaseoLauncher,createInstructionApi}=await tsImport('./instructions.ts',import.meta.url);
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {projectSnapshot} from '../../packages/icloud-object-sdk/index.mjs';
import {createMediaJobPoller,createPreviewRunner} from './media-preview.mjs';
import {createBridgeControl} from './control-socket.mjs';
import {createOriginalReader,originalReadError} from './media-original.mjs';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
// Local tests and E2E inject the site URL and a key file instead of the Keychain:
// REELS_BRIDGE_URL (https, or http on loopback) + REELS_BRIDGE_KEY_FILE (0600).
async function readCredential(){
 const url=process.env.REELS_BRIDGE_URL,keyFile=process.env.REELS_BRIDGE_KEY_FILE;
 if(url||keyFile){
  if(!url||!keyFile)throw new Error('REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE go together');
  const st=await lstat(keyFile);if(!st.isFile()||(st.mode&0o077))throw new Error('Key file must be a private regular file');
  const token=(await readFile(keyFile,'utf8')).trim();if(!token)throw new Error('Key file is empty');
  const u=new URL(url);if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)))throw new Error('HTTPS required');
  return {url,token};
 }
 const account=process.argv[2];if(!account)throw new Error('A Keychain account is required');
 // Release folders share one helper binary (its Keychain access is granted to that file): REELS_BRIDGE_KEYCHAIN_HELPER.
 const helper=process.env.REELS_BRIDGE_KEYCHAIN_HELPER??path.join(repo,'artifacts/mobile-bridge/keychain');
 const credential=JSON.parse(execFileSync(helper,['read',account],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
 if(new URL(credential.url).protocol!=='https:')throw new Error('HTTPS required');
 return credential;
}
const credential=await readCredential();
const origin=new URL(credential.url);
const root=process.env.REELS_BRIDGE_DATA_DIR??path.join(os.homedir(),'Library/Application Support/Reels Dashboard/mobile-bridge');await mkdir(root,{recursive:true,mode:0o700});
let snapshot=null;
try{const cached=JSON.parse(await readFile(path.join(root,'registry.json'),'utf8'));snapshot=cached.snapshot;}catch{}
// The app serves MCP over local HTTP; connect lazily so an app that is not running yet is only "unavailable".
const mcpUrl=new URL(process.env.REELS_MCP_URL??'http://127.0.0.1:4319/mcp');let client=null;
const shutdown=new AbortController();
const auth={'OAI-Sites-Authorization':'Bearer '+credential.token,'X-Reels-Bridge-Key':credential.token};
const control=createBridgeControl(origin,auth,shutdown.signal);
const log=(message)=>console.log(new Date().toISOString(),message);
const registry=path.join(root,'registry.json');
const readOriginal=createOriginalReader({registry});
const runtime=path.join(repo,'native/editor-engine/.build/runtime/bin');
const jobs=createMediaJobPoller({
 request,pollOriginal,log,
 runPreview:createPreviewRunner({
  registry,cacheDir:path.join(os.homedir(),'Library/Caches/Reels Dashboard/mobile-preview'),
  ffmpeg:process.env.REELS_PREVIEW_FFMPEG??path.join(runtime,'ffmpeg'),
  ffprobe:process.env.REELS_PREVIEW_FFPROBE??path.join(runtime,'ffprobe'),
 }),
});
function stop(){shutdown.abort();void jobs.stop();}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
// The code revision and the last snapshot the site accepted let the live installer confirm the new bridge.
let codeRevision=null;try{codeRevision=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();}catch{}
// localRevision: the snapshot this process last built or reused; acceptedRevision: the last one the site
// confirmed holding; projectedAt: when this process last built one from the running app (null = cache only).
let rejectedRevision=null;
let summary={syncedAt:null,contentCount:null,assetCount:null,localRevision:null,acceptedRevision:null,projectedAt:null};
try{const saved=JSON.parse(await readFile(path.join(root,'status.json'),'utf8'));summary={syncedAt:saved.syncedAt,contentCount:saved.contentCount,assetCount:saved.assetCount,localRevision:null,acceptedRevision:null,projectedAt:null};}catch{}
async function reportStatus(connected){
 const status={siteUrl:origin.origin,connected,checkedAt:new Date().toISOString(),...summary,codeRevision,pid:process.pid};
 const temp=path.join(root,'status.json.tmp');
 await writeFile(temp,JSON.stringify(status),{mode:0o600});await rename(temp,path.join(root,'status.json'));
}
function rawRequest(route,options={}){
 return fetch(new URL(route,origin),{...options,headers:{...auth,...options.headers},redirect:'manual',signal:AbortSignal.timeout(30000)});
}
async function request(route,options={}){
 const {signal,...init}=options;
 const r=(await control(route,options))??await fetch(new URL(route,origin),{...init,headers:{...auth,...init.headers},redirect:'manual',signal:AbortSignal.any([shutdown.signal,AbortSignal.timeout(30000),...(signal?[signal]:[])])});
 if(!r.ok)throw Object.assign(new Error(`Remote request failed (${r.status})`),{status:r.status});return r;
}
// Sites instructions: off unless <root>/instructions.json enables them. Runs in its own
// loop so media polling, heartbeats and metadata sync never wait on Paseo.
const instructions=new InstructionRunner({root,api:createInstructionApi(rawRequest),launcher:new PaseoLauncher(),log});
let lastReachable=null;
const heartbeat=async()=>{
 const response=await request('/api/bridge/heartbeat',{method:'POST',headers:{
  'Content-Type':'application/json',
  'X-Reels-Projected-Revision':summary.projectedAt?summary.localRevision??'':'',
 },body:JSON.stringify(instructions.heartbeat())});
 lastReachable=new Date().toISOString();
 return response;
};
async function instructionLoop(){
 while(!shutdown.signal.aborted){
  try{await instructions.tick();}catch{log('Instruction tick failed.');}
  for(let i=0;i<10&&!shutdown.signal.aborted;i++)await new Promise(r=>setTimeout(r,1000));
 }
 await instructions.release().catch(()=>{});
}
// Manuscript edits from the mobile site or a GPT chat: off unless <root>/blog-edits.json enables them.
// A bridge that cannot load this module keeps doing everything else.
async function blogEditLoop(){
 let runner;
 try{
  const {createBlogEditRunner,readEditableProjects}=await tsImport('./blog-edits.ts',import.meta.url);
  const userData=process.env.REELS_USER_DATA||path.join(os.homedir(),'Library/Application Support/Reels Dashboard');
  runner=createBlogEditRunner({root,request:rawRequest,projects:()=>readEditableProjects(userData),log});
 }catch{log('Blog edits unavailable; the module could not be loaded.');return;}
 let nextLog=0;
 while(!shutdown.signal.aborted){
  try{await runner.tick();}catch{if(Date.now()>nextLog){log('Blog edit tick failed. Retrying.');nextLog=Date.now()+60000;}}
  for(let i=0;i<10&&!shutdown.signal.aborted;i++)await new Promise(r=>setTimeout(r,1000));
 }
}
async function mcp(name,args={}){
 try{
  if(!client){
   client=new Client({name:'reels-mobile-bridge',version:'1'});
   await client.connect(new StreamableHTTPClientTransport(mcpUrl));
  }
  const r=await client.callTool({name,arguments:args},{timeout:20000});
  if(r.isError)throw new Error('Local app unavailable');
  return r.structuredContent;
 }catch(error){
  // A desktop restart retires the old MCP session. Reopen on the next tick.
  const previous=client;client=null;
  await previous?.close().catch(()=>{});
  throw error;
 }
}
async function refresh(){
 let beat;
 try{beat=await (await heartbeat()).json();}catch(error){
  summary.localRevision=null;summary.projectedAt=null;
  throw error;
 }
 if(!shutdown.signal.aborted)jobs.updateHeartbeat(beat);
 summary.acceptedRevision=beat.sourceRevision??null;
 let candidate=null;
 try{
  await mcp('reels_get_app_state');
  // Named, so that the app's default view does not matter.
  const state=await mcp('reels_list_projects',{view:'full'});
  // A summary has no files, dates or post links; a snapshot made from it would drop them from the site.
  if(state.view==='summary')throw new Error('SUMMARY_VIEW');
  const weeklyGoals=await mcp('reels_get_weekly_goals');
  projectProgress=state.projectProgress??null;
  const progress=await readMonitor(state.dashboard,path.dirname(root),weeklyGoals);
  candidate=await projectSnapshot(state.dashboard,'로컬 Mac',{
   ...progress,workflows:mobileWorkflows(state.projectProgress, state.dashboard.projects),
   workflowVersion:beat.snapshotVersion===workflowSnapshotVersion?workflowSnapshotVersion:undefined,
   countFolders:false,knownCounts:Object.fromEntries((snapshot?.assets??[]).filter(a=>a.isDirectory).map(a=>[a.objectKey,a.itemCount])),
  });
  summary.localRevision=candidate.snapshot.sourceRevision;
  summary.projectedAt=new Date().toISOString();
 }catch(error){
  summary.localRevision=null;
  summary.projectedAt=null;
  log(error?.message==='SUMMARY_VIEW'
   ?'The app answers list_projects with a summary by default, which is not enough for a snapshot; retaining the last accepted snapshot.'
   :'Local projection unavailable; retaining the last accepted snapshot.');
 }
 // Never republish an old cached snapshot when the source cannot be read.
 if(candidate){
  if(beat.sourceRevision!==candidate.snapshot.sourceRevision){
   if(beat.snapshotVersion===workflowSnapshotVersion)await heartbeat();
   const headers={'Content-Type':'application/json'};
   if(beat.snapshotVersion===workflowSnapshotVersion)headers['X-Reels-Base-Revision']=beat.sourceRevision??'';
   const revision=candidate.snapshot.sourceRevision;
   if(rejectedRevision!==revision){
    try{
     const result=await (await request('/api/bridge/snapshot',{
      method:'PUT',headers,body:JSON.stringify(candidate.snapshot),
     })).json();
     log(`Synced ${result.contents} content entries and ${result.assets} resource records.`);
     rejectedRevision=null;
    }catch(error){
     if(error.status===400||error.status===413){
      rejectedRevision=revision;
      log(`Snapshot rejected by the site (${error.status}); waiting for a new projection or bridge restart.`);
     }else throw error;
    }
   }
  }
  const receipt=await (await heartbeat()).json();
  summary.acceptedRevision=receipt.sourceRevision??null;
  if(receipt.sourceRevision!==candidate.snapshot.sourceRevision&&rejectedRevision!==candidate.snapshot.sourceRevision)throw new Error('SNAPSHOT_NOT_CURRENT');
  if(receipt.sourceRevision===candidate.snapshot.sourceRevision){
   const temp=path.join(root,'registry.json.tmp');
   await writeFile(temp,JSON.stringify({objects:candidate.objects.exportRegistry(),snapshot:candidate.snapshot}),{mode:0o600});
   await rename(temp,registry);
   snapshot=candidate.snapshot;
  }
 }
 if(!candidate&&beat.snapshotVersion===workflowSnapshotVersion)await heartbeat();
 const remote=await (await request('/api/briefing')).json();
 summary={...summary,acceptedRevision:remote.sourceRevision===undefined?summary.acceptedRevision:remote.sourceRevision,syncedAt:remote.syncedAt??null,contentCount:remote.contents.length,assetCount:remote.assets.length};
 await reportStatus(true);
}
async function pollOriginal(){
 const {jobs}=await (await request('/api/bridge/jobs')).json();
 if(jobs.length)log(`Received ${jobs.length} media request(s).`);
 await Promise.all(jobs.map(async job=>{
  try{log('Reading requested file range.');const bytes=await readOriginal(job);log('File range ready; forwarding.');await request('/api/bridge/jobs/'+job.id,{method:'PUT',body:bytes,headers:{'Content-Type':'application/octet-stream'}});}
  catch(e){const known=['SOURCE_CHANGED','SOURCE_UNAVAILABLE','NOT_LOCAL','READ_TIMEOUT'].includes(e?.message)?e.message:originalReadError(e);log('Media request failed: '+known);await request('/api/bridge/jobs/'+job.id,{method:'PUT',headers:{'X-Reels-Source-Error':known}}).catch(()=>{});}
 }));
}
let nextSync=0,nextHeartbeat=0,nextFailureLog=0;
// The cards' current runs from the last app read; picks which recall run of a card goes to the phone.
let projectProgress=null;
// Every run waiting on its recall step, while <root>/recall.json exists (its content is not read).
// Offline notes are retried separately from heartbeats.
async function recallLoop(){
 const file=path.join(root,'recall.json');
 let tick=null,failed=false;
 while(!shutdown.signal.aborted){
  try{
   const enabled=await lstat(file).then(()=>true,e=>{if(e.code!=='ENOENT')throw e;return false;});
   if(!enabled)tick=null;
   else if(!tick){
    const {createRecallBoard}=await import('./recall-sync.mjs');
    const {workflowRequest}=await tsImport('../../src/backend/workflow/client.ts',import.meta.url);
    const {recallRunsByProject}=await tsImport('../../src/domain/content/recall-runs.ts',import.meta.url);
    tick=createRecallBoard({request,
     workflow:(action,input)=>workflowRequest(action,input,undefined,AbortSignal.timeout(12000)),
     choose:runs=>recallRunsByProject(runs,new Map((projectProgress??[]).map(p=>[p.projectId,p]))),
    });
   }
   if(tick)await tick();
   if(failed)log('Recall sync recovered.');
   failed=false;
  }catch{if(!failed)log('Recall sync pending; local and remote notes retained.');failed=true;}
  for(let i=0;i<12&&!shutdown.signal.aborted;i++)await new Promise(r=>setTimeout(r,1000));
 }
}
const recallTask=recallLoop();
const instructionTask=instructionLoop();
const blogEditTask=blogEditLoop();
try{
 while(!shutdown.signal.aborted){
  try{
   if(Date.now()>=nextSync){nextSync=Date.now()+60000;await refresh();}
   if(Date.now()>=nextHeartbeat){const beat=await (await heartbeat()).json();if(shutdown.signal.aborted)break;jobs.updateHeartbeat(beat);summary.acceptedRevision=beat.sourceRevision??null;nextHeartbeat=Date.now()+10000;await reportStatus(true);}
   await jobs.poll();
  }catch{if(shutdown.signal.aborted)break;await reportStatus(bridgeConnected(lastReachable,Date.now())).catch(()=>{});if(Date.now()>nextFailureLog){log('Remote update unavailable; last accepted metadata retained. Retrying.');nextFailureLog=Date.now()+60000;}}
  await new Promise(r=>setTimeout(r,1000));
 }
}finally{await jobs.stop();await instructionTask.catch(()=>{});await blogEditTask;await recallTask.catch(()=>{});await client?.close();}
