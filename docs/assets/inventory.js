const get=id=>document.getElementById(id);
const table=get('scroll-table'), message=get('inventory-message');
const storage=get('storage-state'),coverage=get('coverage');
const dialog=get('rename-dialog'), input=get('new-name');
const format=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',
  hour:'2-digit',minute:'2-digit',timeZone:'Africa/Johannesburg'});
const date=value=>value?format.format(new Date(value)):'—';
let rows=[], revision, filtered=false, editing, loading=false, saving=false;
function add(parent,tag,text,cls) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.textContent=text;
  parent.append(node);
  return node;
}
function preview(){
  const stem=input.value.trim()+' - '+editing.id;
  get('file-preview').textContent=stem+'.mp3\n'+stem+'.json';
}
function select(row){
  if(saving||loading)return;
  editing=row;
  get('old-name').textContent=row.title+' · '+date(row.date);
  input.value=row.title;
  preview();
  dialog.showModal();
  input.select();
}
function advice(row){
  const issues=row.issues.join(' · ');
  const missing=[];
  if(row.recording==='0')missing.push('recording');
  if(row.transcript==='0')missing.push('transcript');
  if(row.summary==='0')missing.push('summary');
  const gap=missing.length?'Missing '+missing.join(' and ')+'.':'';
  if(row.absent)return ['Review the R2 copy', 'This meeting was absent from the last Fireflies scan. '+gap];
  if(!issues)return ['Checks passed',''];
  if(/Duplicate|Check file names/i.test(issues))
    return ['Keep in Fireflies','Check for duplicate or mismatched file names in R2.'];
  if(!row.moved){
    const both=issues.includes('MP3 pending')&&issues.includes('JSON pending');
    const detail=both?'Neither file has been copied.':issues.includes('MP3 pending')?
      'The recording has not been copied.':issues.includes('JSON pending')?
      'The meeting text has not been copied.':'The R2 files could not be verified.';
    return ['Keep in Fireflies', detail+' '+gap];
  }
  if(/duration/i.test(issues))
    return ['Check the length','Keep the original. Play the R2 recording to the end and compare it with Fireflies. '+issues+'.'];
  if(/playback/i.test(issues))
    return ['Keep in Fireflies','The R2 copy failed a playback check. Listen to the original before replacing the copy.'];
  if(gap&&row.recording==='✓✓'&&[row.transcript,row.summary].every(v=>v==='0'||v==='✓✓')&&
     row.issues.every(s=>/^Missing (transcript|summary)/i.test(s)))
    return ['Review in Fireflies',gap+' Check the meeting before removing the original.'];
  return ['Keep in Fireflies',issues+'. Check the archived files against the original.'];
}
function render(){
  const body=get('meetings');
  const anomalies=rows.filter(r=>r.issues.length);
  get('all-rows').textContent='Inventory · '+rows.length;
  get('only-issues').textContent='Anomalies · '+anomalies.length;
  get('all-rows').setAttribute('aria-pressed',String(!filtered));
  get('only-issues').setAttribute('aria-pressed',String(filtered));
  get('review-guide').textContent=filtered?
    'Keep these originals while you review them. Open a meeting title to check it in Fireflies.':
    'Each row is a meeting. Choose Anomalies to see what needs attention before you remove anything from Fireflies.';
  const fragment=document.createDocumentFragment();
  for(const r of filtered?anomalies:rows){
    const tr=add(fragment,'tr','');
    const title=add(tr,'th','');
    title.scope='row';
    add(title,'small',date(r.date)+' SAST');
    if(/^\w{3,9} \d{1,2},\s*\d{1,2}:\d{2}/.test(r.title))add(title,'span','Title · ','title-prefix');
    const name=add(title,r.absent?'span':'a',r.title);
    if(!r.absent){
      name.href='https://app.fireflies.ai/view/'+encodeURIComponent(r.id);
      name.target='_blank';
      name.rel='noopener noreferrer';
    }
    for(const key of ['recording','transcript','summary']){
      const value=r[key];
      const mark=add(tr,'td',value,'tick '+(value==='✓✓'?'matched':value==='0'?'missing':''));
      mark.dataset.label=key;
      mark.setAttribute('aria-label',key+' '+({'✓✓':'matched in R2','0':'missing','✓':'in Fireflies','—':'unknown'}[value]));
    }
    add(tr,'td',r.moved?date(r.moved)+(r.estimated?' (estimated)':''):'Unconfirmed','moved');
    const [action,detail]=advice(r);
    const review=add(tr,'td','','review');
    add(review,'strong',action,r.issues.length?'issue':'matched-label');
    if(detail)add(review,'p',detail);
    if(r.rename){
      const button=add(review,'button','Rename R2 files','rename');
      button.type='button';
      button.setAttribute('aria-label','Rename '+r.title);
      button.onclick=()=>select(r);
    }
  }
  if(filtered&&!anomalies.length)add(add(fragment,'tr',''),'td','No anomalies in the saved inventory.').colSpan=6;
  body.replaceChildren(fragment);
}
for(const [id,show] of [['all-rows',false],['only-issues',true]]){
  get(id).onclick=()=>{
    filtered=show;
    render();
    table.scrollTop=0;
    if(matchMedia('(max-width:760px)').matches)get('archive-panel').scrollIntoView({block:'start'});
  };
}
export async function refreshInventory(notice=''){
  if(loading||saving||dialog.open)return;
  loading=true;
  storage.textContent='Checking archived files…';
  if(!rows.length)coverage.textContent='Reading the saved scan time…';
  try{
    const response=await fetch('/api/fireflies/inventory',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)});
    if(response.status===401){location.reload();return}
    if(!response.ok)throw Error();
    const data=await response.json();
    const changed=revision!==data.revision;
    rows=data.rows;
    revision=data.revision;
    const offset=table.scrollTop;
    render();
    if(!changed)table.scrollTop=offset;
    const pairs=rows.filter(row=>row.moved).length;
    const time=new Intl.DateTimeFormat('en-GB',{timeStyle:'medium',timeZone:'Africa/Johannesburg'}).format(new Date());
    storage.textContent='R2 · Both files found for '+pairs+' of '+rows.length+' meetings at '+time+' SAST';
    coverage.textContent='Fireflies · Last scan '+date(data.through||data.scanned)+' SAST';
    table.hidden=false;
    message.textContent=notice;
  }catch{
    storage.textContent='Could not check R2. Refresh to retry.';
    if(!rows.length)coverage.textContent='Scan time unavailable';
    message.textContent=notice+(rows.length?' Showing the previous inventory.':'');
  }finally{loading=false}
}
input.oninput=preview;
get('cancel-rename').onclick=()=>dialog.close();
get('rename-form').onsubmit=async event=>{
  event.preventDefault();
  if(saving||!editing)return;
  const body=JSON.stringify({id:editing.id,name:input.value.trim(),confirm:true,revision});
  saving=true;
  dialog.close();
  message.textContent='Copying and verifying both files in R2…';
  let notice='Rename unconfirmed. Check both names in R2 before trying again.';
  try{
    const response=await fetch('/api/fireflies/rename',{method:'POST',body,redirect:'error',
      headers:{'Content-Type':'application/json','X-Automation-Request':'1'}});
    if(response.status===401){location.reload();return}
    const data=await response.json();
    if(response.ok&&data.renamed)notice='Both R2 files were verified and renamed.';
    else if(data.error)notice=data.error;
  }catch{}finally{
    saving=false;
    editing=null;
  }
  await refreshInventory(notice);
};
