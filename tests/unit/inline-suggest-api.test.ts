import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp,readFile,realpath,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import type {ThreadEvent} from "@openai/codex-sdk";
import {CodexExecutor,type SdkFactory} from "../../src/app/workflow/codex-executor";
import {WorkflowRuntime} from "../../src/app/workflow/runtime";
import {ApiCreditGuard} from "../../src/desktop/api-credit";
import {createSuggestApi} from "../../src/desktop/suggest-api";

// Synthetic text, fake keys and a fake provider only: nothing leaves the machine.
const input=(id=randomUUID())=>({
 id,paragraphId:"P3",title:"합성 산책 기록",before:"벤치에서 잠시 쉬었어요.",after:"",
 context:"¶ P3\n벤치에서 잠시 쉬었어요.",rules:"존댓말 유지",guidance:"사실만 쓴다",
});
const answer={suggestions:[{text:"바람이 정말 좋았어요."}]};
const usage={input_tokens:1000,output_tokens:100};
const openaiBody=(output:unknown=answer,status="completed")=>({status,usage,output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(output)}]}]});
const claudeBody={stop_reason:"tool_use",usage,content:[{type:"tool_use",name:"inline_suggestions",input:answer}]};
const respond=(body:unknown,status=200)=>async()=>new Response(JSON.stringify(body),{status});

async function credit(over:{exclusiveSpend?:boolean;remainingUsd?:number;env?:NodeJS.ProcessEnv}={}){
 const root=await realpath(await mkdtemp(path.join(tmpdir(),"suggest-api-")));
 const now=Date.now();
 const observation={observedAt:new Date(now-60_000).toISOString(),expiresAt:new Date(now+86_400_000).toISOString(),totalUsd:100,remainingUsd:over.remainingUsd??60,exclusiveSpend:over.exclusiveSpend??true};
 await writeFile(path.join(root,"meeting-credit-observations.json"),JSON.stringify({openai:observation,claude:observation}),{mode:0o600});
 const env:NodeJS.ProcessEnv={OPENAI_API_KEY:"sk-proj-fake",ANTHROPIC_API_KEY:"sk-ant-apifake",REELS_SUGGEST_API:"openai",...over.env};
 const guard=new ApiCreditGuard(root,env);
 const journal=async()=>(await readFile(path.join(root,"meeting-credit-reservations.jsonl"),"utf8").catch(()=>"")).split("\n").filter(Boolean).map(line=>JSON.parse(line));
 return {root,env,guard,journal,close:()=>rm(root,{recursive:true,force:true})};
}
function api(f:Awaited<ReturnType<typeof credit>>,provider:(url:string,init:RequestInit)=>Promise<Response>,now?:()=>number){
 const calls:{url:string;init:RequestInit}[]=[],warnings:string[]=[];
 const run=createSuggestApi(f.guard,{env:f.env,now,warn:m=>warnings.push(m),fetch:(async(url:string,init:RequestInit)=>{calls.push({url,init});return provider(url,init);}) as typeof fetch});
 return {run,calls,warnings};
}
const live=()=>new AbortController().signal;

test("stays off without the switch, an official key, a confirmed exclusive balance or spare credit",async()=>{
 for(const over of [
  {env:{REELS_SUGGEST_API:undefined,REELS_MEETING_API_ENABLED:"1"}},
  {env:{REELS_SUGGEST_API:"1"}},
  {exclusiveSpend:false},
  {remainingUsd:10},
  {env:{OPENAI_API_KEY:"sk-not-a-project-key",REELS_MEETING_CREDENTIALS_FILE:undefined}},
  {env:{OPENAI_BASE_URL:"https://proxy.example/v1"}},
 ]){
  const f=await credit(over);
  try{
   const a=api(f,respond(openaiBody()));
   assert.equal(await a.run(input(),live()),undefined,JSON.stringify(over));
   assert.equal(a.calls.length,0);
   assert.deepEqual(await f.journal(),[]);
  }finally{await f.close();}
 }
});

test("the suggestion switch does not turn the meeting-note API on",async()=>{
 const f=await credit();
 try{assert.equal(await f.guard.reserveLease("openai",0.01,"meeting-notes"),undefined);}finally{await f.close();}
});

test("one official request, the same output shape, and the reservation settled to usage",async()=>{
 for(const [provider,body,url,rate] of [
  ["openai",openaiBody(),"https://api.openai.com/v1/responses",[0.4,1.6]],
  ["claude",claudeBody,"https://api.anthropic.com/v1/messages",[1,5]],
 ] as const){
  const f=await credit({env:{REELS_SUGGEST_API:provider}});
  try{
   const a=api(f,respond(body));
   assert.deepEqual(await a.run(input(),live()),answer);
   assert.deepEqual(a.calls.map(c=>c.url),[url]);
   assert.equal(a.calls[0].init.redirect,"error");
   if(provider==="openai")assert.equal(JSON.parse(String(a.calls[0].init.body)).store,false);
   const [reserve,settle]=await f.journal();
   assert.deepEqual([reserve.type,settle.type,settle.id],["reserve","settle",reserve.id]);
   assert.equal(settle.microUsd,Math.ceil(1000*rate[0]+100*rate[1]));
   assert.ok(reserve.microUsd>settle.microUsd);
  }finally{await f.close();}
 }
});

test("an empty list is an answer, not a failure that pays for a second call",async()=>{
 const f=await credit();
 try{assert.deepEqual(await api(f,respond(openaiBody({suggestions:[]}))).run(input(),live()),{suggestions:[]});}finally{await f.close();}
});

test("every failure falls back after exactly one attempt, then pauses",async()=>{
 const failures:[string,()=>Promise<Response>,boolean][]=[
  ["http 401",respond({},401),false],
  ["http 500",respond({},500),false],
  ["network",async()=>{throw new TypeError("sk-proj-fake leaked in an error");},false],
  ["not json",async()=>new Response("<html>"),false],
  ["incomplete",respond(openaiBody(answer,"incomplete")),true],
  ["wrong shape",respond(openaiBody({suggestions:"x"})),true],
  ["too many",respond(openaiBody({suggestions:[1,2,3,4].map(n=>({text:String(n)}))})),true],
 ];
 for(const [name,provider,billedUsage] of failures){
  let clock=Date.now();
  const f=await credit();
  try{
   const a=api(f,provider,()=>clock);
   assert.equal(await a.run(input(),live()),undefined,name);
   assert.equal(a.calls.length,1,name);
   assert.deepEqual((await f.journal()).map(e=>e.type),billedUsage?["reserve","settle"]:["reserve"],name);
   assert.equal(a.warnings.length,1);
   assert.doesNotMatch(a.warnings[0],/sk-/);
   assert.equal(await a.run(input(),live()),undefined);
   assert.equal(a.calls.length,1,name+": paused");
   clock+=10*60_000+1;
   await a.run(input(),live());
   assert.equal(a.calls.length,2,name+": resumes after the pause");
  }finally{await f.close();}
 }
});

test("the same request id is billed once, also while the first call is still running",async()=>{
 const f=await credit();
 try{
  const a=api(f,respond(openaiBody())),value=input();
  const both=await Promise.all([a.run(value,live()),a.run(value,live())]);
  assert.deepEqual(both.filter(Boolean),[answer]);
  assert.equal(a.calls.length,1);
 }finally{await f.close();}
});

async function executor(factory:SdkFactory,suggestApi:CodexExecutor["suggestApi"],env:NodeJS.ProcessEnv={}){
 const root=await realpath(await mkdtemp(path.join(tmpdir(),"suggest-api-exec-")));
 const runtime=await WorkflowRuntime.open(path.join(root,"db"));
 const value=new CodexExecutor(runtime,root,factory,env,{async begin(){return {configOverrides:[],event(){},async finish(){}};}});
 value.suggestApi=suggestApi;
 return {value,async close(){await value.close();await runtime.close();await rm(root,{recursive:true,force:true});}};
}
function codex(){
 let turns=0;
 async function* events():AsyncGenerator<ThreadEvent>{
  yield {type:"item.completed",item:{id:"a",type:"agent_message",text:JSON.stringify({suggestions:[{text:"햇살도 따뜻했어요."}]})}};
  yield {type:"turn.completed",usage:{input_tokens:1,output_tokens:1,cached_input_tokens:0,cache_write_input_tokens:0,reasoning_output_tokens:0}};
 }
 const factory:SdkFactory=()=>({startThread:()=>({async runStreamed(){turns++;return {events:events()};}})});
 return {factory,turns:()=>turns};
}

test("the editor contract is the same from either path, and only a failure reaches Codex",async()=>{
 const f=await credit();
 try{
  for(const [provider,expected,modes,turns] of [
   [respond(openaiBody()),"바람이 정말 좋았어요.",["api-key"],0],
   [respond({},500),"햇살도 따뜻했어요.",["codex-login"],1],
  ] as const){
   const c=codex(),a=api(f,provider),x=await executor(c.factory,a.run);
   try{
    const value=input(),result=await x.value.suggestInline(value);
    assert.deepEqual(Object.keys(result).sort(),["authModes","elapsedMs","id","suggestions"]);
    assert.equal(result.id,value.id);
    assert.deepEqual((result.suggestions as string[]).map(s=>s.trim()),[expected]);
    assert.deepEqual(result.authModes,modes);
    assert.equal(c.turns(),turns);
    assert.equal(a.calls.length,1);
   }finally{await x.close();}
  }
 }finally{await f.close();}
});

test("a cancelled or timed-out suggestion never starts Codex as a second paid call",async()=>{
 const hang=(_url:string,init:RequestInit)=>new Promise<Response>((_ok,fail)=>init.signal!.addEventListener("abort",()=>fail(init.signal!.reason),{once:true}));
 for(const cancel of [true,false]){
  const f=await credit(),c=codex(),a=api(f,hang),x=await executor(c.factory,a.run,cancel?{}:{REELS_SUGGEST_TIMEOUT_MS:"1000"});
  try{
   const controller=new AbortController(),pending=x.value.suggestInline(input(),controller.signal);
   if(cancel)setTimeout(()=>controller.abort(),50);
   await assert.rejects(pending,cancel?/SUGGEST_CANCELLED/:/SUGGEST_TIMEOUT/);
   assert.equal(c.turns(),0);
   assert.deepEqual((await f.journal()).map(e=>e.type),["reserve"]);
   assert.equal(a.warnings.length,0);
  }finally{await x.close();await f.close();}
 }
});

test("a provider slower than its own limit falls back while the suggestion is still wanted",async()=>{
 const hang=(_url:string,init:RequestInit)=>new Promise<Response>((_ok,fail)=>init.signal!.addEventListener("abort",()=>fail(init.signal!.reason),{once:true}));
 const f=await credit({env:{REELS_SUGGEST_API_TIMEOUT_MS:"1000"}}),c=codex(),a=api(f,hang),x=await executor(c.factory,a.run);
 try{
  // The provider timer is unreferenced; keep the loop alive as the server does.
  const keep=setInterval(()=>{},100);
  try{await x.value.suggestInline(input());}finally{clearInterval(keep);}
  assert.equal(c.turns(),1);
 }finally{await x.close();await f.close();}
});

test("without the switch the Codex path is untouched",async()=>{
 const f=await credit({env:{REELS_SUGGEST_API:undefined}}),c=codex(),a=api(f,respond(openaiBody())),x=await executor(c.factory,a.run);
 try{
  assert.deepEqual((await x.value.suggestInline(input())).authModes,["codex-login"]);
  assert.deepEqual([c.turns(),a.calls.length],[1,0]);
 }finally{await x.close();await f.close();}
});
