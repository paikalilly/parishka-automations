const app = '1580003084501909548'
const key = '761264754a517f8129e2bea3df9ee315501f04617f6c226e2de7319c6f1824fa'
const bytes = hex => Uint8Array.from(hex.match(/../g), p => parseInt(p,16))
const reply = content => Response.json({type:4,data:{flags:68,content}})
const syncText='fireflies:sync-text:v1'
const firefliesMenu=()=>Response.json({type:4,data:{
 flags:68,content:'**Fireflies**\nSync outstanding meetings to Obsidian. Only meetings that started after this command went live are included.',
 components:[{type:1,components:[
  {type:2,style:1,custom_id:syncText,label:'Sync transcripts & summaries'},
  {type:2,style:5,url:'https://automations.parishka.com/#recordings',label:'View R2 inventory'}
 ]}]
}})
export default {
 async fetch(req,env,ctx) {
  if(req.method!=='POST'||new URL(req.url).pathname!='/discord') return new Response('Not found',{status:404})
  const t=req.headers.get('x-signature-timestamp'), sig=req.headers.get('x-signature-ed25519')
  const body=await req.text()
  if(!/^\d{10}$/.test(t)||Math.abs(Date.now()/1000-Number(t))>300||!/^[a-f0-9]{128}$/i.test(sig)||
    !await crypto.subtle.verify('Ed25519',await crypto.subtle.importKey('raw',bytes(key),'Ed25519',false,['verify']),bytes(sig),new TextEncoder().encode(t+body)))
    return new Response('Invalid signature',{status:401})
  const i=JSON.parse(body)
  if(i.type===1) return Response.json({type:1})
  if(i.application_id!==app||i.guild_id!=='765724549676269598'||!(BigInt(i.member?.permissions||0)&8n))
    return reply('Only a server administrator can push this archive.')
  if(i.type===2&&i.data.name==='fireflies')return firefliesMenu()
  const text=i.type===3&&i.data.component_type===2&&i.data.custom_id===syncText&&i.message?.author?.id===app
  if(!text&&(i.type!==2||i.data.name!=='obsidian'))return reply('Unknown command.')
  if(!env.ACTIONS_TOKEN) return reply('The GitHub connection is missing.')
  const scope=text?'fireflies':i.data.options?.[0]?.value==='all'?'all':i.channel_id
  ctx.waitUntil(dispatch(env,i,scope))
  return reply(text?'Requesting your Fireflies text sync…':'Sending to Obsidian…')
 }
}

const actions='https://github.com/paikalilly/parishka-automations/actions/'
const link=(label,id)=>'['+label+'](<'+actions+(id?'runs/'+id:'workflows/discord.yml')+'>)'
const failed=id=>'Sync failed. '+link('View error',id)
async function dispatch(env,i,scope){
 const text=scope==='fireflies'
 const workflow=text?'fireflies-notes.yml':'discord.yml'
 const statusLink='[View status](<'+actions+'workflows/'+workflow+'>)'
 let message='Could not confirm sync. '+statusLink
 try {
  // Start the requested import directly, independently of the reply tracker.
  const r=await fetch('https://api.github.com/repos/paikalilly/parishka-automations/actions/workflows/'+workflow+'/dispatches',{
   method:'POST',redirect:'manual',
   headers:{Authorization:'Bearer '+env.ACTIONS_TOKEN,'User-Agent':'parishka-discord',
    'Content-Type':'application/json','X-GitHub-Api-Version':'2026-03-10'},
   body:JSON.stringify({ref:'main',inputs:{scope,server:i.guild_id}})
  })
  console.log('GitHub dispatch HTTP',r.status)
  if(!r.ok)message='Sync failed (GitHub '+r.status+'). '+statusLink
  else {
   message='Sync requested. '+statusLink
   const id=r.status===204?null:(await r.json()).workflow_run_id
   if(Number.isSafeInteger(id)){
    message='Sync requested. '+link('View status',id)
    const tracker=env.REPLIES.get(env.REPLIES.idFromName(i.id))
    const ack=await tracker.fetch('https://internal/start',{
     method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({token:i.token,id,text})
    })
    if(ack.ok)return
   }
  }
 }catch(e){console.warn('Dispatch or reply tracking could not be confirmed',e.name)}
 // Never replay a dispatch when only the acknowledgement failed.
 for(const delay of [600,1800,3500]){
  await new Promise(resolve=>setTimeout(resolve,delay))
  try{await edit(i.token,message);return}catch{}
 }
}
async function edit(token,content){
 const r=await fetch('https://discord.com/api/v10/webhooks/'+app+'/'+encodeURIComponent(token)+'/messages/@original',{
  method:'PATCH',redirect:'manual',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({content,flags:4,embeds:[],allowed_mentions:{parse:[]}}),
  signal:AbortSignal.timeout(6000)
 })
 if(!r.ok)throw Error('Discord reply unavailable')
}

// One short-lived tracker per command. The Discord token never goes to GitHub.
export class ArchiveReply {
 constructor(ctx,env){this.store=ctx.storage;this.env=env}
 async github(path){
  const r=await fetch('https://api.github.com/repos/paikalilly/parishka-automations/actions/'+path,{
   method:'GET',redirect:'manual',signal:AbortSignal.timeout(8000),
   headers:{Authorization:'Bearer '+this.env.ACTIONS_TOKEN,'User-Agent':'parishka-discord',
    'X-GitHub-Api-Version':'2026-03-10','Content-Type':'application/json','Cache-Control':'no-cache'},
  })
  if(!r.ok)return null
  return r.status===204?{}:r.json()
 }
 async fetch(req){
  const {token,id,text}=await req.json()
  if(!Number.isSafeInteger(id))return new Response('Missing run ID',{status:400})
  const start=Date.now()
  await this.store.put('state',{id,token,start,text:!!text,deadline:start+14*60000})
  await this.store.setAlarm(start+8000)
  return new Response('OK')
 }
 async alarm(){
  const state=await this.store.get('state')
  if(!state){await this.store.deleteAll();return}
  const {id,token,start,deadline}=state
  const now=Date.now()
  if(now>=start+885000){await this.store.deleteAll();return}
  // Schedule cleanup even when a remote API times out.
  await this.store.setAlarm(now+15000)
  let message=state.message
  if(!message&&id){
   try{
    const run=await this.github('runs/'+id)
    if(run?.status==='completed'){
     if(run.conclusion==='success'){
      const jobs=await this.github('runs/'+id+'/attempts/'+run.run_attempt+'/jobs')
      const steps=jobs?.jobs?.flatMap(job=>job.steps||[])||[]
      if(steps.some(s=>s.name==='Outstanding Fireflies items'&&s.conclusion==='success'))
       message='Some meetings still need text or review. Use Sync again when Fireflies has finished processing.'
      else if(steps.some(s=>s.name==='Nothing new to sync'&&s.conclusion==='success'))message='Nothing new to sync.'
      else if(steps.some(s=>s.name==='Verify Obsidian delivery'&&s.conclusion==='success'))message='Synced to Obsidian.'
     }else message=run.conclusion==='cancelled'?'Sync cancelled.':failed(id)
    }else if(run&&now>=deadline)message='Still syncing… '+link('View status',id)
    else if(run&&state.text&&state.lastStatus!==run.status){
     await edit(token,(run.status==='in_progress'?'Syncing Fireflies text with Obsidian… ':'Waiting for GitHub… ')+link('View progress',id))
     state.lastStatus=run.status
     await this.store.put('state',state)
    }
   }catch{ /* Retry the status lookup, never the import. */ }
  }
  if(!message&&(!id||now>=deadline))message='Could not confirm sync. '+link('View status',id)
  if(!message){
   await this.store.setAlarm(now+(now-start<90000?6000:20000))
   return
  }
  try{await edit(token,message)}catch{return}
  await this.store.deleteAll()
  await this.store.deleteAlarm()
 }
}
