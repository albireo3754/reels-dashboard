import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {parse} from "../../src/domain/blog/blog-markup";
import {renderHtml} from "../../src/domain/blog/blog-markup-render";
import {MarkupStore} from "../../src/app/blog-editor/markup-store";
import {markupFixture} from "../fixtures/markup-editor";

const doc='<Bundle id="B1" name="first" question="q">\n<Heading>포장해 온 김밥과 오징어튀김</Heading>\n\n¶ P1\n본문\n</Bundle>\n';

test("editor renders each Heading as an editable field and the published view as plain text",()=>{
 const d=parse(doc);
 const editor=renderHtml(d,{},true);
 assert.match(editor,/<blockquote data-edit-tag="Heading" data-edit-index="0" data-bundle="B1"[^>]*class="section-heading"><h2><input type="text" class="ce-heading" data-field="text"[^>]*value="포장해 온 김밥과 오징어튀김">/);
 const published=renderHtml(d);
 assert.match(published,/<h2>포장해 온 김밥과 오징어튀김<\/h2>/);
 assert.doesNotMatch(published,/data-edit-tag|ce-heading/);
});

test("Heading edits save to the canon, keep siblings by ordinal and reject unsafe, empty or stale values",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"heading-edits-"));
 try{
  const config=await markupFixture(root);
  const input=(await readFile(config.canon,"utf8")).replace('<Photo file="photo.png"','<Heading>첫 소제목</Heading>\n<Heading>둘째 소제목</Heading>\n<Photo file="photo.png"');
  await writeFile(config.canon,input);
  const store=new MarkupStore(config);
  const {revision}=await store.load();
  const heading=(index:number,value:string)=>({tag:"Heading",bundleId:"B1",index,field:"text",value});
  for(const invalid of [heading(1,"a</Heading>"),heading(1,"<b>"),heading(1,"  "),heading(1,"줄\n바꿈"),heading(2,"없는 소제목")]){
   await assert.rejects(store.save({revision,edits:[],components:[invalid]}));
  }
  assert.equal(await readFile(config.canon,"utf8"),input);
  const result=await store.save({revision,edits:[],components:[heading(1,"떡볶이&김밥 포장")]});
  const saved=await readFile(config.canon,"utf8");
  assert.match(saved,/<Heading>첫 소제목<\/Heading>\n<Heading>떡볶이&김밥 포장<\/Heading>/);
  assert.equal((parse(saved).bundles[0].nodes[1] as any).text,"떡볶이&김밥 포장");
  assert.match(await readFile(config.layout,"utf8"),/떡볶이&amp;김밥 포장/);
  await assert.rejects(store.save({revision,edits:[],components:[heading(1,"옛 화면에서 고침")]}),/다른 곳/);
  await store.save({revision:result.document.revision,edits:[],components:[heading(0,"새 첫 소제목")]});
  assert.match(await readFile(config.canon,"utf8"),/<Heading>새 첫 소제목<\/Heading>\n<Heading>떡볶이&김밥 포장<\/Heading>/);
 }finally{await rm(root,{recursive:true,force:true});}
});
