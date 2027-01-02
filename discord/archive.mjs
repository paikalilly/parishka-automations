import fs from 'node:fs/promises'
import {posix as path} from 'node:path'
import {createHash} from 'node:crypto'
import {api,app,guild,identity} from './api.mjs'
import {syncLog,boundary} from './sync-log.mjs'
import {appendDaily,local,day} from './daily.mjs'

export const archiveRoot='01 archive/discord'
// Isolate incoming assets so a single screenshot never selects the image
// library, Fireflies audio or existing project media for synchronisation.
const assetLink=f=>'vault/assets/discord/'+f.path
const assetFile=f=>path.relative(archiveRoot,assetLink(f))
function attachmentLink(f){
 const embed=/\.(png|webp|gif|jpe?g|bmp|avif|svg|mp3|ogg|m4a|flac|mp4|wav|webm|mov|mkv|pdf)$/i.test(f.path)
 return (embed?'!':'')+'[['+assetLink(f)+(embed?'':'|'+clean(f.name))+']]'
}
const threadFolder=parent=>parent.path.slice(0,-3)+' threads'
const clean=s=>s.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g,'-').replace(/^[. ]+|[. ]+$/g,'').replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i,'_$&').slice(0,60)||'Untitled'
const stamp=id=>new Date(Number(BigInt(id)>>22n)+1420070400000).toISOString()
const hash=b=>createHash('sha256').update(b).digest('hex')
const read=async p=>fs.readFile(p).catch(e=>{if(e.code!=='ENOENT')throw e})
const link=(n,id)=>'[['+archiveRoot+'/'+n.path.slice(0,-3)+(id?'#^m'+id:'')+'|'+clean(n.name)+']]'
const location=(folder,name)=>folder?folder+'/'+name:name
const dateLabel=t=>new Date(local(t).slice(0,10)+'T00:00Z').toLocaleDateString('en-GB',{
 timeZone:'UTC',day:'numeric',month:'short',year:'numeric'
})
const authorLabel=s=>s.replace(/([\\*_\[\]~<>#|])/g,'\\$1')
function attachmentName(a){
 const ext=a.filename.match(/\.[a-z0-9]{1,12}$/i)?.[0]||''
 return a.id+'-'+clean(a.filename.slice(0,a.filename.length-ext.length))+ext
}
const order=(a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1
function completeImage(bytes,a){
 if(!a.width||!a.height||bytes.length<45)return false
 if(a.content_type==='image/png'){
  return bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
   bytes.readUInt32BE(16)===a.width&&bytes.readUInt32BE(20)===a.height&&
   bytes.subarray(-12).toString('hex')==='0000000049454e44ae426082'
 }
 if(a.content_type==='image/jpeg')return bytes.readUInt16BE(0)===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9
 if(a.content_type==='image/webp')return bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length
 return false
}
async function download(url,a){
 let candidate
 for(let attempt=0;attempt<3;attempt++){
  const accept=a.content_type==='image/webp'?'image/webp,image/*;q=0.8,*/*;q=0.5':'*/*'
  const r=await fetch(url,{redirect:'error',headers:{'Accept-Encoding':'identity','Cache-Control':'no-transform',Accept:accept},signal:AbortSignal.timeout(60000)})
  const type=r.headers.get('content-type')?.split(';')[0]
  const size=r.headers.get('content-length')
  const bytes=Buffer.from(await r.arrayBuffer())
  console.log('Attachment response',r.status,type?.replace(/[^a-z0-9+./-]/gi,'').slice(0,48),size,bytes.length,'expected',a.size,a.content_type)
  if(r.status!==200||type==='text/html'&&a.content_type!=='text/html')continue
  if(!r.headers.has('content-encoding')&&size!==null&&Number(size)!==bytes.length)continue
  const pngSource=type==='image/png'&&a.content_type==='image/webp'
  if(bytes.length===a.size&&!pngSource)return {bytes,type}
  // Only accept a size discrepancy for a complete, repeatable original CDN image.
  if(url.hostname!=='cdn.discordapp.com'||(!pngSource&&type!==a.content_type)||Number(size)!==bytes.length||!completeImage(bytes,{...a,content_type:type}))continue
  if(candidate===hash(bytes)){
   console.log('Attachment verified twice against the original CDN despite a metadata size difference')
   return {bytes,type}
  }
  candidate=hash(bytes)
 }
 throw Error('Cannot verify original attachment')
}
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
// Read only the note header to disambiguate names. Never use note contents
// or archive state to decide which Discord messages belong in this delivery.
async function destination(n,taken){
 const base=location(n.folder,clean(n.name))
 for(let i=1;i<10000;i++){
  const file=base+(i===1?'':' ('+i+')')+'.md'
  if(taken.has(file.toLowerCase()))continue
  const f=await fs.open(file,'r').catch(e=>{if(e.code!=='ENOENT')throw e})
  let fresh=true
  if(f){
   const bytes=Buffer.alloc(512)
   let size
   try{size=(await f.read(bytes,0,bytes.length,0)).bytesRead}finally{await f.close()}
   fresh=size===0
   if(!fresh){
    const header=bytes.subarray(0,size).toString().split(/\r?\n---\r?\n/)[0]
    const field=n.parent?'thread_id':'channel_id'
    if(!new RegExp('^'+field+': *["\x27]?'+n.id+'["\x27]? *\\r?$','m').test(header))continue
   }
  }
  taken.add(file.toLowerCase())
  n.path=file
  n.fresh=fresh
  return
 }
 throw Error('No unique note path')
}

async function messages(n,from,until){
 const lower=boundary(from),upper=boundary(until)
 let before=upper
 while(before>lower){
  const page=await api('channels/'+n.id+'/messages?limit=100&before='+before)
  for(const m of page){
   if(BigInt(m.id)<lower||BigInt(m.id)>=upper||m.author.id===app||m.type===6||m.type===21)continue
   n.messages[m.id]={id:m.id,time:m.timestamp,author:m.member?.nick||m.author.global_name||m.author.username,text:m.content,attachments:m.attachments||[],files:{},reply:m.type===19?m.message_reference?.message_id:undefined,
    thread:m.thread?.id||(m.type===18?m.message_reference?.channel_id:undefined)}
  }
  if(page.length<100)break
  const next=BigInt(page.at(-1).id)
  if(next>=before)throw Error('Discord pagination stalled')
  before=next
 }
}

async function saveAttachments(m,expected){
 for(const a of m.attachments){
  const url=new URL(a.url)
  if(url.protocol!=='https:'||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname))throw Error('Unexpected attachment host')
  const file={name:a.filename,path:attachmentName(a)}
  const {bytes,type}=await download(url,a)
  if(type==='image/png'&&a.content_type==='image/webp')file.path=file.path.replace(/\.webp$/i,'.png')
  const dest=assetFile(file),existing=await read(dest)
  if(existing&&!existing.equals(bytes))throw Error('Attachment name collision')
  if(!existing){
   await fs.mkdir(path.dirname(dest),{recursive:true})
   await fs.writeFile(dest,bytes,{flag:'wx'})
   expected.push([dest,hash(bytes)])
  }
  m.files[a.id]=file
 }
}

// Finish the Discord time window, including log access, before starting
// any Obsidian client. The same batch is used for the actual delivery.
export async function collect(scope,until=Date.now()){
 console.log('Reading Discord channels and active threads')
 await identity()
 const channels=await api('guilds/'+guild+'/channels')
 const active=(await api('guilds/'+guild+'/threads/active')).threads
 if(scope!=='all'&&!channels.some(c=>c.id===scope)){
  if(!/^\d{16,20}$/.test(scope))throw Error('Invalid scope')
  const t=await api('channels/'+scope).catch(e=>{
   if(e.status===403)throw Error('The bot cannot access the selected Discord channel or thread. Check View Channel and thread access. No Obsidian sync started.')
   throw e
  })
  if(t.guild_id!==guild||![10,11,12].includes(t.type))throw Error('Unknown thread')
  scope=t.parent_id
 }
 const log=await syncLog(channels,scope,until)
 const selected=channels.filter(c=>c.id!==log.channel&&[0,2,5,13,15,16].includes(c.type)&&(scope==='all'||c.id===scope))
 if(!selected.length)throw Error('No eligible source channel. The log is excluded.')
 const journals=channels.filter(c=>c.type===0&&c.name==='daily-notes')
 if(journals.length>1&&journals.some(c=>selected.includes(c)))throw Error('Multiple #daily-notes channels. Cannot choose a journal source.')
 const dailyID=journals[0]?.id
 const notes={}
 const update=async(c,parent,folder)=>{
  const n=notes[c.id]={id:c.id,name:c.name,parent,folder,messages:{},from:log.from(parent||c.id)}
  n.daily=(parent||c.id)===dailyID
  if(![15,16].includes(c.type))await messages(n,n.from,until)
 }
 for(const c of selected){
  const category=channels.find(p=>p.id===c.parent_id&&p.type===4)
  const folder=category?clean(category.name):''
  await update(c,null,folder)
  if([2,13].includes(c.type))continue
  console.log('Reading archived threads')
  const ts=[...active.filter(t=>t.parent_id===c.id),...await threads(c)]
  for(const t of new Map(ts.map(t=>[t.id,t])).values())await update(t,c.id,'')
 }
 const all=Object.values(notes)
 const freshThread=n=>n.parent&&Date.parse(stamp(n.id))>=n.from&&Date.parse(stamp(n.id))<until
 let count=0,touched=0,daily=false,regular=false,assets=false
 for(const n of all){
  const batch=Object.values(n.messages)
  count+=batch.length
  if(n.parent&&(batch.length||freshThread(n)))touched++
  if(batch.some(m=>m.attachments.length))assets=true
  if(n.daily){
   if(batch.some(m=>m.text||m.attachments.length||m.reply||n.parent))daily=true
  }else if(batch.length||freshThread(n))regular=true
 }
 const confirm=await log.begin(count,touched)
 return {notes,until,daily,regular,assets,confirm}
}

export async function archive({notes,until,confirm}){
 const all=Object.values(notes)
 const expected=[],appended=[],taken=new Set(['discord.md'])
 for(const n of all){
  if(!n.daily){
   if(n.parent)n.folder=threadFolder(notes[n.parent])
   await destination(n,taken)
  }
  for(const m of Object.values(n.messages))await saveAttachments(m,expected)
 }
 const writing=[]
 for(const n of all)if(n.daily){
  for(const m of Object.values(n.messages)){
   const lines=[]
   const url='https://discord.com/channels/'+guild+'/'+n.id
   if(n.parent)lines.push('↳ ['+clean(n.name)+']('+url+'/'+m.id+')')
   if(m.reply)lines.push('↪ [Reply]('+url+'/'+m.reply+')')
   if(m.text)lines.push(m.text)
   for(const f of Object.values(m.files))lines.push(attachmentLink(f))
   if(lines.length)writing.push({id:m.id,time:m.time,text:lines.join('\n\n')})
  }
 }
 if(writing.length)await appendDaily(archiveRoot,writing.sort(order),appended)
 const origins=new Map(),childrenByID=new Map()
 for(const n of all)if(n.parent){
  if(!childrenByID.has(n.parent))childrenByID.set(n.parent,[])
  childrenByID.get(n.parent).push(n)
 }
 for(const n of all){
  for(const m of Object.values(n.messages)){
   const t=notes[m.thread||m.id]
   if(t?.parent===n.id)origins.set(t.id,m.id)
  }
 }
 for(const n of all){
  if(n.daily)continue
  const parent=notes[n.parent], children=childrenByID.get(n.id)||[]
  const entries=Object.values(n.messages).map(m=>({id:m.id,m}))
  for(const t of children){
   const born=Date.parse(stamp(t.id))
   if(!origins.has(t.id)&&born>=n.from&&born<until)entries.push({id:t.id,standalone:t})
  }
  if(!entries.length&&!(parent&&Date.parse(stamp(n.id))>=n.from&&Date.parse(stamp(n.id))<until))continue
  let body='\n'
  if(n.fresh){
   body='---\nchannel_id: "'+(n.parent||n.id)+'"\n'+(parent?'thread_id: "'+n.id+'"\n':'')+'created: '+local(stamp(n.id))+'\n---\n'
   if(parent){
    const back=origins.has(n.id)?link(parent,origins.get(n.id)):link(parent)
    body+='↩ '+back+'\n'
   }
  }
  for(const {m,standalone} of entries.sort(order)){
   if(standalone){body+='\n'+link(standalone)+'\n';continue}
   const date='[[03 journal/'+day(m.time)+'|'+dateLabel(m.time)+']]'
   if(m.reply&&n.messages[m.reply])body+='\n↪ [[#^m'+m.reply+'|'+authorLabel(n.messages[m.reply].author)+']]\n'
   else if(m.reply)body+='\n↪ [Discord](https://discord.com/channels/'+guild+'/'+n.id+'/'+m.reply+')\n'
   body+='\n**'+authorLabel(m.author)+'** '+date+' '+local(m.time).slice(11,16)+' ^m'+m.id+'\n'
   if(m.text)body+='\n'+m.text+'\n'
   for(const f of Object.values(m.files))body+='\n'+attachmentLink(f)+'\n'
   const thread=notes[m.thread||m.id]
   if(thread?.parent===n.id&&origins.get(thread.id)===m.id)body+='\n'+link(thread)+'\n'
  }
  await fs.mkdir(path.dirname(n.path),{recursive:true})
  const tail=Buffer.from(body)
  await fs.appendFile(n.path,tail)
  appended.push([n.path,tail.length,hash(tail)])
 }
 return {changed:appended.length>0,expected,appended,removed:[],confirm}
}
