// S2 alpha Host executor wiring. Uses the lab-verified explicit model + handle.dispose route.
// NOT production hardened: read tools still use path-based core; native handle boundary remains future work.
import { randomUUID } from 'node:crypto';
import { validateHostExecuteRequest } from './request-policy.mjs';
import { readFile, listDir } from './read-tools.mjs';
import { validateEvidence } from './attestation.mjs';
import { cleanupTemporarySession } from './lifecycle.mjs';
const outputDef={schema:{type:'string'},render:(v)=>[{type:'text',text:String(v??'')}]};
const DENY=['job_output','job_list','job_kill','plugin_manager','skill','cordis_inspect','present','pwsh','glob','grep','read','write','edit','apply_patch','ask_user_question','read_image','get_goal','create_goal','update_goal','todo_write','workflow','list_agents','wait_agent','send_message','list_subagent_models','subagent','subagent_fork','schedule_create','schedule_list','schedule_view','schedule_edit','web_search','web_fetch','team_task_create','team_task_list','team_task_get','team_task_update','chain_launch','cua_run_code'];
export class HostExecutor {
  constructor(ctx, config = {}) {
    this.ctx=ctx; this.config={preset:config.preset??'standard',provider:config.provider??'deepseek-account',model:config.model??'deepseek-flash',timeoutMs:config.timeoutMs??60000};
  }
  async execute(request,envelope,expectedSha) {
    const r=validateHostExecuteRequest(request,envelope,expectedSha);
    if(r.preset!==this.config.preset||r.provider!==this.config.provider||r.model!==this.config.model) throw Object.assign(new Error('EXECUTOR_BINDING_MISMATCH'),{code:'EXECUTOR_BINDING_MISMATCH'});
    const {agents,agentPresets,tools,sessionController:sc}=this.ctx;
    const id='session-lab-host-'+randomUUID(); const liveBefore=agents.list().map(a=>a.id);
    let handle=null, disposed=false, cleanup=null, diagnostics=null;
    try {
      handle=await agents.create({sessionId:id,meta:{cwd:r.cwd,agentPreset:r.preset},agentOptions:{provider:r.provider,model:r.model},setup:async(agentCtx)=>{
        await agentPresets.mount(agentCtx,r.preset);
        for(const [name,fn,props,required] of [['chain_read_file',(args)=>readFile(r.cwd,args.path),{path:{type:'string'}},['path']],['chain_list_dir',(args)=>listDir(r.cwd,args.path??'.'),{path:{type:'string'}},[]]]){
          if(!r.allowedTools.includes(name))continue;
          agentCtx.tools.register({name,description:'Workspace-rooted restricted read-only lab tool.',parameters:{type:'object',properties:props,required,additionalProperties:false},output:outputDef,execute:fn});
        }
        agentCtx.tools.restrict({deny:DENY});
      }});
      const agent=handle.agent; const session=agent.session;
      // DSH rc.3 adds host plugins/tools (e.g. chain_launch, cua_run_code) beyond the legacy static DENY list.
      // Fail closed by deriving the final deny set from the actual composed tool surface before any prompt.
      {
        const surfaced=(tools.getAll(agent)??[]).map(t=>typeof t==='string'?t:(t?.name??t?.id)).filter(n=>typeof n==='string');
        const extra=surfaced.filter(n=>!r.allowedTools.includes(n));
        if(extra.length) agent.ctx.tools.restrict({deny:extra});
      }
      // Production safety: enforce bound read-only/ask BEFORE submitting any prompt/model request.
      {
        const pre=session.snapshotEvents();
        const pol=(t)=>pre.find(e=>e.type===t)?.data??null;
        const pp=pol('permission/preset')?.preset??null, sm=pol('sandbox/mode')?.mode??null, ap=pol('approval/policy')?.policy??null;
        diagnostics={stage:'precheck',observedPermission:pp,observedSandbox:sm,observedApproval:ap};
        if(pp!=='read-only'||sm!=='read-only'||ap!=='ask') throw Object.assign(new Error('HOST_PERMISSION_PRECHECK_FAILED'),{code:'HOST_PERMISSION_PRECHECK_FAILED'});
      }
      const timeoutMs=Math.min(r.timeoutMs,this.config.timeoutMs);
      const timeout=AbortSignal.timeout(timeoutMs);
      const accepted=await sc.prompt({requestId:'host-'+randomUUID(),sessionId:id,mode:'queue',content:[{type:'text',text:r.prompt}]},timeout);
      // Let sessionController.wait itself reach its timeout verdict before the outer AbortSignal fires.
      const waited=await sc.wait({sessionId:id,timeoutMs},AbortSignal.timeout(timeoutMs+2000));
      if(waited?.reason==='input-required') { diagnostics={stage:'approval-required',pendingInputCount:Array.isArray(waited?.state?.pendingInput)?waited.state.pendingInput.length:null,queueCount:Array.isArray(waited?.state?.queue)?waited.state.queue.length:null}; await sc.cancel({sessionId:id}); throw Object.assign(new Error('HOST_APPROVAL_REQUIRED'),{code:'HOST_APPROVAL_REQUIRED'}); }
      if(waited?.reason==='timeout') { diagnostics={stage:'wait-timeout',timeoutMs:Math.min(r.timeoutMs,this.config.timeoutMs)}; throw Object.assign(new Error('HOST_WAIT_TIMEOUT'),{code:'HOST_WAIT_TIMEOUT'}); }
      if(waited?.reason!=='idle') { diagnostics={stage:'unexpected-wait',reason:typeof waited?.reason==='string'?waited.reason:null}; throw Object.assign(new Error('HOST_UNEXPECTED_WAIT_STATE'),{code:'HOST_UNEXPECTED_WAIT_STATE'}); }
      const events=session.snapshotEvents();
      const get=(type)=>events.find(e=>e.type===type)?.data??null;
      const header=get('request/header')?.header?.config??null;
      const visible=(tools.getAll(agent)??[]).map(t=>typeof t==='string'?t:(t?.name??t?.id));
      const toolCalls=events.filter(e=>e.type==='tool/call').map(e=>e.data?.name??'unknown');
      const texts=events.filter(e=>e.type==='assistant/message').flatMap(e=>(e.data?.message?.content??[]).filter(b=>b?.type==='text').map(b=>b.text));
      const end=events.filter(e=>e.type==='turn/end').at(-1)?.data?.reason?.kind??null;
      diagnostics={stage:'post-wait',observedModel:{provider:header?.provider??null,model:header?.model??null},permissionPreset:get('permission/preset')?.preset??null,sandboxMode:get('sandbox/mode')?.mode??null,approvalPolicy:get('approval/policy')?.policy??null,visibleTools:visible,toolCalls:toolCalls.length,endReason:end};
      cleanup=await cleanupTemporarySession(sc,id,{waitTimeoutMs:5000,allowNonLab:true});
      await handle.dispose(); disposed=true; const liveAfter=!!agents.get(id); const queuedAfterDispose=cleanup.queueCount??-1;
      const evidence={envelopeSha256:r.envelopeSha256,targetCode:r.targetCode,parentSessionId:'root-host',childId:id,freshSession:!liveBefore.includes(id),preset:agentPresets.composedPreset(agent.ctx)??r.preset,observedModel:{provider:header?.provider??null,model:header?.model??null},permissionPreset:get('permission/preset')?.preset??null,sandboxMode:get('sandbox/mode')?.mode??null,approvalPolicy:get('approval/policy')?.policy??null,visibleTools:visible,toolCalls,result:{stopReason:end==='completed'?'completed':end,output:texts},disposed,liveAfterDispose:liveAfter,queuedAfterDispose:cleanup.queueCount??-1,cleanupComplete:!!cleanup&&disposed};
      const attestation=validateEvidence(evidence,{preset:r.preset,provider:r.provider,model:r.model,allowedTools:r.allowedTools});
      return {ok:true,attestation,temporarySessionId:id};
    } catch(e) {
      try{if(handle&&!disposed){if(this.ctx.sessionController)await cleanupTemporarySession(this.ctx.sessionController,id,{waitTimeoutMs:3000,allowNonLab:true}).catch(()=>{});await handle.dispose();disposed=true;}}catch{}
      return {ok:false,errorCode:e?.code??e?.name??'HOST_EXECUTION_FAILED',temporarySessionId:id,diagnostics};
    }
  }
}
