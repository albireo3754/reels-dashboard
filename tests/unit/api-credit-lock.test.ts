import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {ApiCreditGuard} from "../../src/backend/credit/api-credit";

// Fake key and balance. Separate guard instances and processes stand for the app and the blog CLI.
async function ledger(spareUsd:number){
 const root=await mkdtemp(path.join(tmpdir(),"credit-lock-"));
 const now=Date.now();
 await writeFile(path.join(root,"meeting-credit-observations.json"),JSON.stringify({openai:{observedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+86_400_000).toISOString(),totalUsd:100,remainingUsd:10+spareUsd,exclusiveSpend:true}}),{mode:0o600});
 const env={OPENAI_API_KEY:"sk-proj-fake"} as NodeJS.ProcessEnv;
 const entries=async()=>(await readFile(path.join(root,"meeting-credit-reservations.jsonl"),"utf8").catch(()=>"")).split("\n").filter(Boolean);
 return {root,env,entries,close:()=>rm(root,{recursive:true,force:true})};
}

test("racing guards all get the key, and a held lock leaves the call unrecorded instead of blocking it",{skip:process.platform!=="darwin"},async()=>{
 const f=await ledger(0);
 try{
  await writeFile(path.join(f.root,"meeting-credit.lock"),""); // left by a process that is gone
  const results=await Promise.all([1,2,3,4].map(()=>new ApiCreditGuard(f.root,f.env).reserveLease("openai",0.6,"blog-outreach")));
  assert.equal(results.filter(Boolean).length,4);
  assert.equal((await f.entries()).length,4);
  const holder=await open(path.join(f.root,"meeting-credit.lock"),constants.O_CREAT|constants.O_RDWR|constants.O_NONBLOCK|0x20,0o600);
  try{assert.ok(await new ApiCreditGuard(f.root,f.env).reserveLease("openai",0.1,"blog-outreach"));}finally{await holder.close();}
  assert.equal((await f.entries()).length,4);
 }finally{await f.close();}
});
