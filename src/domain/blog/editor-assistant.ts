/**
 * Shared plumbing for the blog editor's two model assistants: selection chat
 * (`blog-chat.ts`) and inline suggestion (`inline-suggest.ts`). Both clean model
 * text before it can reach the manuscript and both shrink their request to stay
 * under the workflow server's JSON body limit.
 */

// Zero-width space/joiners and BOM are invisible but would break typing-through and offsets.
const ZERO_WIDTH=String.fromCharCode(0x200b,0x200c,0x200d,0xfeff);
// Markup the editor would interpret (inline source tokens, markup-file syntax) never enters assistant text.
const MARKUP_CHARS=new RegExp("[⟦⟧¶<>`*="+ZERO_WIDTH+"]","g");
const MARK_NUMBERS=/⟧[¹²³⁰⁴-⁹]+/g;
const LINE_SEPARATORS=String.fromCharCode(0x2028,0x2029);
// Control characters that become a space while the text keeps its line breaks.
const CONTROL_KEEP_LINES=new RegExp("[\\u0000-\\u0009\\u000b-\\u001f\\u007f"+LINE_SEPARATORS+"]+","g");
// Control characters including line breaks, for text that has to stay on one line.
const CONTROL_SINGLE_LINE=new RegExp("[\\u0000-\\u001f\\u007f"+LINE_SEPARATORS+"]+","g");

const stripMarkup=(text:string)=>text.normalize("NFC").replace(MARK_NUMBERS,"").replace(MARKUP_CHARS,"");

/** Model text that becomes manuscript prose: markup tokens go, control characters become a space, line breaks stay. */
export function cleanManuscriptText(raw:string){
  return stripMarkup(raw).replace(CONTROL_KEEP_LINES," ").replace(/[ \t]+/g," ").trim();
}

/** One-line assistant text (ghost text): markup goes, and every control character or line break collapses to one space. */
export function cleanSingleLineText(raw:string){
  return stripMarkup(raw).replace(CONTROL_SINGLE_LINE," ").replace(/\s+/g," ").trim();
}

/** The chat reply is shown as written: only control characters become a space and the line breaks stay. */
export function cleanReplyText(raw:string){
  return raw.normalize("NFC").replace(CONTROL_KEEP_LINES," ").trim();
}

/** Stay under the workflow server's 256 KB JSON body limit with room for the envelope. */
export const ASSISTANT_MAX_BYTES=200_000;

const encoder=new TextEncoder();
/** UTF-8 byte length of a value sent as JSON. */
export const jsonBytes=(value:unknown)=>encoder.encode(JSON.stringify(value)).length;

interface BudgetText { guidance?: string; context?: string; rules?: string; }
const budgetFields=["guidance","context","rules"] as const;

/**
 * Shrinks the text fields that dominate a request until its JSON fits `maxBytes`:
 * guidance first, then the manuscript context, then the writer's rules. With
 * `centerAround`, the context keeps its middle around that marker instead of its start.
 */
export function fitTextBudget<T extends BudgetText>(input:T,maxBytes:number,centerAround?:string):T{
  const next={...input} as T & BudgetText;
  const shrink=(field:(typeof budgetFields)[number])=>{
    for(let i=0;i<8;i++){
      const text=next[field];
      const over=jsonBytes(next)-maxBytes;
      if(over<=0||!text)return;
      const perChar=Math.max(1,jsonBytes(text)/Math.max(1,text.length));
      const keep=Math.max(0,text.length-Math.ceil(over/perChar)-16);
      if(field==="context"&&centerAround){
        const at=text.indexOf(centerAround),center=at<0?Math.floor(text.length/2):at;
        const start=Math.max(0,Math.min(text.length-keep,center-Math.floor(keep/2)));
        next.context=text.slice(start,start+keep);
      }else next[field]=text.slice(0,keep);
    }
  };
  for(const field of budgetFields)shrink(field);
  return next;
}
