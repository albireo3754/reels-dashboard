import { headingControls, tagControls, videoControls } from "./blog-component-controls";
import { videoIssues, videoRatio, videoPosition, videoFlag } from "./blog-video";
import { isSticker, stickerHtml, STICKER_CSS, type StickerPreset } from "./blog-stickers";
import { collageRatios, collageRows, type MarkupDoc, type ParagraphNode, type ComponentNode } from "./blog-markup";
import { escapeHtml } from "./canonical-blog";
const esc=(s:unknown)=>escapeHtml(String(s??""));
const safeUrl=(s:string)=> /^(https?:\/\/[^\s]+|(?!(?:[a-z]+:|\/\/))[^\s]*)$/i.test(s)?s:"";
function inline(s:string) {
  return esc(s).replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,(_,label,url)=>`<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`);
}
function paragraph(p:ParagraphNode) {
  return p.lines.map((line,i)=>{
    let at=0,out="";
    for(const m of [...p.marks].filter(m=>m.line===i).sort((a,b)=>a.start-b.start)) {
      const s=m.style,css:string[]=[];
      if(s.weight)css.push("font-weight: 700");
      if(s.color)css.push("color: "+s.color);
      if(s.background)css.push("background-color: "+s.background);
      if(s.size)css.push("font-size: "+s.size+"px");
      const attrs=s.size?` data-se-fs="fs${s.size}"`+(s.sizeRole?` data-size-role="${esc(s.sizeRole)}"`:""):"";
      out+=inline(line.slice(at,m.start))+`<span${attrs} style="${esc(css.join("; "))};">${inline(line.slice(m.start,m.end))}</span>`;
      at=m.end;
    }
    return out+inline(line.slice(at));
  }).join("<br>");
}
export interface RenderStyle {assetUrl?:(file:string,kind:"photo"|"video")=>string;media?:string;bodyFont?:string;infoFont?:string;bodyPx?:number;mobileBodyPx?:number;headingPx?:number;headingColor?:string;align?:string;lineHeight?:number}
export function renderHtml(doc:MarkupDoc,style:RenderStyle={}, editable=false):string {
  const theme={...(doc.metadata?.style as RenderStyle??{}),...style};
  const media=style.media??String(doc.metadata?.media??"");
  const asset=(file:string,kind:"photo"|"video")=>style.assetUrl?.(file,kind)??safeUrl(media+(kind==="video"?encodeURIComponent(file):file));
  const img=(file:string,alt:string)=>`<img alt="${esc(alt)}" src="${esc(asset(file,"photo"))}">`;
  const editing=(p:ParagraphNode)=>editable?` contenteditable="true" spellcheck="false" data-tid="${esc(p.id)}" role="textbox" aria-label="${esc(p.id)} 문단"`:"";
  function component(n:ComponentNode):string {
    const a=n.attrs;const children=n.children??[];
    switch(n.tag) {
      case "Video": {
        const errors=videoIssues(a);
        if(errors.length)return `<aside class="video-error" role="alert">${esc(errors.join(" "))}</aside>`;
        const ratio=videoRatio(a.ratio),fit=a.fit=== "cover"?"cover":"contain",position=videoPosition(a.position)??"50% 50%";
        const css=`object-fit:${fit};object-position:${position}`+(ratio?`;aspect-ratio:${ratio}`:"");
        return `<figure class="video-block" data-component="VideoBlock"><video controls playsinline preload="metadata" src="${esc(asset(String(a.file),"video"))}" aria-label="${esc(a.alt??a.caption??"블로그 영상")}" style="${esc(css)}"${a.poster?` poster="${esc(asset(String(a.poster),"photo"))}"`:""}${videoFlag(a.muted)?" muted":""}${videoFlag(a.loop)?" loop":""}>이 브라우저에서 영상을 재생할 수 없어요.</video>${a.caption?`<figcaption>${esc(a.caption)}</figcaption>`:""}${editable?videoControls(a):""}</figure>`;
      }
      case "Sticker":return stickerHtml({id:String(a.id),preset:String(a.preset) as StickerPreset,note:a.note?String(a.note):undefined});
      case "Photo": {const i=img(String(a.file??""),String(a.alt??""));return a.pair?`<div class="photo-group" data-layout="precomposed"><figure class="photo-block" data-component="PhotoGroup">${i}</figure></div>`:`<figure class="photo-block" data-component="PhotoBlock">${i}</figure>`;}
      case "Collage": {
        const files=String(a.files??"").split(" · "),alts=String(a.alts??"").split(" · "),ratios=collageRatios(a.ratios,files.length);
        if(ratios){
          // Justified rows: each cell grows by its own width/height, so a row of mixed ratios shares one height.
          const cell=(k:number)=>`<div style="--r:${Number(ratios[k].toFixed(4))}">${img(files[k],alts[k]??"")}</div>`;
          let at=0;
          const rows=collageRows(String(a.layout??""),files.length).map(size=>{
            const cells=Array.from({length:size},(_,i)=>cell(at+i)).join("");
            at+=size;
            return `<div class="collage-row">${cells}</div>`;
          }).join("");
          return `<figure class="photo-collage-rows" data-component="PhotoCollageRows" data-layout="${esc(a.layout)}">${rows}</figure>`;
        }
        return `<figure class="photo-grid4 even" data-component="PhotoCollage4" data-layout="${esc(a.layout)}">${String(a.files??"").split(" · ").map((f,i)=>`<div>${img(f,String(a.alts??"").split(" · ")[i]??"")}</div>`).join("")}</figure>`;
      }
      case "Heading":return `<blockquote class="section-heading"><h2>${editable?headingControls(n.text??""):esc(n.text)}</h2></blockquote>`;
      case "Title":return `<header><h1>${esc(n.text)}</h1></header>`;
      case "Tags":return `<p class="tags">${editable?tagControls(n.text??""):esc(n.text)}</p>`;
      case "Divider":return '<hr class="scene-divider">';
      case "PriceBox":return `<blockquote class="price-box" aria-label="내돈내산 가격">${children.map(p=>`<p${editing(p)}>${paragraph(p)}</p>`).join("")}</blockquote>`;
      case "VisitCard":return `<section class="visit-card" aria-label="방문 정보"><div class="card-label">방문 정보</div>${children.map((p,i)=>`<p class="${i===children.length-1?"source":"info"}"${editing(p)}>${paragraph(p)}</p>`).join("")}</section>`;
      case "Info":case "Source":return `<section class="${n.tag.toLowerCase()}">${children.map(p=>`<p${editing(p)}>${paragraph(p)}</p>`).join("")}</section>`;
      case "Banner": {
        const href=/^https:\/\/[^\s"<>]+$/.test(String(a.href??""))?String(a.href):"";
        const note=a.note?`<small class="banner-note">${esc(a.note)}</small>`:"";
        return href
          ?`<figure class="banner-slot" data-component="BannerSlot" data-state="ready"><img src="${esc(href)}" alt="${esc(a.label)}"><figcaption>${esc(a.label)} · 이관 때 본문 「링크」로 삽입</figcaption></figure>`
          :`<aside class="banner-slot" data-component="BannerSlot" data-state="pending"><small>배너 자리 · 주소 아직 없음</small><div>${esc(a.label)}</div>${note}</aside>`;
      }
      case "QuestionCard":return `<aside class="native-card"><small>From, 블로그씨</small><div>${esc(a.topic)}</div><small class="native-note">원래 질문 카드가 들어갈 자리</small></aside>`;
      case "Map":return `<aside class="native-card"><small>네이버 지도 · 기존 컴포넌트 유지</small><div>${esc(a.place)}</div>${a.href?`<a href="${esc(safeUrl(String(a.href)))}" target="_blank" rel="noreferrer">장소 확인 ↗</a>`:""}</aside>`;
    }
  }
  const css:string[]=[];
  for(const [key,value] of Object.entries(theme)) {
    if(key==="media")continue;
    if(typeof value==="number"&&Number.isFinite(value))css.push(`--${key}:${value}${key.endsWith("Px")?"px":""}`);
    else if(typeof value==="string"&&/^[\w #,.-]+$/.test(value))css.push(`--${key}:${key.endsWith("Font")&&!value.startsWith("se-")?"se-"+value:value}`);
  }
  return `<article${css.length?` style="${esc(css.join(";"))}"`:""}>`+doc.bundles.map(b=>{
    let nodeIndex=0;
    const ordinal={Tags:0,Video:0,Heading:0};
    const content=b.nodes.map((n,i)=>{
      const index=isSticker(n)?undefined:nodeIndex++;
      // Keep original node indexes even when the duplicate source Title is hidden.
      if(editable&&n.kind==="component"&&n.tag==="Title")return "";
      const fragment=n.kind==="paragraph"?`<p class="paragraph"${editing(n)}>${paragraph(n)}</p>`:n.kind==="unknown"?`<aside class="unknown-component" data-component="Unknown" title="이 버전이 모르는 컴포넌트예요. 원문은 그대로 보존돼요."><code>${esc(n.source)}</code></aside>`:component(n);
      const control=editable&&n.kind==="component"&&(n.tag==="Video"||n.tag==="Tags"||n.tag==="Heading")
        ? ` data-edit-tag="${n.tag}" data-edit-index="${ordinal[n.tag]++}"`:"";
      return fragment.replace(/^<(\w+)/, `<$1${control} data-bundle="${esc(b.id)}"`+(editable&&index!==undefined?` data-node-index="${index}"`:"")+(i===0?` data-bundle-start data-bundle-name="${esc(b.name)}"`:""));
    }).join("");
    return (editable?`<section class="editor-bundle" data-bundle="${esc(b.id)}"><div class="editor-bundle-label">${esc(b.name)}</div>`:"")+content+(editable?"</section>":"");
  }).join("")+"</article>";
}


// Added to an existing layout shell by the CLI. Its dimensions/photo rules stay in the shell.
export const MARKUP_STYLE_CSS = `<style id="blog-markup-theme">
${STICKER_CSS}
article{font-family:var(--bodyFont,se-nanumbareunhipi);font-size:var(--bodyPx,19px);text-align:var(--align,center);line-height:var(--lineHeight,1.8)}
article .info,article .source,article .price-box,article .visit-card,article .native-card,article .tags,article h2{font-family:var(--infoFont,se-nanumgothic)}
article .section-heading h2,main.mobile article .section-heading h2{font-size:var(--headingPx,24px);color:var(--headingColor,#85613f)}
article .section-heading{position:relative;box-sizing:border-box;display:flex;align-items:center;min-height:36px;margin:30px 0 20px;padding:0 0 0 20px;border:0;text-align:left}
article .section-heading::before{content:"";position:absolute;left:0;top:0;height:36px;border-left:6px solid #515151}
article .section-heading h2{margin:0;text-align:left;line-height:1.4}
main.mobile article{font-size:var(--mobileBodyPx,20px)}
article .video-block{margin:30px 0;max-width:100%}
article .video-block video{display:block;width:100%;height:auto;max-width:100%;background:#111}
article .video-block figcaption{margin-top:8px;font-family:var(--infoFont,se-nanumgothic);font-size:15px;line-height:1.6}
article .photo-collage-rows{display:flex;flex-direction:column;gap:8px;margin:30px 0}
article .photo-collage-rows .collage-row{display:flex;gap:8px}
article .photo-collage-rows .collage-row>div{flex:var(--r,1) 1 0;min-width:0;aspect-ratio:var(--r,1);overflow:hidden}
article .photo-collage-rows img{display:block;width:100%;height:100%;max-width:none;margin:0;object-fit:cover}
article .banner-slot{margin:0 0 24px;font-family:var(--infoFont,se-nanumgothic);text-align:left}
article .banner-slot[data-state="pending"]{padding:14px 16px;border:2px dashed #d9a441;border-radius:6px;background:#fff9e8;color:#6b4e00}
article .banner-slot small{display:block;font-size:12px;color:#9a7a1c}
article .banner-slot .banner-note{margin-top:4px}
article .banner-slot img{display:block;max-width:100%;height:auto;margin:0}
article .banner-slot figcaption{margin-top:6px;font-size:12px;color:#999}
article .unknown-component{margin:24px 0;padding:10px 12px;border:1px dashed #bbb;border-radius:6px;background:#fafafa;text-align:left}
article .unknown-component code{font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;color:#555;white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:600px){article .photo-collage-rows,article .photo-collage-rows .collage-row{gap:6px}}
@media(max-width:600px){article{font-size:var(--mobileBodyPx,20px)}}
</style>`;
