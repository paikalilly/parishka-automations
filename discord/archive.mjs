import fs from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {api,guild,identity} from './api.mjs'

const clean=s=>s.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g,'-').replace(/^[. ]+|[. ]+$/g,'').replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i,'_$&').slice(0,60)||'Untitled'
const stamp=id=>new Date(Number(BigInt(id)>>22n)+1420070400000).toISOString()
const local=t=>new Date(Date.parse(t)+7200000).toISOString().slice(0,-1)+'+02:00'
const day=t=>{
 const d=new Date(local(t).slice(0,10)+'T00:00Z'), th=new Date(d)
 th.setUTCDate(d.getUTCDate()+4-(d.getUTCDay()||7))
 const week=Math.ceil(((th-Date.UTC(th.getUTCFullYear(),0,1))/86400000+1)/7)
 const fmt=o=>d.toLocaleDateString('en-GB',{timeZone:'UTC',...o})
 return local(t).slice(0,7).replace('-','')+' · '+d.getUTCDate()+' '+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]+' · '+fmt({weekday:'long'})+' '+String(week).padStart(2,'0')
}
const hash=b=>createHash('sha256').update(b).digest('hex')
const read=async p=>fs.readFile(p).catch(e=>{if(e.code!=='ENOENT')throw e})
const link=n=>'[[Discord Archive/'+n.path.slice(0,-3)+'|'+clean(n.name)+']]'
const order=(a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1
async function threads(c){
 const found=[]
 for(const kind of c.type===0?['public','private','joined']:['public']){
  let cursor=''
  while(true){
   const route=kind==='joined'?'users/@me/threads/archived/private':'threads/archived/'+kind
   let page
   try {page=await api('channels/'+c.id+'/'+route+'?limit=100'+cursor)}
   catch(e){
    if(e.status!==403||kind!=='private')throw e
    // End this pagination loop so the next route lists joined private threads.
    console.warn('Limited to joined private threads in '+c.id)
    break
   }
   found.push(...page.threads)
   if(!page.has_more)break
   const last=page.threads.at(-1)
   const next='&before='+encodeURIComponent(kind==='joined'?last.id:last.thread_metadata.archive_timestamp)
   if(next===cursor)throw Error('Thread pagination stalled')
   cursor=next
  }
 }
 return found
}
async function messages(n){
 let downloaded=false
 const ids=Object.keys(n.messages).sort((a,b)=>order({id:a},{id:b}))
 const stop=ids.at(-101)
 let before=''
 while(true){
  const page=await api('channels/'+n.id+'/messages?limit=100'+before)
  for(const m of page){
   if(m.author.id===appId||m.type===6)continue
   const old=n.messages[m.id], files={...old?.files}
   for(const a of m.attachments){
    const url=new URL(a.url)
    if(url.protocol!=='https:'||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname))throw Error('Unexpected attachment host')
    const filename=clean(a.filename), path='Attachments/'+a.id+'-'+filename
    let bytes=await read(path)
    if(!bytes){
     const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(180000)})
     if(!r.ok)throw Error('Attachment download failed '+r.status)
     bytes=Buffer.from(await r.arrayBuffer())
     if(bytes.length!==a.size)throw Error('Incomplete file')
     await fs.writeFile(path,bytes,{flag:'wx'})
     downloaded=true
    }
    if(bytes.length!==a.size)throw Error('Attachment mismatch')
    files[a.id]={path,name:a.filename,digest:hash(bytes)}
   }
   n.messages[m.id]={id:m.id,time:m.timestamp,author:m.member?.nick||m.author.global_name||m.author.username,text:m.content,files,reply:m.message_reference?.message_id}
  }
  if(page.length<100||stop&&BigInt(page.at(-1).id)<=BigInt(stop))break
  before='&before='+page.at(-1).id
 }
 return downloaded
}
const appId='1580003084501909548'
export async function archive(scope){
 await identity()
 const channels=await api('guilds/'+guild+'/channels')
 const active=(await api('guilds/'+guild+'/threads/active')).threads
 if(scope!=='all'&&!channels.some(c=>c.id===scope)){
  if(!/^\d{16,20}$/.test(scope))throw Error('Invalid scope')
  const t=await api('channels/'+scope)
  if(t.guild_id!==guild||![10,11,12].includes(t.type))throw Error('Unknown thread')
  scope=t.parent_id
 }
 const selected=channels.filter(c=>[0,2,5,13,15,16].includes(c.type)&&(scope==='all'||c.id===scope))
 if(!selected.length)throw Error('No visible channel')
 const state='Archive state.json', previous=await read(state)
 if(!previous&&(await fs.readdir('.')).length)throw Error('Existing archive has no state. Refusing to overwrite.')
 const db=previous?JSON.parse(previous):{created:new Date().toISOString(),notes:{},digests:{}}
 const notes=db.notes
 for(const [path,digest] of Object.entries(db.digests)){
  const data=await read(path)
  if(!data||hash(data)!==digest)throw Error('Archive note changed outside Discord. Stopped to retain both copies.')
 }
 await fs.mkdir('Attachments',{recursive:true})
 let restored=false
 const update=async(c,parent,folder)=>{
  const n=notes[c.id]??={id:c.id,messages:{}}
  Object.assign(n,{name:c.name,parent,folder})
  if(![15,16].includes(c.type)&&await messages(n))restored=true
  n.synced=new Date().toISOString()
 }
 for(const c of selected){
  const folder=clean(channels.find(p=>p.id===c.parent_id)?.name||'Uncategorised')
  await update(c,null,folder)
  if([2,13].includes(c.type))continue
  const ts=[...active.filter(t=>t.parent_id===c.id),...await threads(c)]
  for(const t of new Map(ts.map(t=>[t.id,t])).values())await update(t,c.id,folder)
 }
 const all=Object.values(notes), taken=new Set(), next={}
 const outputs=new Map()
 for(const n of all){
  if(n.parent)n.folder=notes[n.parent].folder
  const base=n.folder+'/'+(n.parent?'Threads/':'')+clean(n.name)
  n.path=base+'.md'
  if(taken.has(n.path.toLowerCase()))n.path=base+' '+n.id+'.md'
  taken.add(n.path.toLowerCase())
 }
 let index='---\ncreated: '+local(db.created)+'\n---\n# Discord\n'
 let folder=''
 for(const n of all.filter(n=>!n.parent).sort((a,b)=>a.folder.localeCompare(b.folder))){
  if(folder!==n.folder){folder=n.folder;index+='\n## '+folder+'\n'}
  index+='- '+link(n)+' · '+local(n.synced).slice(0,16).replace('T',' ')+'\n'
  for(const t of all.filter(t=>t.parent===n.id))index+='  - '+link(t)+' · '+local(t.synced).slice(0,16).replace('T',' ')+'\n'
 }
 outputs.set('Discord.md',index)
 for(const n of all){
  const parent=notes[n.parent], children=all.filter(t=>t.parent===n.id)
  let body='---\nchannel_id: "'+(n.parent||n.id)+'"\n'+(parent?'thread_id: "'+n.id+'"\n':'')+'created: '+local(stamp(n.id))+'\n---\n'
  body+='[[Discord Archive/Discord|Discord]]'+(parent?' / '+link(parent):'')+'\n\n'
  for(const t of children)if(!n.messages[t.id])body+='- '+link(t)+'\n'
  let last=''
  for(const m of Object.values(n.messages).sort(order)){
   const date=day(m.time)
   if(date!==last){body+='\n## [[journal/'+date+'|'+date+']]\n';last=date}
   body+='\n<!-- discord:'+m.id+' -->\n**'+clean(m.author)+'** ['+local(m.time).slice(11,19)+'](https://discord.com/channels/'+guild+'/'+n.id+'/'+m.id+')'
   if(m.reply&&n.messages[m.reply])body+=' [[#^m'+m.reply+'|reply]]'
   body+=' ^m'+m.id+'\n\n'+m.text+'\n'
   for(const f of Object.values(m.files))body+='\n'+(/\.(png|webp|gif|jpe?g|mp3|m4a|mp4|wav|webm|pdf)$/i.test(f.path)?'!':'')+'[[Discord Archive/'+f.path+'|'+clean(f.name)+']]\n'
   if(notes[m.id]?.parent===n.id)body+='\n↳ '+link(notes[m.id])+'\n'
  }
  outputs.set(n.path,body)
 }
 for(const [path,body] of outputs){
  if(!db.digests[path]&&await read(path))throw Error('Unmanaged file in destination')
  await fs.mkdir(path.split('/').slice(0,-1).join('/')||'.',{recursive:true})
  next[path]=hash(body)
  if(next[path]!==db.digests[path])await fs.writeFile(path,body)
 }
 for(const old of Object.keys(db.digests))if(!next[old])await fs.unlink(old)
 // The master index includes last-sync times, even on an unchanged archive.
 const changed=restored||Object.keys({...db.digests,...next}).some(p=>p!=='Discord.md'&&db.digests[p]!==next[p])
 db.digests=next
 await fs.writeFile(state,JSON.stringify(db))
 const expected={...next,[state]:hash(await read(state))}
 for(const n of all)for(const m of Object.values(n.messages))for(const f of Object.values(m.files))expected[f.path]=f.digest
 console.log('Archive contains '+all.length+' channel and thread notes.')
 return {changed,expected,removed:Object.keys(JSON.parse(previous||'{}').digests||{}).filter(p=>!next[p])}
}
