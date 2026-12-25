import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import path from "node:path";
import os from "node:os";
import {profileLayout} from "../../src/backend/blog/blog-layout";

const run=promisify(execFile);
async function vault(){
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),"profile-layout-")));
  const post=path.join(root,"research","post"),templates=path.join(root,"templates"),fonts=path.join(root,"assets","fonts");
  for(const d of [post,templates,fonts])await mkdir(d,{recursive:true});
  await writeFile(path.join(fonts,"body.woff2"),"font");
  await writeFile(path.join(templates,"profile.json"),JSON.stringify({layoutTemplate:"layout.html"}));
  await writeFile(path.join(templates,"layout.html"),'<!doctype html><html><head><title></title><style>@font-face{font-family:se-body;src:url(../assets/fonts/body.woff2)}</style></head><body><main><article></article></main></body></html>');
  const canon=path.join(post,"article.markup.md");
  await writeFile(canon,'---\ntitle: "New post"\nmarkup: 1\nreferenceProfile: ../../templates/profile.json\n---\n\n<Bundle id="B1" name="First" question="why">\n¶ P1\nHello\n</Bundle>\n');
  return {root,canon,layout:path.join(post,"publishing","smarteditor-draft-layout.html")};
}

test("profileLayout rebases the profile's layout template to the manuscript's layout path",async()=>{
  const v=await vault();
  try{
    const t=await profileLayout(v.canon,{referenceProfile:"../../templates/profile.json"},v.layout);
    assert.ok(t);
    assert.equal(t.template,path.join(v.root,"templates","layout.html"));
    assert.match(t.html,/url\(\.\.\/\.\.\/\.\.\/assets\/fonts\/body\.woff2\)/);
    assert.equal(await profileLayout(v.canon,{},v.layout),undefined);
    await assert.rejects(profileLayout(v.canon,{referenceProfile:"missing.json"},v.layout),/참조 프로필이 없어요/);
  }finally{await rm(v.root,{recursive:true,force:true});}
});

test("blog-markup render creates a missing layout from the reference profile without --from",async()=>{
  const v=await vault();
  try{
    await run(process.execPath,["--import","tsx","scripts/blog-markup.ts","render",v.canon,v.layout]);
    const html=await readFile(v.layout,"utf8");
    assert.match(html,/url\(\.\.\/\.\.\/\.\.\/assets\/fonts\/body\.woff2\)/);
    assert.match(html,/<title>New post<\/title>/);
    assert.match(html,/Hello/);
    assert.match(html,/blog-markup-theme/);
  }finally{await rm(v.root,{recursive:true,force:true});}
});
