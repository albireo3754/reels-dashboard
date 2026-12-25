import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readFile,writeFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {markupFixture} from "../fixtures/markup-editor";
import {MarkupStore} from "../../src/backend/blog/markup-store";
import {parse} from "../../src/domain/blog/blog-markup";
import {paragraphNodes} from "../../src/backend/blog/blog-markup-source";
import {startCanonicalEditor} from "../../src/middleware/blog-http/server";

test("markup editor saves AST, preserves mark roles, merges outside edits and settles a conflict for the writer",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"markup-editor-"));
  try{
    const config=await markupFixture(root),store=new MarkupStore(config);
    const d=await store.load();assert.equal(d.format,"markup");assert.equal(d.paragraphs.length,2);
    const frame=await store.frame();assert.match(frame,/data-tid="P1"/);assert.match(frame,/kind=photo/);
    assert.equal(await store.asset("photo","photo.png"),path.join(config.media,"photo.png"));
    await assert.rejects(store.asset("photo","../article.md"),/자산/);
    await writeFile(config.canon,(await readFile(config.canon,"utf8")).replace("Second line","External line"));
    const result=await store.save({revision:d.revision,edits:[{id:"P1",source:d.paragraphs[0].source+" edited"}]});
    const doc=parse(await readFile(config.canon,"utf8")),p=paragraphNodes(doc)[0];
    assert.equal(p.marks[0].role,"main");assert.equal(p.marks[0].style.sizeRole,"up");
    assert.match(result.document.paragraphs[1].source,/External/);
    assert.match(await readFile(config.layout,"utf8"),/edited/);
    const base=await store.load();
    await writeFile(config.canon,(await readFile(config.canon,"utf8")).replace("External line","Concurrent"));
    const settled=await store.save({revision:base.revision,edits:[{id:"P2",source:"Mine"}]});
    assert.deepEqual(settled.conflicts,[{id:"P2"}]);
    assert.match(await readFile(config.canon,"utf8"),/Mine/);
    const current=await store.load();
    const request=await store.request({revision:current.revision,bundleIds:["B1"]});
    assert.match(request.source,/<Bundle/);assert.match(request.source,/Keep facts/);assert.ok(!request.source.includes("Private history"));
    const refused=await store.save({revision:current.revision,edits:[{id:"P1",source:'<span style="font-size:20px">Invalid</span>'},{id:"P2",source:"Still saved"}]});
    assert.deepEqual(refused.skipped.map(s=>s.id),["P1"]);
    assert.match(await readFile(config.canon,"utf8"),/Still saved/);assert.doesNotMatch(await readFile(config.canon,"utf8"),/Invalid/);
  }finally{await rm(root,{recursive:true,force:true});}
});
test("markup editor opens a manuscript whose layout file does not exist yet and writes it on save",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"markup-no-layout-"));
  try{
    const config=await markupFixture(root);
    await rm(path.dirname(config.layout),{recursive:true});
    const store=new MarkupStore(config);
    const d=await store.load();
    assert.equal(d.paragraphs.length,2);
    assert.ok(d.warnings?.some(w=>w.includes("smarteditor-draft-layout.html")),"tells the layout is missing");
    assert.match(await store.frame(),/data-tid="P1"/);
    await store.save({revision:d.revision,edits:[{id:"P1",source:d.paragraphs[0].source+" saved"}]});
    const layout=await readFile(config.layout,"utf8");
    assert.match(layout,/saved/);assert.match(layout,/<main><article/);
    assert.ok(!(await store.load()).warnings?.some(w=>w.includes("smarteditor-draft-layout.html")));
  }finally{await rm(root,{recursive:true,force:true});}
});
test("markup editor without a layout file starts from the reference profile's layout template, web fonts included",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"markup-profile-layout-"));
  try{
    const config=await markupFixture(root);
    await rm(path.dirname(config.layout),{recursive:true});
    // templates/profile.json -> templates/layout.html -> assets/fonts/body.woff2, as in the vault.
    const base=path.dirname(config.canon),templates=path.join(base,"templates"),fonts=path.join(base,"assets","fonts");
    await mkdir(templates,{recursive:true});await mkdir(fonts,{recursive:true});
    await writeFile(path.join(fonts,"body.woff2"),"font");
    await writeFile(path.join(templates,"profile.json"),JSON.stringify({kind:"blog.reference-profile",layoutTemplate:"layout.html"}));
    await writeFile(path.join(templates,"layout.html"),'<!doctype html><html><head><title></title><style>@font-face{font-family:se-body;src:url(../assets/fonts/body.woff2)}main{max-width:800px}</style></head><body><main><article></article></main></body></html>');
    await writeFile(config.canon,(await readFile(config.canon,"utf8")).replace("markup: 1\n","markup: 1\nreferenceProfile: ./templates/profile.json\n"));
    const store=new MarkupStore(config);
    const d=await store.load();
    assert.match(d.fontCss??"",/font-family:se-body/,"the frame gets the template's @font-face");
    assert.match(d.fontCss??"",/kind=font&name=body\.woff2/);
    assert.equal(await store.asset("font","body.woff2"),path.join(fonts,"body.woff2"),"the font resolves from the layout's own place");
    assert.ok(d.warnings?.some(w=>w.includes("기준 레이아웃(layout.html)")),"says which template it shows");
    assert.match(await store.frame(),/se-body/);
    await store.save({revision:d.revision,edits:[{id:"P1",source:d.paragraphs[0].source+" saved"}]});
    const layout=await readFile(config.layout,"utf8");
    assert.match(layout,/url\(\.\.\/assets\/fonts\/body\.woff2\)/,"font url rebased to publishing/");
    assert.match(layout,/<title>Example article<\/title>/);assert.match(layout,/saved/);
    assert.ok(!(await store.load()).warnings?.some(w=>w.includes("smarteditor-draft-layout.html")));
  }finally{await rm(root,{recursive:true,force:true});}
});
test("markup editor says why it has no web fonts when the reference profile names no layout template",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"markup-profile-none-"));
  try{
    const config=await markupFixture(root);
    await rm(path.dirname(config.layout),{recursive:true});
    await writeFile(path.join(root,"profile.json"),JSON.stringify({kind:"blog.reference-profile"}));
    await writeFile(config.canon,(await readFile(config.canon,"utf8")).replace("markup: 1\n","markup: 1\nreferenceProfile: profile.json\n"));
    let d=await new MarkupStore(config).load();
    assert.ok(d.warnings?.some(w=>w.includes("웹폰트 없는")&&w.includes("layoutTemplate")));
    await writeFile(path.join(root,"profile.json"),JSON.stringify({layoutTemplate:"gone.html"}));
    d=await new MarkupStore(config).load();
    assert.ok(d.warnings?.some(w=>w.includes("기준 레이아웃이 없어요")),"a named but missing template is reported, the editor still opens");
    assert.equal(d.paragraphs.length,2);
  }finally{await rm(root,{recursive:true,force:true});}
});
test("markup HTTP serves editable frame and enforces origin on saves",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"markup-http-"));let server;
  try{
    const config=await markupFixture(root);server=await startCanonicalEditor(config);
    assert.equal((await fetch(server.url+"/api/blog/document")).status,200);
    const frame=await fetch(server.url+"/api/blog/frame");assert.equal(frame.status,200);assert.match(await frame.text(),/data-tid="P2"/);
    assert.equal((await fetch(server.url+"/api/blog/save",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).status,403);
    const d=await(await fetch(server.url+"/api/blog/document")).json();
    const saved=await fetch(server.url+"/api/blog/save",{method:"POST",headers:{"Content-Type":"application/json",Origin:server.url},body:JSON.stringify({revision:d.revision,edits:[{id:"P2",source:"From HTTP"}]})});
    assert.equal(saved.status,200);assert.match(await readFile(config.canon,"utf8"),/From HTTP/);
  }finally{await server?.close();await rm(root,{recursive:true,force:true});}
});
