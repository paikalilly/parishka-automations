// This Worker has no Fireflies or R2 credentials. Only GitHub Actions runs the exporter.
const actions='https://api.github.com/repos/paikalilly/parishka-automations/actions/';
const workflow='workflows/fireflies.yml/';
const runs=workflow+'runs?event=workflow_dispatch&branch=main&per_page=1';

export async function archiveRequest(action,env,send,json){
  if(action==='sign-in')return Response.redirect('https://automations.parishka.com/#recordings',303);
  if(!env.FIREFLIES_WORKFLOW_TOKEN)return json({error:'Workflow authorisation missing.'},503);
  const headers={
    Authorization:'Bearer '+env.FIREFLIES_WORKFLOW_TOKEN,
    Accept:'application/vnd.github+json',
    'X-GitHub-Api-Version':'2026-03-10',
    'User-Agent':'Parishka-Automations'
  };
  const get=path=>send(actions+path,{headers,redirect:'error',cache:'no-store'});
  try{
    const limit=await get('variables/AUDIO_LIMIT_BYTES');
    if(!limit.ok && limit.status!==404)return json({error:'Unable to verify storage settings.'},503);
    const value=limit.ok?(await limit.json()).value:null;
    if(!/^[1-9]\d{0,9}$/.test(value)||Number(value)<2000000)
      return json({ready:false,limitMissing:true},action==='ready'?200:409);
    if(action==='ready')return json({ready:true});
    if(action!=='run')return json({error:'Unknown action.'},404);
    const latest=await get(runs);
    if(!latest.ok)throw Error();
    const {workflow_runs:list}=await latest.json();
    if(!Array.isArray(list))throw Error();
    if(list.length && list[0].status!=='completed')return json({error:'Run in progress.'},409);
    // Never replay a dispatch if the response is interrupted.
    const response=await send(actions+workflow+'dispatches',{
      method:'POST',redirect:'error',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({ref:'main',inputs:{mode:'Copy missing and verify'}})
    });
    if(response.status===204)return json({accepted:true},202);
    if(response.status!==200)throw Error();
    const id=(await response.json()).workflow_run_id;
    if(!Number.isSafeInteger(id)||id<=0)throw Error();
    return json({accepted:true,id},202);
  }catch{return json({error:'Check the workflow on GitHub before retrying.'},502)}
}
