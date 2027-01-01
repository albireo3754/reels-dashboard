import {workflowRequest} from "../../backend/workflow/client";
import type {MarkupStore} from "../../backend/blog/markup-store";
import {cleanSuggestions,type BlogSuggestResponse,type InlineSuggestInput} from "../../domain/blog/inline-suggest";
import {assistantTimeoutMs,handleAssistantRequest,type AssistantHttpResult} from "./assistant-request";

export type SuggestCall=(input:InlineSuggestInput,signal:AbortSignal)=>Promise<unknown>;
export const workflowSuggest:SuggestCall=(input,signal)=>workflowRequest("suggest-inline",input,undefined,signal);

export const SUGGEST_MESSAGES={
  unsupported:"이 형식에서는 추천을 지원하지 않아요.",
  unreachable:"추천 엔진에 연결하지 못했어요. 워크플로 서버가 실행 중인지 확인해주세요.",
  timeout:"추천이 너무 오래 걸려 중단했어요. 다시 요청해주세요.",
} as const;

export function suggestTimeoutMs(env:NodeJS.ProcessEnv=process.env){
  return assistantTimeoutMs(env,"REELS_SUGGEST_TIMEOUT_MS",90000);
}

export async function handleSuggest(store:MarkupStore|undefined,value:unknown,signal:AbortSignal,call:SuggestCall=workflowSuggest):Promise<AssistantHttpResult>{
  return handleAssistantRequest<InlineSuggestInput>({
    hasStore:Boolean(store),
    buildInput:()=>store!.suggestInput(value),
    call,
    signal,
    timeoutMs:suggestTimeoutMs(),
    timeoutPattern:/SUGGEST_TIMEOUT/,
    codePrefix:/^SUGGEST_\w+:\s*/,
    messages:{
      ...SUGGEST_MESSAGES,
      invalid:"추천 요청 형식이 올바르지 않아요.",
      cancelled:"추천 요청이 취소됐어요.",
      failedPrefix:"추천을 만들지 못했어요: ",
    },
    buildResponse:(raw,input,elapsedMs)=>{
      const suggestions=cleanSuggestions(raw,input);
      const body:BlogSuggestResponse={requestId:input.id,revision:(value as {revision:string}).revision,paragraphId:input.paragraphId,offset:(value as {offset:number}).offset,suggestions,elapsedMs:typeof raw?.elapsedMs==="number"?raw.elapsedMs:elapsedMs};
      return {status:200,body};
    },
  });
}
