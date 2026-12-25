import {AnnotationStore} from "../src/backend/blog/annotations";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse, serialize, validate, legend } from "../src/domain/blog/blog-markup";
import { bundleHashes, merge3, reviewFresh } from "../src/backend/blog/blog-markup-source";
import { renderHtml, MARKUP_STYLE_CSS } from "../src/domain/blog/blog-markup-render";
import { convertLayers } from "../src/domain/blog/blog-markup-convert";
import { profileLayout, relocateLayout, retitleLayout } from "../src/backend/blog/blog-layout";
import { LINE_END_COLLECTOR, lineEndFragments, type LaidOutLine } from "../src/domain/blog/blog-line-ends";
const [command,file,...args]=process.argv.slice(2);
const read=(f:string)=>readFile(f,"utf8");
async function main(){
  if(!file)throw new Error("Usage: blog-markup.ts check|view|render|hash|merge|convert-layers|line-ends <file> [arguments] (render <source.md> <layout.html> [--from <template.html>], a missing layout without --from comes from the referenceProfile's layoutTemplate; line-ends <layout.html> [--widths 360,390,430] [--max 2])");
  const source=await read(file);
  if(command==="merge"){
    if(args.length!==2)throw new Error("merge <base> <mine> <current>");
    console.log(JSON.stringify(merge3(source,await read(args[0]),await read(args[1])),null,2));return;
  }
  if(command==="convert-layers"){
    // Manifest paths are relative to the manifest. Output goes to stdout for explicit review.
    const spec=JSON.parse(source),resolve=(p:string)=>path.resolve(path.dirname(file),p);
    const json=async(p:string)=>JSON.parse(await read(resolve(p)));
    const [canonical,grouping,bundles,emphasis]=await Promise.all([read(resolve(spec.source)),json(spec.grouping),json(spec.bundles),json(spec.emphasis)]);
    process.stdout.write(serialize(convertLayers({...spec,source:canonical,layout:grouping.layout,bundles:bundles.bundles,emphasis:emphasis.emphasis})));return;
  }
  if(command==="line-ends"){
    // line-ends <layout.html> [--widths 360,390,430] [--max 2]: lines whose last on-screen row is only 1–2 characters.
    const opt=(name:string,fallback:string)=>{const at=args.indexOf(name);return at<0?fallback:args[at+1]??"";};
    const widths=opt("--widths","360,390,430").split(",").map(Number),maxChars=Number(opt("--max","2"));
    if(!widths.length||widths.some(w=>!Number.isInteger(w)||w<200||w>2000)||!Number.isInteger(maxChars)||maxChars<1)throw new Error("--widths는 쉼표로 나눈 폭(px), --max는 1 이상의 글자 수");
    const {chromium}=await import("@playwright/test");
    const browser=await chromium.launch();
    try{
      const page=await browser.newPage();
      await page.goto(pathToFileURL(path.resolve(file)).href,{waitUntil:"load"});
      const fragments=[];
      for(const width of widths){
        await page.setViewportSize({width,height:900});
        await page.evaluate("document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))");
        const lines=await page.evaluate(LINE_END_COLLECTOR) as LaidOutLine[];
        if(!lines.length)throw new Error("article p.paragraph 문단이 없어요: "+file);
        fragments.push(...lineEndFragments(lines,width,maxChars));
      }
      console.log(JSON.stringify({file,widths,maxChars,count:fragments.length,fragments},null,2));
      if(fragments.length)process.exitCode=1;
    }finally{await browser.close();}
    return;
  }
  const doc=parse(source);
  if(command==="check"){const issues=validate(doc);console.log(JSON.stringify(issues,null,2));if(issues.some(i=>i.level==="error"))process.exitCode=1;return;}
  if(command==="view"){
    let rules="";
    if(typeof doc.metadata?.notes==="string"){
      const notes=await read(path.resolve(path.dirname(file),doc.metadata.notes));
      rules=notes.match(/^## 규칙\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1]??"";
      if(!rules)throw new Error("Notes requires ## 규칙");
    }
    const annotations=await new AnnotationStore(file).list();
    console.log(legend()+"\n\n"+(rules?"## 규칙\n"+rules+"\n":"")+serialize(doc)+(annotations.length?"\n## 사용자 주석 (비공개)\n"+JSON.stringify(annotations,null,2)+"\n":"")+"\n"+validate(doc).map(i=>`※ ${i.where} ${i.message}`).join("\n"));return;
  }
  if(command==="hash"){
    const hashes=bundleHashes(doc);
    const review=args[0]?JSON.parse(await read(args[0])):null;
    console.log(JSON.stringify({hashes,reviews:review?.reviews?.map((r:any)=>({...r,findings:r.findings.map((f:any)=>({...f,fresh:!!hashes[r.bundleId]&&reviewFresh(f.axis,f.basedOn??r.basedOn,hashes[r.bundleId])}))}))},null,2));return;
  }
  if(command==="render"){
    // render <source.md> <layout.html> [--from <template.html>]: a missing layout is made from the template,
    // or without --from from the layoutTemplate of the manuscript's reference profile.
    const output=args[0];if(!output)throw new Error("render <source.md> <layout.html> [--from <template.html>]");
    const fromAt=args.indexOf("--from"),template=fromAt<0?undefined:args[fromAt+1];
    if(fromAt>=0&&!template)throw new Error("--from 다음에 틀 HTML 경로가 필요해요.");
    let html:string|undefined;
    try{html=await read(output);}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
    if(html!==undefined&&template)throw new Error("레이아웃이 이미 있어요. --from 은 레이아웃이 없을 때만 써요: "+output);
    const created=html===undefined;
    if(created){
      if(template)html=relocateLayout(await read(template),template,output);
      else{
        const fromProfile=await profileLayout(file,doc.metadata,output);
        if(!fromProfile)throw new Error("레이아웃이 없고 원고의 referenceProfile에 layoutTemplate도 없어요. 다른 글의 레이아웃을 틀로 지정해주세요: render <source.md> <layout.html> --from <template.html>");
        html=fromProfile.html;
      }
      await mkdir(path.dirname(output),{recursive:true});
    }
    if((html!.match(/<article(?:\s[^>]*)?>/g)??[]).length!==1)throw new Error("Expected exactly one article");
    const media=typeof doc.metadata?.media==="string"?path.relative(path.dirname(output),path.resolve(path.dirname(file),doc.metadata.media)).split(path.sep).join("/")+"/":undefined;
    let rendered=html!.replace(/<article(?:\s[^>]*)?>[\s\S]*?<\/article>/,()=>renderHtml(doc,{media}));
    if(typeof doc.metadata?.title==="string")rendered=retitleLayout(rendered,doc.metadata.title);
    if(!created)await writeFile(output+".before-markup",html!,{flag:"wx"});
    const clean=rendered.replace(/<style id="blog-markup-theme">[\s\S]*?<\/style>/g,"");
    const themed=clean.includes("</head>")?clean.replace("</head>",MARKUP_STYLE_CSS+"</head>"):clean.replace("<body",MARKUP_STYLE_CSS+"<body");
    await writeFile(output,themed,created?{flag:"wx"}:undefined);return;
  }
  throw new Error("Unknown command "+command);
}
main().catch(e=>{console.error(String(e));process.exitCode=1;});
