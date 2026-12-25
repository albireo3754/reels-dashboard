import {readFile} from "node:fs/promises";
import path from "node:path";
import {escapeHtml} from "../../domain/blog/canonical-blog";
import {isMissing} from "../../shared/node/fs";

/**
 * Puts the manuscript title into a layout's `<title>` and the page heading: the first `<h1>`
 * before the article (the article itself is rendered from the manuscript).
 */
export function retitleLayout(html:string,title:string){
  const text=escapeHtml(title);
  let out=html.replace(/<title>[\s\S]*?<\/title>/,()=>`<title>${text}</title>`);
  const article=out.search(/<article(?:\s[^>]*)?>/);
  const head=article<0?out:out.slice(0,article),rest=article<0?"":out.slice(article);
  out=head.replace(/(<h1(?:\s[^>]*)?>)[\s\S]*?(<\/h1>)/,(_,open:string,close:string)=>open+text+close)+rest;
  return out;
}

/** A layout copied from `from` to `to`: relative `url(...)` references keep pointing at the same files. */
export function relocateLayout(html:string,from:string,to:string){
  const fromDir=path.dirname(path.resolve(from)),toDir=path.dirname(path.resolve(to));
  return html.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g,(whole,quote:string,ref:string)=>{
    if(/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(ref))return whole;
    const moved=path.relative(toDir,path.resolve(fromDir,ref)).split(path.sep).join("/");
    return `url(${quote}${moved}${quote})`;
  });
}

/**
 * The layout a manuscript starts from while its own layout file does not exist yet: the
 * `layoutTemplate` of the reference profile named in its frontmatter (`referenceProfile`),
 * rebased to `to` so its web fonts still load. A v3 merge writes the manuscript long before any
 * render step, and without this the editor fell back to a shell without the fonts.
 * Returns undefined when the manuscript names no profile or the profile names no template;
 * throws when a named file cannot be read, so the caller can say which one.
 */
export async function profileLayout(canon:string,metadata:Record<string,unknown>|undefined,to:string):Promise<{html:string;template:string;profile:string}|undefined>{
  const ref=metadata?.referenceProfile;
  if(typeof ref!=="string"||!ref.trim())return undefined;
  const profile=path.resolve(path.dirname(path.resolve(canon)),ref.trim());
  let parsed:unknown;
  try{parsed=JSON.parse(await readFile(profile,"utf8"));}
  catch(e){throw new Error(isMissing(e)?`참조 프로필이 없어요: ${profile}`:`참조 프로필을 읽지 못했어요(${profile}): ${e instanceof Error?e.message:String(e)}`);}
  const name=(parsed as {layoutTemplate?:unknown}|null)?.layoutTemplate;
  if(typeof name!=="string"||!name.trim())return undefined;
  const template=path.resolve(path.dirname(profile),name.trim());
  let html:string;
  try{html=await readFile(template,"utf8");}
  catch(e){throw new Error(isMissing(e)?`참조 프로필의 기준 레이아웃이 없어요: ${template}`:`기준 레이아웃을 읽지 못했어요(${template}): ${e instanceof Error?e.message:String(e)}`);}
  if((html.match(/<article(?:\s[^>]*)?>/g)??[]).length!==1)throw new Error(`기준 레이아웃에 <article>이 하나여야 해요: ${template}`);
  return {html:relocateLayout(html,template,to),template,profile};
}
