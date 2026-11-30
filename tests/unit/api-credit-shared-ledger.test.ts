import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

// The two real paths at once on one ledger: inline suggestions (node, as in the app) and blog grading
// (bun, as `reels blog-outreach grade` runs). Fake keys and provider only; skipped without bun.
const bun=(()=>{for(const file of [process.env.REELS_BUN,path.join(process.env.HOME??"",".bun/bin/bun"),"bun"]){if(!file)continue;try{execFileSync(file,["--version"],{stdio:"ignore"});return file;}catch{/* next */}}})();

test("suggestions and grading running together never reserve past the 10% reserve",{skip:!bun||process.platform!=="darwin"},async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"shared-ledger-"));
 try{
  const now=Date.now(),spare=0.012;
  const observed={observedAt:new Date(now-60_000).toISOString(),expiresAt:new Date(now+86_400_000).toISOString(),totalUsd:100,remainingUsd:10+spare,exclusiveSpend:true};
  await writeFile(path.join(root,"meeting-credit-observations.json"),JSON.stringify({openai:observed}),{mode:0o600});
  const source=(file:string)=>JSON.stringify(path.resolve(file));
  const wait="await new Promise(r=>setTimeout(r,Number(process.argv[2])-Date.now()));";
  const refuse="let calls=0;const fetch=async()=>{calls++;return new Response('{}',{status:500});};"; // keeps the reservation
  const suggest=path.join(root,"suggest.mts");
  await writeFile(suggest,`import {MeetingCreditGuard} from ${source("src/desktop/meeting-credit.ts")};
import {createSuggestApi} from ${source("src/desktop/suggest-api.ts")};
import {randomUUID} from "node:crypto";
${refuse}${wait}
const run=createSuggestApi(new MeetingCreditGuard(${JSON.stringify(root)},process.env),{fetch,warn:()=>{}});
await run({id:randomUUID(),paragraphId:"P1",title:"t",before:"b",after:"",context:"c",rules:"r",guidance:"g"},new AbortController().signal);
process.stdout.write("suggest "+calls);`);
  const grade=path.join(root,"grade.mts");
  await writeFile(grade,`import {gradeMain} from ${source("pipelines/blog-outreach-bun/grade.ts")};
import {mkdirSync,writeFileSync} from "node:fs";
${refuse}
const token=process.argv[3],folder=${JSON.stringify(root)}+"/blog-outreach/workflow-pending";
mkdirSync(folder,{recursive:true});
writeFileSync(folder+"/vote-"+token+".json",JSON.stringify({slot:new Date(Date.now()-60000).toISOString().replace(/\\.\\d+Z$/,"Z"),urls:["u"],pending:["u"],posts:[[1,"글","발췌",0,0]]}));
${wait}
await gradeMain(token,{env:process.env,dbFile:${JSON.stringify(root)}+"/blog-outreach/outreach.sqlite",config:{gradeApi:"openai"},now:()=>Date.now()},()=>{},{fetch});
process.stdout.write("grade "+calls);`);
  const env={...process.env,REELS_USER_DATA:root,OPENAI_API_KEY:"sk-proj-fake",REELS_SUGGEST_API:"openai",REELS_MEETING_CREDENTIALS_FILE:undefined,OPENAI_BASE_URL:undefined};
  const startAt=String(Date.now()+4000);
  const run=(command:string,args:string[])=>new Promise<string>((done,fail)=>{
   const child=spawn(command,args,{env});let out="",err="";
   child.stdout.on("data",c=>out+=c);child.stderr.on("data",c=>err+=c);
   child.on("close",code=>code===0?done(out):fail(new Error(err)));
  });
  const results=await Promise.all(Array.from({length:12},(_,i)=>i%2
   ?run(process.execPath,["--import","tsx",suggest,startAt])
   :run(bun!,[grade,startAt,i.toString(16).padStart(24,"0")])));
  const reserved=(await readFile(path.join(root,"meeting-credit-reservations.jsonl"),"utf8")).trim().split("\n").map(l=>JSON.parse(l));
  const total=reserved.reduce((sum,e)=>sum+e.microUsd,0);
  const calls=results.filter(r=>r.endsWith(" 1")).length;
  assert.ok(reserved.every(e=>e.type==="reserve"));
  assert.ok(total<spare*1e6,`reserved ${total}`);
  assert.equal(calls,reserved.length,"one provider call per reservation, none without");
  assert.ok(reserved.length>=1&&reserved.length<12,`reservations ${reserved.length}`);
  // The limit was really reached: not one more of the smallest reservation would have fit.
  assert.ok(total+Math.max(...reserved.map(e=>e.microUsd))>=spare*1e6,`unused room ${spare*1e6-total}`);
 }finally{await rm(root,{recursive:true,force:true});}
});
