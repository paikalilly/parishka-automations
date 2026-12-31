import {refreshInventory} from './inventory.js?v=3';
const get = id=>document.getElementById(id);
const repo='paikalilly/parishka-automations';
const publicRuns='https://api.github.com/repos/'+repo+'/actions/workflows/fireflies.yml/runs?event=workflow_dispatch&branch=main&per_page=1';
const production=location.origin==='https://automations.parishka.com';
const button=get('archive'), refresh=get('refresh'), workflow=get('workflow');
const state=get('run-state'), note=get('archive-note'), link=get('run-link');
let busy=false, sent=false, timer, lastId, watching=false, sentAt=0;
export function stopWatching(){
  watching=false;
  clearTimeout(timer);
}
function follow(){
  clearTimeout(timer);
  if(watching)timer=setTimeout(()=>refreshArchive(true),60000);
}

function showRun(id){
  link.hidden=!Number.isSafeInteger(id);
  if(!link.hidden)link.href='https://github.com/'+repo+'/actions/runs/'+id;
}
function setBusy(value){
  busy=value;
  refresh.disabled=button.disabled=value;
}
async function api(action,method='GET'){
  if(!production)return {};
  const r=await fetch('/api/fireflies/'+action,{
    method,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Automation-Request':'1','Accept':'application/json'},signal:AbortSignal.timeout(12000)
  });
  if(r.status===401){location.reload();throw Error('Session expired')}
  if(!r.headers.get('content-type')?.includes('application/json')){
    if(method==='POST')throw Error();
    return {};
  }
  const data=await r.json();
  if(!r.ok && method==='POST')throw Error();
  return r.ok?data:{};
}
async function recent(){
  const res=await fetch(publicRuns,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error();
  const {workflow_runs}=await res.json();
  if(!Array.isArray(workflow_runs))throw Error();
  const run=workflow_runs[0];
  if(run?.status==='in_progress' && Number.isSafeInteger(run.id)){
    try{
      const jobs=await fetch('https://api.github.com/repos/'+repo+'/actions/runs/'+run.id+'/jobs',{
        cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(5000)
      });
      if(jobs.ok){
        const job=(await jobs.json()).jobs.find(j=>j.status==='in_progress');
        run.step=job?.steps?.find(s=>s.status==='in_progress')?.name;
      }
    }catch{} // Step detail is optional. Preserve the known workflow state.
  }
  return run;
}
export async function refreshArchive(automatic=false){
  watching=true;
  if(busy)return;
  clearTimeout(timer);
  if(document.hidden && automatic===true){follow();return}
  refreshInventory();
  setBusy(true);
  if(automatic!==true)state.textContent='Checking the latest run…';
  button.hidden=true;
  workflow.hidden=false;
  showRun(null);
  note.textContent='';
  try{
    const readiness=api('ready').catch(()=>({}));
    const run=await recent().catch(()=>null);
    const running=run && run.status!=='completed';
    if(sent && run && (run.id===sent || (sent===true && run.id!==lastId)))sent=false;
    if(sent && Date.now()-sentAt<120000){
      state.textContent='Run requested · Waiting for GitHub to list it';
      note.textContent='Checking again in one minute.';
      follow();
      return;
    }
    if(sent){
      state.textContent='Run not confirmed. Check GitHub before retrying.';
      sent=false;
      return;
    }
    const checked=new Intl.DateTimeFormat('en-GB',{timeStyle:'medium',timeZone:'Africa/Johannesburg'}).format(new Date());
    if(run){
      lastId=run.id;
      const status=run.conclusion||run.status;
      state.textContent=(running?'Run #':'Idle · Last run #')+run.run_number+' '+(status==='success'?'completed':status.replaceAll('_',' '))+
        (run.step?' · '+run.step:'')+' · Checked '+checked+' SAST';
      showRun(run.id);
    }else state.textContent=run===null?'Run status unavailable · Retry with Refresh':'Idle · No runs yet';
    if(running){
      note.textContent='The run and archived file counts update every minute while this page is open.';
      follow();
      return;
    }
    const access=await readiness;
    if(run===null){
      note.textContent='Open GitHub to check the workflow. The R2 inventory loads independently.';
      if(automatic===true)follow();
    }else if(access.ready){
      button.hidden=false;
      workflow.hidden=true;
      note.textContent='Copies missing files, verifies the archive and updates the exceptions report. Originals stay in Fireflies.';
    }else if(access.limitMissing){
      note.textContent='Copies are disabled until AUDIO_LIMIT_BYTES is set in GitHub Actions. Check only is available on GitHub.';
    }else{
      note.textContent='Starting exports here requires GitHub authorisation and a storage limit. Refresh only checks status.';
    }
  }catch{
    state.textContent='Could not read the latest run. Refresh to retry.';
  }finally{setBusy(false)}
}
refresh.addEventListener('click',refreshArchive);
button.addEventListener('click',async()=>{
  if(busy||sent||button.hidden)return;
  setBusy(true);
  state.textContent='Requesting the archive run…';
  showRun(null);
  try{
    const result=await api('run','POST');
    if(!result.accepted)throw Error();
    sent=result.id||true;
    sentAt=Date.now();
    showRun(result.id);
    state.textContent='GitHub accepted the run';
    note.textContent='Checking for the new run in a few seconds.';
    if(watching)timer=setTimeout(()=>refreshArchive(true),5000);
  }catch{
    state.textContent='Run could not be confirmed';
    note.textContent='Check GitHub before trying again. No automatic retry was sent.';
  }finally{
    button.hidden=true;
    workflow.hidden=false;
    setBusy(false);
  }
});
