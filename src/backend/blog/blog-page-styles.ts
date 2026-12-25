import {readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {parse} from '../../domain/blog/blog-markup';
import {DEFAULT_LAYOUT_CSS} from '../../domain/blog/blog-page';
import {profileLayout} from './blog-layout';
import {isMissing} from '../../shared/node/fs';

/** Preserve the layout's CSS order, including explicitly linked local stylesheets. */
export async function layoutStyles(layout:string,file:string):Promise<string>{
  const root=path.dirname(file),styles:string[]=[];
  for(const match of layout.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>|<link\b[^>]*>/gi)){
    if(match[1]!==undefined){styles.push(match[1]);continue;}
    const attrs=Object.fromEntries([...match[0].matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)].map(m=>[m[1].toLowerCase(),m[2]]));
    if(!attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet'))continue;
    const href=attrs.href??'';
    const target=path.resolve(root,href);
    if(!href.endsWith('.css')||path.isAbsolute(href)||/^[a-z][\w+.-]*:/i.test(href)||!target.startsWith(root+path.sep)||await realpath(target)!==target)throw new Error('레이아웃 CSS는 같은 폴더 안의 로컬 파일이어야 해요.');
    let css=await readFile(target,'utf8');
    if(/@import\b/i.test(css))throw new Error('레이아웃 CSS의 @import 대신 HTML에서 스타일 파일을 직접 연결해주세요.');
    css=css.replace(/url\(\s*(["']?)([^)'"\s]+)\1\s*\)/g,(_,quote,url)=>{
      if(/^(?:[a-z][\w+.-]*:|\/|#)/i.test(url))return `url(${quote}${url}${quote})`;
      return `url(${quote}${path.relative(root,path.resolve(path.dirname(target),url))}${quote})`;
    });
    styles.push(attrs.media?`@media ${attrs.media}{${css}}`:css);
  }
  return styles.join('\n');
}

/**
 * The layout a manuscript gets while its publishing layout file does not exist yet (a v3 merge
 * writes the manuscript before any render step) and its reference profile names no
 * `layoutTemplate` (see profileLayout). It has no web fonts. The first save writes the real file
 * in the conventional place.
 */
const DEFAULT_LAYOUT=`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${DEFAULT_LAYOUT_CSS}</style></head><body><main><article></article></main></body></html>`;

/** Where a manuscript's own publishing layout lives. */
export const layoutPath=(canon:string)=>path.join(path.dirname(canon),'publishing','smarteditor-draft-layout.html');

/** The layout a manuscript is shown with: its own file, else its profile's template, else the default. */
export async function readLayout(canon:string,metadata:Record<string,unknown>|undefined,file=layoutPath(canon)){
  const stored=await readFile(file,'utf8').catch(e=>{if(isMissing(e))return undefined;throw e;});
  let template:{path?:string;error?:string}|undefined;
  let layout=stored;
  if(layout===undefined){
    try{const t=await profileLayout(canon,metadata,file);if(t){layout=t.html;template={path:t.template};}}
    catch(e){template={error:e instanceof Error?e.message:String(e)};}
  }
  layout??=DEFAULT_LAYOUT;
  const styles=await layoutStyles(layout.replace(/<style id="blog-markup-theme">[\s\S]*?<\/style>/g,''),file);
  return {layout,layoutMissing:stored===undefined,template,styles};
}

/** The same styles with their web fonts embedded, for a page that cannot read local files. */
export async function embeddedStyles(canon:string,metadata:Record<string,unknown>|undefined,file=layoutPath(canon)){
  const {styles}=await readLayout(canon,metadata,file);
  const fonts=new Map<string,string>();
  const pattern=/url\(\s*(["']?)([^"')]+)\1\s*\)/g;
  for(const [,,ref] of styles.matchAll(pattern)){
    if(fonts.has(ref)||ref.startsWith('data:'))continue;
    if(/^[a-z][\w+.-]*:/i.test(ref)||!ref.endsWith('.woff2'))throw new Error('레이아웃에는 로컬 WOFF2 글꼴만 쓸 수 있어요.');
    // A missing font falls back like it does in a browser instead of hiding the whole post.
    const font=await readFile(path.resolve(path.dirname(file),ref)).catch(e=>{if(isMissing(e))return undefined;throw e;});
    fonts.set(ref,'data:font/woff2;base64,'+(font?.toString('base64')??''));
  }
  return styles.replace(pattern,(whole,_quote,ref)=>fonts.has(ref)?`url(${fonts.get(ref)})`:whole);
}

/** Styles for viewing a document as a post; undefined when it is not a readable blog manuscript. */
export async function documentBlogStyles(file:string,text:string){
  if(!file.endsWith('.md')||!/^(?:markup:\s*1\s*|<Bundle(?:\s[^\n]*)?>\s*)$/m.test(text))return undefined;
  try{return await embeddedStyles(file,parse(text).metadata);}
  catch{return undefined;}
}
