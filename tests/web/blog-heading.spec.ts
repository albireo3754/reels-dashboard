import { test, expect } from "@playwright/test";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {markupFixture} from "../fixtures/markup-editor";
import {startCanonicalEditor} from "../../src/middleware/blog-http/server";

test('section headings are editable in the real editor frame and autosave to the canon', async({page}, info)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'blog-heading-ui-'));let server;
 try{
  const config=await markupFixture(root);
  const source=(await readFile(config.canon,'utf8')).replace('<Photo file="photo.png"','<Heading>포장해 온 김밥과 오징어튀김</Heading>\n<Photo file="photo.png"');
  await writeFile(config.canon,source);server=await startCanonicalEditor(config);
  await page.goto(server.url+'/?blogEditor=1');
  const heading=page.frameLocator('iframe').getByRole('textbox',{name:'소제목'});
  await expect(heading).toHaveValue('포장해 온 김밥과 오징어튀김');
  await heading.fill('집에서 연 김밥과 오징어튀김');
  await expect.poll(()=>readFile(config.canon,'utf8'),{timeout:15000}).toContain('<Heading>집에서 연 김밥과 오징어튀김</Heading>');
  await expect.poll(()=>readFile(config.layout,'utf8')).toContain('<h2>집에서 연 김밥과 오징어튀김</h2>');
  await page.screenshot({path:info.outputPath('heading.png'),fullPage:true});
 }finally{await server?.close();await rm(root,{recursive:true,force:true});}
});
