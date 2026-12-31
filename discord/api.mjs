export const guild='765724549676269598', app='1580003084501909548'
export async function api(path,body) {
 for(let n=0;n<8;n++){
  const res=await fetch('https://discord.com/api/v10/'+path,{
   headers:{Authorization:'Bot '+process.env.DISCORD_BOT_TOKEN,'User-Agent':'DiscordBot (https://github.com/paikalilly/parishka-automations, 1.0)','Content-Type':'application/json'},
   redirect:'error',method:body?'POST':'GET',body:body&&JSON.stringify(body),signal:AbortSignal.timeout(30000)})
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
if(process.argv[2]==='register'){
 await identity()
 const command=await api('applications/'+app+'/guilds/'+guild+'/commands',{
  name:'obsidian',description:'Archive this channel and its threads in Obsidian',type:1,default_member_permissions:'8',
  options:[{type:3,name:'scope',description:'Choose all to archive the entire server',required:false,choices:[{name:'all',value:'all'}]}]})
 console.log('Registered /'+command.name+' for server '+command.guild_id)
}

