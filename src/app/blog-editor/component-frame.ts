/** Included in the frame module, with access to its change sequence and message channel. */
export const componentFrame = String.raw`
const componentId=n=>JSON.stringify([n.dataset.bundle,n.dataset.editTag,Number(n.dataset.editIndex)]);
const componentChanges=new Map();
function setField(input,value){
 if(input.type==='checkbox'){input.checked=value==='true';return;}
 if(input.tagName==='SELECT'&&![...input.options].some(o=>o.value===value))input.add(new Option(value,value));
 if(input.value!==value)input.value=value;
}
function previewVideo(node,field,value){
 const video=node.querySelector('video');
 if(!video)return;
 if(field==='caption'){
  let caption=node.querySelector('figcaption');
  if(!value){caption?.remove();return;}
  if(!caption){caption=document.createElement('figcaption');video.after(caption);}
  caption.textContent=value;
 }
 if(field==='muted'||field==='loop')video[field]=value==='true';
 if(field==='ratio')video.style.aspectRatio=value.replace(':',' / ');
 if(field==='fit')video.style.objectFit=value||'contain';
 if(field==='position')video.style.objectPosition=value||'50% 50%';
}
function restoreComponents(edits){
 for(const node of document.querySelectorAll('[data-edit-tag]')){
  for(const edit of edits){
   if(componentId(node)!==JSON.stringify([edit.bundleId,edit.tag,edit.index]))continue;
   const input=node.querySelector('[data-field="'+CSS.escape(edit.field)+'"]');
   if(input){setField(input,edit.value);previewVideo(node,edit.field,edit.value);}
  }
 }
}
function syncComponent(node,next,keep){
 if(!node.querySelector('[data-field]')||!next.querySelector('[data-field]')){
  node.replaceChildren(...next.childNodes);node.className=next.className;return;
 }
 const id=componentId(node);
 for(const input of node.querySelectorAll('[data-field]')){
  const field=input.dataset.field;
  if(keep.has(id+field))continue;
  const fresh=next.querySelector('[data-field="'+field+'"]');
  const value=fresh.type==='checkbox'?(fresh.checked?'true':''):fresh.value;
  if(input.type==='checkbox'?input.checked!==fresh.checked:input.value!==value){
   setField(input,value);previewVideo(node,field,value);
  }
 }
 const video=node.querySelector('video'),source=next.querySelector('video');
 if(video&&source){
  for(const attr of ['src','poster','aria-label']){
   if(video.getAttribute(attr)===source.getAttribute(attr))continue;
   if(source.hasAttribute(attr))video.setAttribute(attr,source.getAttribute(attr));
   else video.removeAttribute(attr);
  }
 }
}
if(parent!==window){
 document.documentElement.classList.add('ce-embedded');
 document.addEventListener('toggle',async e=>{
  const panel=e.target;
  if(!panel.matches('.ce-video')||!panel.open)return;
  const select=panel.querySelector('[data-field=file]'),note=panel.querySelector('small');
  try{
   const result=await fetch('/api/blog/video-files');
   if(!result.ok)throw new Error();
   const names=await result.json(),current=select.value;
   select.replaceChildren(...[...new Set([current,...names])].map(name=>new Option(name,name)));
   note.textContent=select.length===1?'교체할 영상을 원고의 미디어 폴더에 넣고 영상 편집을 다시 열어 주세요.':'';
  }catch{note.textContent='영상 목록을 불러오지 못했어요. 영상 편집을 다시 열어 주세요.';}
 },true);
 document.addEventListener('input',e=>{
  const input=e.target,field=input.dataset.field,node=input.closest('[data-edit-tag]');
  if(!field||!node)return;
  const value=input.type==='checkbox'?(input.checked?'true':''):input.value.replace(/[\r\n\u2028\u2029]+/g,' ');
  previewVideo(node,field,value);
  componentChanges.set(componentId(node)+field,++changeSeq);
  send({type:'component-change',seq:changeSeq,edit:{bundleId:node.dataset.bundle,tag:node.dataset.editTag,index:Number(node.dataset.editIndex),field,value}});
 });
 document.addEventListener('focusin',e=>{
  if(e.target.closest('[data-edit-tag]')){pick(null);selected=null;send({type:'select',bundleId:e.target.closest('[data-edit-tag]').dataset.bundle});}
 });
}else{
 for(const field of document.querySelectorAll('.ce-tags,.ce-heading'))field.replaceWith(field.value);
}
`;
