import {api,app} from './api.mjs'

const prefix='✓ Obsidian synced through '
const epoch=1420070400000
const local=ms=>new Date(ms+7200000).toISOString().slice(0,-1).replace('T',' ')+' SAST'

// The time in the message is the start of the run, not the later time
// Discord posted it. Adjacent windows share a boundary without overlapping.
export const boundary=ms=>BigInt(ms-epoch)<<22n

export async function syncLog(channels,scope,until){
 const matches=channels.filter(c=>c.type===0&&c.name==='automations')
 if(matches.length!==1)throw Error('Expected one accessible #automations text channel')
 const channel=matches[0]
 const route='channels/'+channel.id+'/messages'
 const times=new Map()
 let before=''
 // Each channel command also covers its threads. Walk back to the latest
 // all-server entry, keeping newer individual channel times along the way.
 outer:while(true){
  const page=await api(route+'?limit=100'+before)
  if(!before&&!page.length&&channel.last_message_id)
   throw Error('Cannot read #automations history. Check Read Message History.')
  for(const m of page){
   if(m.author.id!==app||m.webhook_id||!m.content.startsWith(prefix))continue
   const entry=/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) SAST · (All channels|<#(\d+)>) · /.exec(m.content.slice(prefix.length))
   if(!entry)throw Error('Unreadable Obsidian sync time in #automations')
   const when=Date.parse(entry[1].replace(' ','T')+'+02:00')
   if(!Number.isFinite(when)||when<epoch||when>until)throw Error('Invalid Obsidian sync time in #automations')
   const key=entry[3]||'all'
   if(!times.has(key))times.set(key,when)
   if(key==='all'||key===scope)break outer
  }
  if(page.length<100)break
  before='&before='+page.at(-1).id
 }
 return {
  channel:channel.id,
  // No previous delivery for this scope means all accessible history.
  from:id=>times.get(id)??times.get('all')??epoch,
  async begin(count,threads){
   const label=local(until)+' · '+(scope==='all'?'All channels':'<#'+scope+'>')+
    ' · '+count+' message'+(count===1?'':'s')+' · '+threads+' thread'+(threads===1?'':'s')
   const payload=status=>({content:status+label,allowed_mentions:{parse:[]}})
   // Establish write access before uploading. An interrupted run never
   // has the success prefix, so it cannot advance the next time window.
   const receipt=await api(route,payload('⏳ Obsidian syncing through '))
   if(receipt.author.id!==app||receipt.channel_id!==channel.id)throw Error('Could not start the sync log')
   return async()=>{
    const saved=await api(route+'/'+receipt.id,payload(prefix),'PATCH')
    if(saved.id!==receipt.id||saved.content!==prefix+label)throw Error('Could not confirm the sync log')
   }
  }
 }
}
