const issuer='https://token.actions.githubusercontent.com'
const audience='https://parishka-discord.paikalilly.workers.dev/fireflies/report'
const repo='paikalilly/parishka-automations'
const ref=repo+'/.github/workflows/fireflies-notes.yml@refs/heads/main'
const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
const decode=s=>JSON.parse(new TextDecoder().decode(bytes(s)))
const ascii=new TextEncoder()
let cache
async function runNumber(request){
 const header=request.headers.get('Authorization')||''
 if(!header.startsWith('Bearer ')||header.length>16384)throw Error()
 const parts=header.slice(7).split('.')
 if(parts.length!==3)throw Error()
 const [h,p,s]=parts,meta=decode(h)
 if(meta.alg!=='RS256'||!meta.kid)throw Error()
 if(!cache||cache.until<Date.now()){
  const res=await fetch(issuer+'/.well-known/jwks',{redirect:'error',signal:AbortSignal.timeout(8000)})
  if(!res.ok)throw Error()
  cache={keys:(await res.json()).keys,until:Date.now()+300000}
 }
 const key=cache.keys.find(k=>k.kid===meta.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'))
 if(!key){cache=null;throw Error()}
 const publicKey=await crypto.subtle.importKey('jwk',key,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify'])
 if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',publicKey,bytes(s),ascii.encode(h+'.'+p)))throw Error()
 const c=decode(p),now=Math.floor(Date.now()/1000)
 if(c.iss!==issuer||c.aud!==audience||c.repository!==repo||c.ref!=='refs/heads/main'||
  c.workflow_ref!==ref||c.event_name!=='workflow_dispatch'||String(c.run_attempt)!=='1'||
  !Number.isFinite(c.exp)||c.exp<=now||!Number.isFinite(c.iat)||c.iat>now+30||
  (c.nbf!=null&&c.nbf>now+30)||!/^\d{1,18}$/.test(String(c.run_id)))throw Error()
 return String(c.run_id)
}
export const tracker=(env,id)=>env.REPLIES.get(env.REPLIES.idFromName('report:'+id))
export async function receiveReport(req,env){
 try{
  const id=await runNumber(req)
  const data=await req.text()
  if(data.length>2000000)throw Error()
  return await tracker(env,id).fetch('https://internal/report',{method:'POST',body:data})
 }catch{return new Response(null,{status:403})}
}

export const descriptions={
 soundbites:'Exporting soundbites',
 anomalies:'Looking for missing notes, summaries and clips',
 review:'Checking meetings for manual review'
}
export const isReport=k=>Object.hasOwn(descriptions,k)
const size=4
const clean=s=>String(s).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\\<>*_~\x60#@[\]()|]/g,' ').replace(/\s+/g,' ').trim()
export async function saveReport(store,data){
 const state=await store.get('state')
 if(!state||!isReport(state.scope)||data.scope!==state.scope||!Array.isArray(data.rows)||await store.get('info'))
  return new Response(null,{status:409})
 const {scope,meetings,total,exported,linked,rows}=data
 if(![meetings,total,exported,linked].every(v=>Number.isSafeInteger(v)&&v>=0)||rows.length>meetings||
  rows.some(r=>!/^[\w-]{4,128}$/.test(r.id)||!Number.isSafeInteger(r.ms)||!Number.isSafeInteger(r.clips)))
  return new Response(null,{status:400})
 const info={scope,owner:state.owner,id:state.id,count:rows.length,meetings,total,exported,linked,
  pages:Math.max(1,Math.ceil(rows.length/size)),expires:Date.now()+3600000}
 const pages={}
 for(let i=0;i<info.pages;i++)pages['page'+i]=rows.slice(size*i,size*i+size)
 for(let i=0;i<info.pages;i+=100)await store.put(Object.fromEntries(Object.entries(pages).slice(i,i+100)))
 await store.put('info',info)
 return new Response(null,{status:204})
}
export async function page(store,owner,number=0){
 const info=await store.get('info')
 if(!info||info.owner!==owner||info.expires<Date.now()||!Number.isSafeInteger(number)||number<0||number>=info.pages)return null
 const {scope,id,count,meetings,total,exported,linked,pages}=info
 let text
 if(scope==='review')text='**Manual review · '+count+' of '+meetings+' meetings**\n'+
  (count?'Text and your existing clips matched. Full recordings stay in Fireflies. Open the titles and decide what to keep before deleting anything yourself.':'No matches yet. Choose Review anomalies for details.')+
  ' Nothing was deleted.'
 else if(scope==='anomalies')text='**Anomalies · '+count+' of '+meetings+' meetings**\n'+(count?'Newest first. Open the title to review the source.':'No outstanding issues found.')
 else text='**Soundbites · '+total+' found**\n'+exported+' saved · '+linked+' linked · '+count+' meetings need attention.'+
  (count?'\nFor missing notes, sync text and then export again to link saved clips.':'')
 if(!meetings)text='No Fireflies meetings found since the command went live.'
 for(const r of await store.get('page'+number)){
  const when=new Date(r.ms+7200000).toISOString().slice(0,16).replace('T',' ')
  const title=clean(r.title).slice(0,76)||'Untitled meeting'
  const line=scope==='review'?(r.clips?r.clips+' saved clip'+(r.clips===1?'':'s'):'No clips saved · check audio first'):clean(r.reason).slice(0,115)
  text+='\n\n['+title+'](<https://app.fireflies.ai/view/'+r.id+'>)\n'+when+' SAST · '+line
 }
 const components=[]
 if(pages>1){
  text+='\n\nPage '+(number+1)+' of '+pages
  const button=(label,index)=>({type:2,style:2,custom_id:'ffpage:'+id+':'+Math.max(0,index),label,disabled:index<0||index>=pages})
  components.push({type:1,components:[button('Previous',number-1),button('Next',number+1)]})
 }
 return {content:text,components,allowed_mentions:{parse:[]}}
}
