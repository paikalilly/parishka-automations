import { createController } from './controller.js?v=3';
const $ = id => document.getElementById(id);
const local = ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
$('local-demo').hidden = !local;
if(location.origin==='https://automations.parishka.com'){
  $('lock').hidden=false;
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
  const locks=typeof BroadcastChannel==='function'?new BroadcastChannel('parishka-lock'):null;
  if(locks)locks.onmessage=()=>location.reload();
  $('lock').addEventListener('submit',async event=>{
    event.preventDefault();
    try{
      const response=await fetch('/session/lock',{method:'POST',redirect:'manual',credentials:'same-origin'});
      if(response.type!=='opaqueredirect')throw Error();
      locks?.postMessage('locked');
      location.replace('/');
    }catch{alert('Could not confirm the lock. Please try again.')}
  });
}
const request = async (action, method='GET') => {
  const response = await fetch('/api/inbox/'+action, {
    method, credentials:'same-origin', cache:'no-store', redirect:'error',
    headers:{'X-Automation-Request':'1'}
  });
  if(response.status===401){location.reload();throw Error('Enter your PIN to continue.')}
  let data;
  try { data=await response.json(); }
  catch { throw Error('The Inbox service is unavailable.'); }
  if(!response.ok)throw Error(data.error||'Request failed (HTTP '+response.status+').');
  return data;
};
const controller = createController(request, state => render(state));
let pending = 0, logSize=0;
function status(message='',kind='') {
  $('notice').textContent=message;
  $('notice').hidden=!message;
  $('notice').dataset.kind=kind;
}
function render(s) {
  const preview=s.preview;
  $('status').textContent=s.running?'Running':s.busy?'Checking':s.reviewRequired?'Review needed':preview?'Ready':'Not checked';
  $('status').dataset.state=s.running?'running':s.reviewRequired?'error':preview?'ready':'';
  $('preview').disabled=s.busy;
  $('preview').textContent=preview?'Refresh preview':'Preview Inbox';
  $('preview').classList.toggle('primary',!preview||s.reviewRequired);
  const available=!!preview&&!s.busy&&!s.reviewRequired&&preview.inbox>0;
  $('one').disabled=!available;$('all').disabled=!available;
  $('all').textContent=preview?.inbox?'Import all '+preview.inbox:'Import all';
  $('all').classList.toggle('primary',available);
  $('stop').hidden=!s.running;$('stop').disabled=s.stopRequested;
  $('remaining').textContent=preview?.inbox??'—';
  $('moved').textContent=s.done;
  const pct=s.goal?Math.floor(Math.min(s.done/s.goal,1)*100):0;
  $('percent').textContent=s.goal?pct+'%':'—';
  $('progress-fill').style.width=pct+'%';$('progress').setAttribute('aria-valuenow',pct);
  $('progress-label').textContent=s.progressLabel;
  $('progress-count').textContent=s.goal?s.done+' of '+s.goal:'';
  $('last-check').textContent=s.checkedAt?'Checked '+new Intl.DateTimeFormat('en-ZA',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Johannesburg'}).format(new Date(s.checkedAt)):'';
  $('destination').textContent=preview?.destination||'Notion Thought Tracker + Todoist project';
  $('preview-list').replaceChildren();
  if(!preview?.sample?.length){
    const li=document.createElement('li');li.className='empty';
    li.textContent=preview?.inbox===0?'Inbox is empty.':preview?'No sample returned.':'No preview loaded.';
    $('preview-list').append(li);
  }else for(const item of preview.sample){
    const li=document.createElement('li'),name=document.createElement('span'),meta=document.createElement('span');
    name.textContent=item.title;meta.textContent=item.tasksIncludingSubtasks>1?item.tasksIncludingSubtasks+' incl. subtasks':'1 task';li.append(name,meta);$('preview-list').append(li);
  }
  status(s.notice,s.noticeKind);
  if(logSize!==s.logs.length || s.logs.length===0){
    $('log').replaceChildren();
    if(!s.logs.length){const p=document.createElement('p');p.className='muted';p.textContent='No operations recorded in this session.';$('log').append(p)}
    for(const entry of s.logs){
      const row=document.createElement('div'),time=document.createElement('time'),text=document.createElement('span');
      row.className='log-row';row.dataset.kind=entry.kind||'';
      time.textContent=new Intl.DateTimeFormat('en-ZA',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZone:'Africa/Johannesburg'}).format(new Date(entry.at));
      text.textContent=entry.message;row.append(time,text);$('log').append(row);
    }
    logSize=s.logs.length;
    $('log-count').textContent=logSize+' '+(logSize===1?'entry':'entries');
    $('clear-log').disabled=!logSize;
  }
}
function confirm(count){
  const s=controller.state;
  if(s.busy||s.reviewRequired||!s.preview||count<1)return;
  pending=count;
  $('confirm-title').textContent=count===1?'Import one task?':'Import '+count+' tasks?';
  $('confirm-text').textContent='The Worker will import each task into Notion and move its Todoist original. Keep this page open. A run stops if a response is uncertain.';
  $('confirm-run').textContent=count===1?'Import one':'Import '+count;
  $('confirm').showModal();
}
$('preview').addEventListener('click',()=>controller.preview());
$('one').addEventListener('click',()=>confirm(1));
$('all').addEventListener('click',()=>confirm(controller.state.preview?.inbox||0));
$('stop').addEventListener('click',()=>controller.stop());
$('clear-log').addEventListener('click',()=>controller.clearLog());
$('cancel').addEventListener('click',()=>$('confirm').close());
$('confirm-run').addEventListener('click',()=>{$('confirm').close();controller.run(pending)});
$('theme').addEventListener('click',()=>{
  const root=document.documentElement,light=root.dataset.theme!=='light';
  root.dataset.theme=light?'light':'dark';$('theme').textContent=light?'Dark mode':'Light mode';
  $('theme').setAttribute('aria-label','Switch to '+(light?'dark':'light')+' mode');
  try{localStorage.setItem('automation-theme',root.dataset.theme)}catch{}
});
try{const previous=localStorage.getItem('automation-theme');if(previous==='light'){$('theme').click()}}catch{}
render(controller.state);
