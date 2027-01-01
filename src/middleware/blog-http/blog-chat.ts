import {workflowRequest} from "../../backend/workflow/client";
import type {MarkupStore} from "../../backend/blog/markup-store";
import {cleanChatResult,type BlogChatInput,type BlogChatResponse} from "../../domain/blog/blog-chat";
import {assistantTimeoutMs,handleAssistantRequest,type AssistantHttpResult} from "./assistant-request";

export type ChatCall=(input:BlogChatInput,signal:AbortSignal)=>Promise<unknown>;
export const workflowChat:ChatCall=(input,signal)=>workflowRequest("chat-blog",input,undefined,signal);

export const CHAT_MESSAGES={
  unsupported:"이 형식에서는 채팅을 지원하지 않아요.",
  unreachable:"채팅 엔진에 연결하지 못했어요. 워크플로 서버가 실행 중인지 확인해주세요.",
  timeout:"답변이 너무 오래 걸려 중단했어요. 다시 질문해주세요.",
  empty:"답변을 받지 못했어요. 질문을 바꿔 다시 시도해주세요.",
} as const;

export function chatTimeoutMs(env:NodeJS.ProcessEnv=process.env){
  return assistantTimeoutMs(env,"REELS_CHAT_TIMEOUT_MS",120000);
}

export async function handleChat(store:MarkupStore|undefined,value:unknown,signal:AbortSignal,call:ChatCall=workflowChat):Promise<AssistantHttpResult>{
  return handleAssistantRequest<BlogChatInput>({
    hasStore:Boolean(store),
    buildInput:()=>store!.chatInput(value),
    call,
    signal,
    timeoutMs:chatTimeoutMs(),
    timeoutPattern:/CHAT_TIMEOUT/,
    codePrefix:/^CHAT_\w+:\s*/,
    messages:{
      ...CHAT_MESSAGES,
      invalid:"채팅 요청 형식이 올바르지 않아요.",
      cancelled:"질문을 취소했어요.",
      failedPrefix:"답변을 만들지 못했어요: ",
    },
    buildResponse:(raw,input,elapsedMs)=>{
      const {reply,rewrites}=cleanChatResult(raw,input);
      if(!reply&&!rewrites.length)return {status:502,body:{error:CHAT_MESSAGES.empty}};
      const body:BlogChatResponse={requestId:input.id,revision:(value as {revision:string}).revision,reply,rewrites,elapsedMs:typeof raw?.elapsedMs==="number"?raw.elapsedMs:elapsedMs};
      return {status:200,body};
    },
  });
}
