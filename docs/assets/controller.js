/* UI-independent transfer controller. Every write starts via an explicit call. */
export function validatePreview(value) {
  if(!value||!Number.isSafeInteger(value.inbox)||value.inbox<0||typeof value.destination!=='string'||!value.destination.trim()||!Array.isArray(value.sample))
    throw Error('Unexpected Worker preview. No imports started.');
  if(value.sample.some(t=>!t||typeof t.title!=='string'||!Number.isSafeInteger(t.tasksIncludingSubtasks)||t.tasksIncludingSubtasks<1))
    throw Error('Unexpected task sample. No imports started.');
  return value;
}
export function createController(api,onChange=()=>{}, options={}) {
  const pause=options.pause|| (ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const state={preview:null,busy:false,running:false,stopRequested:false,reviewRequired:false,done:0,goal:0,checkedAt:null,notice:'',noticeKind:'',progressLabel:'Preview the Inbox to begin.',logs:[]};
  const emit=()=>onChange(state);
  const notify=(notice,noticeKind='')=>{state.notice=notice;state.noticeKind=noticeKind;};
  const log=(message,kind='')=>{state.logs.unshift({message,kind,at:new Date().toISOString()});};
  async function load() {
    const v=validatePreview(await api('preview','GET'));
    state.preview=v;state.checkedAt=new Date().toISOString();state.reviewRequired=false;
    return v;
  }
  async function preview() {
    if(state.busy)return;
    state.busy=true;notify('Checking the Inbox.');emit();
    try {
      await load();log('Preview: '+state.preview.inbox+' in the Inbox. No writes.','ok');
      notify('Preview complete. No tasks moved.','ok');state.progressLabel='Review the sample, then choose an import action.';
    } catch(e) {
      state.reviewRequired=true;notify(e.message,'error');log('Preview failed: '+e.message,'error');
    } finally {state.busy=false;emit();}
  }
  async function run(limit) {
    if(state.busy||state.reviewRequired||!state.preview||!Number.isSafeInteger(limit)||limit<1||limit>state.preview.inbox)return;
    state.busy=true;state.running=true;state.stopRequested=false;state.done=0;state.goal=limit;
    notify('Checking the Inbox before starting.');emit();
    try {
      const expected=state.preview.inbox,sample=JSON.stringify(state.preview.sample);
      const first=await load();
      if(first.inbox!==expected||JSON.stringify(first.sample)!==sample)throw Error('Inbox changed since the preview. Review the refreshed sample and confirm a new run.');
      log('Run started; maximum '+limit+' tasks.');
      while(state.done<state.goal&&!state.stopRequested&&state.preview.inbox>0) {
        const previous=state.preview.inbox;state.progressLabel='Importing the next task…';emit();
        const result=await api('import','POST');
        if(!result||!Array.isArray(result.moved)||result.moved.length!==1||!result.moved.every(x=>typeof x==='string'&&x.length>0)||!Number.isSafeInteger(result.remaining)||result.remaining!==previous-1)
          throw Error('Worker returned an unexpected move result. Check both apps before retrying.');
        state.done++;state.preview={...state.preview,inbox:result.remaining,sample:[]};
        log('Moved '+result.moved[0]+' · '+result.remaining+' remaining.','ok');emit();
        if(state.done<state.goal&&!state.stopRequested)await pause(350);
      }
      const ended=state.stopRequested?'Stopped':'Run complete';
      log(ended+': '+state.done+' successful moves.','ok');notify(ended+'. '+state.done+' task(s) moved according to Worker.','ok');state.progressLabel=ended+'.';
      try{await load()}catch(e){state.reviewRequired=true;notify('Run ended but final preview failed. Refresh before another import.','error');log(e.message,'error')}
    }catch(e){
      state.reviewRequired=true;notify(e.message+' Inspect Todoist and Notion before refreshing or retrying.','error');log('Run halted: '+e.message,'error');state.progressLabel='Run halted; review required.';
    }finally{state.busy=false;state.running=false;state.stopRequested=false;emit()}
  }
  return {state,preview,run,stop(){if(state.running){state.stopRequested=true;notify('Stopping after the current request.');emit()}},clearLog(){state.logs=[];emit()}};
}
