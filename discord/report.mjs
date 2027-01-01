// GitHub sends titles only to the existing Discord Worker, never to public logs or artifacts.
const endpoint='https://parishka-discord.paikalilly.workers.dev/fireflies/report'
export async function sendReport(report){
 const u=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL)
 u.searchParams.set('audience',endpoint)
 const auth=await fetch(u,{headers:{Authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},
  redirect:'error',signal:AbortSignal.timeout(15000)})
 if(!auth.ok)throw Error('Missing workflow identity')
 const {value}=await auth.json()
 const res=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
  headers:{Authorization:'Bearer '+value,'Content-Type':'application/json'},body:JSON.stringify(report)})
 if(!res.ok)throw Error('Private report unavailable')
}
