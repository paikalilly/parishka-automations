const app = '1580003084501909548'
const key = '761264754a517f8129e2bea3df9ee315501f04617f6c226e2de7319c6f1824fa'
const bytes = hex => Uint8Array.from(hex.match(/../g), p => parseInt(p,16))
const reply = content => Response.json({type:4,data:{flags:64,content}})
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
  if(i.application_id!==app||i.guild_id!=='765724549676269598'||i.type!==2||i.data.name!=='obsidian'||!(BigInt(i.member?.permissions||0)&8n))
    return reply('Only a server administrator can push this archive.')
  if(!env.ACTIONS_TOKEN) return reply('The GitHub connection is missing.')
  const scope=i.data.options?.[0]?.value==='all'?'all':i.channel_id
  ctx.waitUntil((async()=>{
   let content='GitHub could not start the archive. Please check Actions.'
   try {
    const r=await fetch('https://api.github.com/repos/paikalilly/parishka-automations/actions/workflows/discord.yml/dispatches',{
     method:'POST',headers:{Authorization:'Bearer '+env.ACTIONS_TOKEN,'User-Agent':'parishka-discord','Content-Type':'application/json'},
     body:JSON.stringify({ref:'main',inputs:{scope,server:i.guild_id}})})
    if(r.ok)content='Archive requested. Check delivery in [GitHub Actions](https://github.com/paikalilly/parishka-automations/actions/workflows/discord.yml).'
   } finally {
    await fetch('https://discord.com/api/v10/webhooks/'+app+'/'+i.token+'/messages/@original',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({content})})
   }
  })())
  return Response.json({type:5,data:{flags:64}})
 }
}

