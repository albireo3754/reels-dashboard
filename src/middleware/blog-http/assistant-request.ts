import {ZodError} from "zod";
import {errorMessage} from "../../shared/lib/errors";

export type AssistantHttpResult={status:number;body:unknown};

export type AssistantMessages={
  unsupported:string;
  invalid:string;
  cancelled:string;
  timeout:string;
  unreachable:string;
  failedPrefix:string;
};

export function assistantTimeoutMs(env:NodeJS.ProcessEnv,key:string,fallback:number){
  const value=Number(env[key]??fallback);
  return Number.isInteger(value)&&value>=1000&&value<=600000?value:fallback;
}

export type AssistantRequestOptions<Input>={
  hasStore:boolean;
  buildInput:()=>Promise<Input>;
  call:(input:Input,signal:AbortSignal)=>Promise<unknown>;
  buildResponse:(raw:any,input:Input,elapsedMs:number)=>AssistantHttpResult;
  signal:AbortSignal;
  timeoutMs:number;
  timeoutPattern:RegExp;
  codePrefix:RegExp;
  messages:AssistantMessages;
};

export async function handleAssistantRequest<Input>(options:AssistantRequestOptions<Input>):Promise<AssistantHttpResult>{
  const {hasStore,buildInput,call,buildResponse,signal,timeoutMs,timeoutPattern,codePrefix,messages}=options;
  if(!hasStore)return {status:400,body:{error:messages.unsupported}};
  let input:Input;
  try{input=await buildInput();}
  catch(e){
    const message=e instanceof ZodError?messages.invalid:errorMessage(e);
    return {status:400,body:{error:message}};
  }
  const started=Date.now();
  const timeout=AbortSignal.timeout(timeoutMs+10000);
  try{
    const raw:any=await call(input,AbortSignal.any([signal,timeout]));
    return buildResponse(raw,input,Date.now()-started);
  }catch(e){
    if(signal.aborted)return {status:499,body:{error:messages.cancelled}};
    const message=errorMessage(e);
    if(timeout.aborted||timeoutPattern.test(message))return {status:504,body:{error:messages.timeout}};
    if(e instanceof TypeError||e instanceof SyntaxError)return {status:502,body:{error:messages.unreachable}};
    return {status:502,body:{error:messages.failedPrefix+message.replace(codePrefix,"").slice(0,500)}};
  }
}
