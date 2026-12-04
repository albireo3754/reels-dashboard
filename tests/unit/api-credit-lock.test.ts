import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {ApiCreditGuard} from "../../src/desktop/api-credit";

// Fake key and balance. Separate guard instances and processes stand for the app and the blog CLI.
async function ledger(spareUsd:number){
 const root=await mkdtemp(path.join(tmpdir(),"credit-lock-"));
 const now=Date.now();
 await writeFile(path.join(root,"meeting-credit-observations.json"),JSON.stringify({openai:{observedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+86_400_000).toISOString(),totalUsd:100,remainingUsd:10+spareUsd,exclusiveSpend:true}}),{mode:0o600});
 const env={OPENAI_API_KEY:"sk-proj-fake"} as NodeJS.ProcessEnv;
 const entries=async()=>(await readFile(path.join(root,"meeting-credit-reservations.jsonl"),"utf8").catch(()=>"")).split("\n").filter(Boolean);
 return {root,env,entries,close:()=>rm(root,{recursive:true,force:true})};
}

test("separate guards cannot both reserve the last spare credit, and a leftover lock file does not block",async()=>{
 const f=await ledger(1);
 try{
  await writeFile(path.join(f.root,"meeting-credit.lock"),""); // left by a process that is gone
  const results=await Promise.all([1,2,3,4].map(()=>new ApiCreditGuard(f.root,f.env).reserveLease("openai",0.6,"blog-outreach")));
  if(process.platform==="darwin"){
   assert.equal(results.filter(Boolean).length,1);
   assert.equal((await f.entries()).length,1);
  }else assert.equal(results.filter(Boolean).length,0);
 }finally{await f.close();}
});

test("a lock held by another process keeps the API off until it is released",{skip:process.platform!=="darwin"},async()=>{
 const f=await ledger(5);
 try{
  const holder=await open(path.join(f.root,"meeting-credit.lock"),constants.O_CREAT|constants.O_RDWR|constants.O_NONBLOCK|0x20,0o600);
  const guard=new ApiCreditGuard(f.root,f.env);
  try{assert.equal(await guard.reserveLease("openai",0.1,"blog-outreach"),undefined);}finally{await holder.close();}
  assert.deepEqual(await f.entries(),[]);
  assert.ok(await guard.reserveLease("openai",0.1,"blog-outreach"));
 }finally{await f.close();}
});

test("eight processes reserving at once stay inside the spare credit",{skip:process.platform!=="darwin"},async()=>{
 const f=await ledger(0.35);
 try{
  const script=path.join(f.root,"worker.ts");
  await writeFile(script,`import {ApiCreditGuard} from ${JSON.stringify(path.resolve("src/desktop/api-credit.ts"))};
setTimeout(async()=>{const lease=await new ApiCreditGuard(${JSON.stringify(f.root)},process.env).reserveLease("openai",0.1,"blog-outreach");process.stdout.write(lease?"1":"0");},Number(process.argv[2])-Date.now());`);
  const startAt=String(Date.now()+3000);
  const run=()=>new Promise<string>((done,fail)=>{
   const child=spawn(process.execPath,["--import","tsx",script,startAt],{env:{...process.env,...f.env}});
   let out="",err="";
   child.stdout.on("data",c=>out+=c);child.stderr.on("data",c=>err+=c);
   child.on("close",code=>code===0?done(out):fail(new Error(err)));
  });
  const results=await Promise.all(Array.from({length:8},run));
  assert.equal(results.filter(r=>r==="1").length,3);
  assert.equal((await f.entries()).length,3);
 }finally{await f.close();}
});
