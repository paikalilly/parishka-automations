export const guild='765724549676269598', app='1580003084501909548'
export async function api(path,body,method=body?'POST':'GET') {
 for(let n=0;n<8;n++){
  const res=await fetch('https://discord.com/api/v10/'+path,{
   headers:{Authorization:'Bot '+process.env.DISCORD_BOT_TOKEN,'User-Agent':'DiscordBot (https://github.com/paikalilly/parishka-automations, 1.0)','Content-Type':'application/json'},
   redirect:'error',method,body:body&&JSON.stringify(body),signal:AbortSignal.timeout(30000)})
  if(res.ok)return res.json()
  if(res.status===429){const delay=(await res.json()).retry_after;await new Promise(r=>setTimeout(r,100+1000*delay));continue}
  throw Object.assign(new Error('Discord HTTP '+res.status+' on '+path.split('?')[0]),{status:res.status})
 }
 throw Error('Discord rate limited')
}
export async function identity(){
 if((await api('users/@me')).id!==app)throw Error('Unexpected bot')
 const list=await api('users/@me/guilds')
 if(!list.some(g=>g.id===guild)){
  console.log('Garden candidate IDs',list.filter(g=>/parishka/i.test(g.name)).map(g=>g.id))
  throw Error('Server mismatch')
 }
}
const commands='applications/'+app+'/guilds/'+guild+'/commands'
const purpose='Sync Fireflies transcripts and summaries to Obsidian'
export async function firefliesLaunch(){
 const command=(await api(commands)).find(c=>c.type===1 && c.name==='fireflies')
 if(!command || command.description!==purpose || !/^\d{17,20}$/.test(command.id))
  throw Error('The Fireflies command has not been published for this server')
 // The command snowflake records the instant Discord created it, even on later runs.
 return Number(BigInt(command.id)>>22n)+1420070400000
}
if(process.argv[2]==='publish-fireflies'){
 await identity()
 const existing=(await api(commands)).find(c=>c.type===1 && c.name==='fireflies')
 if(existing && existing.description!==purpose)throw Error('Another /fireflies command exists. Nothing replaced.')
 if(!existing)await api(commands,{name:'fireflies',type:1,description:purpose,default_member_permissions:'8'})
 console.log('Registered /fireflies. First eligible meeting must start after '+new Date(await firefliesLaunch()).toISOString())
}
if(process.argv[2]==='register'){
 await identity()
 const command=await api('applications/'+app+'/guilds/'+guild+'/commands',{
  name:'obsidian',description:'Archive this channel and its threads in Obsidian',type:1,default_member_permissions:'8',
  options:[{type:3,name:'scope',description:'Choose all to archive the entire server',required:false,choices:[{name:'all',value:'all'}]}]})
 console.log('Registered /'+command.name+' for server '+command.guild_id)
}

