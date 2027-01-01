// Manual, text-only delivery. The Fireflies source link is the durable meeting ID.
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {firefliesLaunch} from './api.mjs'

const folder='archive/dialogue/fireflies'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const valid=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(id)
const source=/^> From: https:\/\/app\.fireflies\.ai\/view\/([A-Za-z0-9_-]{4,128})\s*$/m
const missing='> Summary unavailable in Fireflies. Sync again when it is ready.'
const digest=note=>createHash('sha256').update(note).digest('hex')
const pad=n=>String(n).padStart(2,'0')
const stamp=seconds=>{
 const s=Math.floor(seconds)
 if(!Number.isFinite(s)||s<0)throw Error('Invalid sentence timestamp')
 return (s>=3600?Math.floor(s/3600)+':':'')+pad(Math.floor(s/60)%60)+':'+pad(s%60)
}

// Match the original Johannesburg meeting date, journal name and ISO week.
function dateParts(ms){
 const time=new Date(ms+7200000).toISOString().slice(0,16)
 const d=new Date(time.slice(0,10)+'T12:00:00Z')
 const th=new Date(d)
 th.setUTCDate(th.getUTCDate()+4-(th.getUTCDay()||7))
 const week=Math.ceil(((th-Date.UTC(th.getUTCFullYear(),0,1))/86400000+1)/7)
 const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]
 const weekday=d.toLocaleDateString('en-GB',{weekday:'long',timeZone:'UTC'})
 const day=time.slice(0,7).replace('-','')+' · '+d.getUTCDate()+' '+month+' · '+weekday+' '+pad(week)
 return {day,created:time+':00',prefix:time.replace(/[-:]/g,'').replace('T','-')+'_'}
}
function summaryText(summary){
 const s=summary||{}, parts=[]
 const add=(title,value)=>{
  const text=Array.isArray(value)?value.filter(Boolean).map(v=>'- '+v).join('\n'):value
  if(typeof text==='string'&&text.trim())parts.push('#### '+title+'\n\n'+text.trim())
 }
 add('Overview',s.overview||s.short_summary||s.short_overview||s.gist)
 add('Action items',s.action_items)
 add('Keywords',s.keywords)
 const sections=(s.extended_sections||[]).filter(v=>v?.content?.trim())
 for(const item of sections)add(item.title||'Notes',item.content)
 if(!sections.length)add('Notes',s.notes||s.outline||s.shorthand_bullet||s.bullet_gist)
 return parts.join('\n\n')
}
function render(t,ms){
 const date=dateParts(ms)
 const title=String(t.title||'').normalize('NFC').replace(/[<>:"/\\|?*\[\]#^\x00-\x1f]/g,' ')
  .replace(/\s+/g,' ').trim().slice(0,100).replace(/[. ]+$/,'')||'Untitled transcript'
 const turns=[]
 for(const s of t.sentences||[]){
  const text=s.text?.trim()||s.raw_text?.trim()
  if(!text)continue
  const speaker=(s.speaker_name||t.speakers?.find(p=>p.id===s.speaker_id)?.name||'Unknown speaker').replace(/[\r\n]+/g,' ')
  const id=s.speaker_id??speaker
  const last=turns.at(-1)
  if(last&&last.id===id&&last.speaker===speaker)last.parts.push(text)
  else turns.push({id,speaker,time:stamp(s.start_time),parts:[text]})
 }
 if(!turns.length)return null
 const summary=summaryText(t.summary)
 const note=[
  '---','created: "'+date.created+'"','type:','  - transcript','status:','processed:','archived: false',
  'day: "[['+date.day+']]"','---','',
  '> From: https://app.fireflies.ai/view/'+t.id,'',
  '[[#Fireflies summary|Summary]] · [[#Transcript|Transcript]]','',
  '### Fireflies summary','',summary||missing,'','### Transcript','',
  turns.map(g=>'###### '+g.speaker+'\n'+g.time+' '+g.parts.join(' ')).join('\n\n'),''
 ].join('\n')
 if(note.includes('<%')||note.includes('\0'))throw Error('Needs literal text review')
 return {name:date.prefix+title,summary,note}
}

async function graphql(query,variables){
 for(const delay of [1100,5000,15000]){
  await pause(delay)
  const response=await fetch('https://api.fireflies.ai/graphql',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
   headers:{Authorization:'Bearer '+process.env.FIREFLIES_API_KEY,'Content-Type':'application/json'},
   body:JSON.stringify({query,variables})})
  if([502,503,504].includes(response.status))continue
  if(!response.ok)throw Error('Fireflies HTTP '+response.status)
  const {data,errors}=await response.json()
  if(errors?.length||!data)throw Error('Fireflies could not return the requested fields')
  return data
 }
 throw Error('Fireflies temporarily unavailable')
}
async function meetings(after,inspect){
 // Reconcile only lightweight IDs after launch. Late transcripts and incomplete notes stay eligible.
 const end=Date.now(), todo=new Map(),seen=new Set()
 if(!Number.isSafeInteger(after)||after<=0||after>end)throw Error('Invalid command start time')
 const limit=inspect?10:50
 for(let skip=0;;skip+=limit){
  const {transcripts}=await graphql(
   'query Meetings($from:DateTime!,$until:DateTime!,$skip:Int!){transcripts(fromDate:$from,toDate:$until,limit:'+limit+',skip:$skip){'+(inspect?meetingFields:'id date title')+'}}',
   {from:new Date(after).toISOString(),until:new Date(end).toISOString(),skip})
  if(!Array.isArray(transcripts))throw Error('Incomplete Fireflies listing')
  for(const t of transcripts){
   const ms=Number(t.date)
   if(!valid(t.id)||!Number.isSafeInteger(ms)||ms<=0||seen.has(t.id))throw Error('Invalid or changing Fireflies listing')
   seen.add(t.id)
   if(ms<=after||ms>=end)continue
   todo.set(t.id,{ms,title:t.title||'Untitled meeting',issue:inspect?.(t,ms)})
  }
  if(transcripts.length<limit)break
 }
 return todo
}

const meetingFields='id date title speakers{id name} '+
 'sentences{speaker_id speaker_name text raw_text start_time} '+
 'summary{overview action_items keywords extended_sections{title content} notes short_summary short_overview gist outline shorthand_bullet bullet_gist}'
const details='query Meeting($id:String!){transcript(id:$id){'+meetingFields+'}}'

async function indexVault(root){
 const known=new Map()
 async function walk(dir){
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   if(entry.name.startsWith('.')||entry.isSymbolicLink())continue
   const file=path.join(dir,entry.name)
   if(entry.isDirectory()){await walk(file);continue}
   if(!entry.isFile()||!entry.name.toLowerCase().endsWith('.md'))continue
   const text=await fs.readFile(file,'utf8')
   const id=text.match(source)?.[1]
   if(id)known.set(id,{file,pending:text.includes(missing),duplicate:known.has(id),text})
  }
 }
 await walk(root)
 return known
}
export async function importMeetings(root){
 if(!process.env.FIREFLIES_API_KEY)throw Error('Missing Fireflies credential')
 const start=await firefliesLaunch()
 const known=await indexVault(root)
 const todo=new Map()
 for(const [id,{ms}] of await meetings(start)){
  const entry=known.get(id)
  if(!entry||entry.pending||entry.duplicate)todo.set(id,ms)
 }
 const expected=[],removed=[]
 const target=path.join(root,folder)
 let pending=false
 if(todo.size){
  await fs.mkdir(target,{recursive:true})
  const names=new Set((await fs.readdir(target)).map(name=>name.normalize('NFC').toLowerCase()))
  for(const [id,ms] of todo){
   const prior=known.get(id)
   if(prior?.duplicate){pending=true;continue}
   const {transcript}=await graphql(details,{id})
   if(!transcript||transcript.id!==id||Number(transcript.date)!==ms){pending=true;continue}
   let item
   try{item=render(transcript,ms)}catch{pending=true;continue}
   if(!item){pending=true;continue}
   let file,note
   if(prior){
    // Only replace our own waiting message. Leave the user's text and title intact.
    if(!item.summary||path.dirname(prior.file)!==target){pending=true;continue}
    file=prior.file
    const old=await fs.readFile(file,'utf8')
    const marker='### Fireflies summary\n\n'+missing+'\n\n### Transcript'
    if(!old.includes(marker)){pending=true;continue}
    note=old.replace(marker,()=>marker.replace(missing,()=>item.summary))
    await fs.writeFile(file,note)
   }else{
    let name=item.name+'.md'
    if(names.has(name.toLowerCase()))name=item.name+' - '+id+'.md'
    if(names.has(name.toLowerCase())){pending=true;continue}
    file=path.join(target,name)
    note=item.note
    await fs.writeFile(file,note,{flag:'wx'})
    names.add(name.toLowerCase())
    if(!item.summary)pending=true
   }
   expected.push([path.relative(root,file),digest(note)])
  }
 }
 return {changed:expected.length>0,expected,removed,pending}
}

export {details,digest,folder,graphql,indexVault,meetings,missing,render,stamp,valid}
