// A stand-in for the Gateway's streaming endpoint, in the AI SDK format libfx reads.
export const usage={inputTokens:{total:800},outputTokens:{total:100}};
type Reply={text?:string; call?:unknown; finish?:string; usage?:object; metadata?:object};
export function gatewayReply({text,call,finish=call===undefined?"stop":"tool-calls",usage:used=usage,metadata}:Reply) {
  const parts:object[]=[{type:"stream-start",warnings:[]}];
  if(text)parts.push({type:"text-start",id:"0"},{type:"text-delta",id:"0",delta:text},{type:"text-end",id:"0"});
  if(call!==undefined)parts.push({type:"tool-call",toolCallId:"call-"+Math.random().toString(36).slice(2),toolName:"play_turn",input:JSON.stringify(call)});
  parts.push({type:"finish",finishReason:{unified:finish,raw:finish},usage:used,...(metadata&&{providerMetadata:metadata})});
  return new Response(parts.map(p=>`data: ${JSON.stringify(p)}\n\n`).join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
}
