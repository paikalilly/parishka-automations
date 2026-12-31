import { authorize } from './access.mjs';
import { archiveRequest } from './fireflies.mjs';
import { inventoryRequest } from './inventory.mjs';
const ROUTES=new Map([
  ['/api/fireflies/inventory',{method:'GET',inventory:true}],
  ['/api/fireflies/rename',{method:'POST',inventory:true}],
  ['/api/fireflies/sign-in',{method:'GET',archive:'sign-in'}],
  ['/api/fireflies/ready',{method:'GET',archive:'ready'}],
  ['/api/fireflies/run',{method:'POST',archive:'run'}],
  ['/api/inbox/ready',{method:'GET',readiness:true}],
  ['/api/inbox/preview',{method:'GET',path:'/preview'}],
  ['/api/inbox/import',{method:'POST',path:'/import'}]
]);
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
/* Separate dependencies for deterministic, offline tests. */
export function createWorker({authorizeRequest=authorize,githubFetch=fetch}={}){
 return {
  async fetch(request,env){
   const url=new URL(request.url),route=ROUTES.get(url.pathname);
   if(!route||url.search||request.method!==route.method)return json({error:'Unknown route or method.'},404);
   if(url.protocol!=='https:'||url.hostname!==env.PUBLIC_HOST)return json({error:'Use the configured automation domain.'},403);
   // The site supplies its PIN session check. The standalone API uses Access.
   try{await authorizeRequest(request,env)}catch{return json({error:'Cloudflare Access sign-in or owner authorisation required.'},403)}
   const origin=request.headers.get('Origin');
   if(origin!==null&&origin!==url.origin)return json({error:'Cross-origin requests are not accepted.'},403);
   if(request.method==='POST'&&(origin!==url.origin||request.headers.get('X-Automation-Request')!=='1'))
     return json({error:'Request must originate from the dashboard.'},403);
   if(route.inventory)return inventoryRequest(request,env.AUDIO,json);
   if(route.archive){
     if(request.body!==null)return json({error:'No input accepted.'},400);
     return archiveRequest(route.archive,env,githubFetch,json);
   }
   const ready=!!env.INBOX_WORKER && typeof env.CONTROL_TOKEN==='string' && env.CONTROL_TOKEN.length>=32 &&
     typeof env.EXPECTED_DESTINATION==='string' && !!env.EXPECTED_DESTINATION.trim();
   if(route.readiness)return json({ready});
   if(!ready)return json({error:'Inbox transfer is not connected to this dashboard.'},503);
   try{
    // Service-to-service authentication. This secret is never sent to a browser.
    const upstreamRequest=new Request('https://inbox-worker.internal'+route.path,{
      method:route.method,headers:{Authorization:'Bearer '+env.CONTROL_TOKEN,Accept:'application/json'},redirect:'error'
    });
    const response=await env.INBOX_WORKER.fetch(upstreamRequest);
    let data;
    try{data=await response.json()}catch{return json({error:'Unexpected Worker response. Inspect both apps before retrying.'},502)}
    if(!response.ok)return json({error:'Inbox Worker returned HTTP '+response.status+'. Inspect the Worker and both apps before retrying.'},response.status>=400&&response.status<=599?response.status:502);
    if(route.method==='GET'){
      if(!Number.isSafeInteger(data?.inbox)||data.inbox<0||data.destination!==env.EXPECTED_DESTINATION||!Array.isArray(data.sample)||
         data.sample.some(t=>!t||typeof t.title!=='string'||!Number.isSafeInteger(t.tasksIncludingSubtasks)||t.tasksIncludingSubtasks<1))
        return json({error:'Inbox Worker response or destination does not match the expected configuration.'},502);
      return json({inbox:data.inbox,destination:data.destination,sample:data.sample.slice(0,3).map(t=>({title:t.title,tasksIncludingSubtasks:t.tasksIncludingSubtasks}))});
    }
    if(!Array.isArray(data?.moved)||data.moved.length!==1||!data.moved.every(v=>typeof v==='string'&&v.length>0)||!Number.isSafeInteger(data.remaining)||data.remaining<0)
      return json({error:'Unexpected import result; inspect Todoist and Notion before retrying.'},502);
    return json({moved:data.moved,remaining:data.remaining});
   }catch{return json({error:'Unable to confirm the Inbox Worker response. Inspect both apps before retrying.'},502)}
  }
 }
}
export default createWorker();
