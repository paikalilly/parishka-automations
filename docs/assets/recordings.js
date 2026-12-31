const get = id=>document.getElementById(id);
const repo='paikalilly/parishka-automations';
const publicRuns='https://api.github.com/repos/'+repo+'/actions/workflows/fireflies.yml/runs?event=workflow_dispatch&branch=main&per_page=1';
const production=location.origin==='https://automations.parishka.com';
const button=get('archive'), refresh=get('refresh'), workflow=get('workflow');
const state=get('run-state'), note=get('archive-note'), link=get('run-link');
const signin=get('access-link');
let busy=false, sent=false;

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
  if(!r.headers.get('content-type')?.includes('application/json')){
    if(method==='POST')throw Error();
    return {};
  }
  const data=await r.json();
  if(!r.ok && method==='POST')throw Error();
  return r.ok?data:{signin:r.status===403};
}
async function recent(){
  const res=await fetch(publicRuns,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw Error();
  const {workflow_runs}=await res.json();
  if(!Array.isArray(workflow_runs))throw Error();
  return workflow_runs[0];
}
export async function refreshArchive(){
  if(busy)return;
  setBusy(true);
  state.textContent='Checking GitHub…';
  button.hidden=true;
  signin.hidden=true;
  workflow.hidden=false;
  showRun(null);
  note.textContent='';
  try{
    const [run,access]=await Promise.all([
      recent().catch(()=>null),api('ready').catch(()=>({signin:true}))
    ]);
    const running=run && run.status!=='completed';
    if(run){
      const status=run.conclusion||run.status;
      state.textContent='Run #'+run.run_number+' · '+(status==='success'?'completed':status.replaceAll('_',' '))+
        ' · '+new Intl.DateTimeFormat('en-ZA',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'}).format(new Date(run.created_at))+' SAST';
      showRun(run.id);
    }else state.textContent=run===null?'GitHub status unavailable':'No runs yet';
    if(sent && run && (run.id===sent || running))sent=false;
    signin.hidden=!access.signin;
    if(running || sent){
      note.textContent='Refresh to see progress. Keep your originals until you review the latest report.';
    }else if(access.ready && run!==null){
      button.hidden=false;
      workflow.hidden=true;
      note.textContent='Copies missing files, verifies the archive and updates the exceptions report. Originals stay in Fireflies.';
    }else if(access.limitMissing){
      note.textContent='Copies are disabled until AUDIO_LIMIT_BYTES is set in GitHub Actions. Check only is available on GitHub.';
    }else if(access.signin){
      note.textContent='Sign in for dashboard controls, or open the workflow in GitHub.';
    }else{
      note.textContent='Choose Run workflow on GitHub. Copying requires a storage limit. Keep your originals until the report is verified.';
    }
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
    showRun(result.id);
    state.textContent='GitHub accepted the run';
    note.textContent='The archive runs in the cloud. Refresh for status.';
  }catch{
    state.textContent='Run could not be confirmed';
    note.textContent='Check GitHub before trying again. No automatic retry was sent.';
  }finally{
    button.hidden=true;
    workflow.hidden=false;
    setBusy(false);
  }
});
