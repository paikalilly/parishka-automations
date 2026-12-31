import { createWorker } from './index.mjs';
import { pinPage } from './pin-page.mjs';

const ttl = 12 * 60 * 60;
const cookie = '__Host-parishka';
const encoder = new TextEncoder();
const bytes = hex => Uint8Array.from(hex.match(/../g),pair=>parseInt(pair,16));
const hex = buf => Array.from(new Uint8Array(buf),b=>b.toString(16).padStart(2,'0')).join('');
const now = () => Math.floor(Date.now()/1000);
const noStore = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const error = (message,status) => Response.json({error:message},{status,headers:noStore});

async function keys(env){
  const match=/^([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(env.SITE_AUTH || '');
  if(!match)return null;
  const key=await crypto.subtle.importKey('raw',bytes(match[1]),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  return {key,verifier:bytes(match[2])};
}

async function session(request,env){
  const value=(request.headers.get('Cookie')||'').split(/;\s*/).find(s=>s.startsWith(cookie+'='));
  if(!value)return false;
  const match=/^(\d{10}\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value.slice(cookie.length+1));
  if(!match || Number(match[1].split('.')[0])<=now())return false;
  const auth=await keys(env);
  if(!auth)return false;
  return crypto.subtle.verify('HMAC',auth.key,bytes(match[2]),encoder.encode('session:'+match[1]));
}

function changeSession(token=''){
  const expiry=token?ttl:0;
  return new Response(null,{status:303,headers:{
    ...noStore, Location:'/',
    'Set-Cookie':cookie+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+expiry
  }});
}

async function unlock(request,env){
  if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type')||'') ||
     !/^[1-9]\d?$/.test(request.headers.get('Content-Length')||''))return error('Invalid form.',400);
  const auth=await keys(env);
  if(!auth||!env.PIN_ATTEMPTS||!env.PIN_TOTAL)
    return pinPage('PIN setup is not complete.',503);
  const ip=request.headers.get('CF-Connecting-IP')||'unknown';
  if(!(await env.PIN_ATTEMPTS.limit({key:ip})).success || !(await env.PIN_TOTAL.limit({key:'site'})).success)
    return pinPage('Too many attempts. Wait one minute and try again.',429);
  const pin=new URLSearchParams(await request.text()).get('pin')||'';
  if(!/^[0-9]{6,12}$/.test(pin) ||
     !await crypto.subtle.verify('HMAC',auth.key,auth.verifier,encoder.encode('pin:'+pin)))
    return pinPage('Incorrect PIN. Try again.',401);
  const payload=(now()+ttl)+'.'+hex(crypto.getRandomValues(new Uint8Array(16)));
  const signature=await crypto.subtle.sign('HMAC',auth.key,encoder.encode('session:'+payload));
  return changeSession(payload+'.'+hex(signature));
}

export function createSite({githubFetch=fetch}={}){
  // Only the authenticated request is allowed into the existing API router.
  const api=createWorker({githubFetch,authorizeRequest:async(request,env)=>{
    if(!await session(request,env))throw Error('Locked');
  }});
  return {async fetch(request,env){
    const url=new URL(request.url);
    if(!env.PUBLIC_HOST || url.origin!=='https://'+env.PUBLIC_HOST)return error('Use the dashboard domain.',403);
    const path=url.pathname;
    if(path==='/session/lock'||path==='/session/unlock'){
      // Browsers can reopen a submitted form URL when switching display modes.
      // Return to the normal PIN gate without reading a form or changing the session.
      if(request.method==='GET'||request.method==='HEAD')
        return new Response(null,{status:303,headers:{...noStore,Location:'/'}});
      if(request.method!=='POST'||url.search||request.headers.get('Origin')!==url.origin){
        if(request.headers.get('Accept')?.includes('text/html'))
          return new Response(null,{status:303,headers:{...noStore,Location:'/'}});
        return error('Use the dashboard form.',403);
      }
      return path==='/session/lock'?changeSession():unlock(request,env);
    }
    if(path.startsWith('/api/')){
      const response=await api.fetch(request,env);
      if(response.status===403 && !await session(request,env))return error('Enter the site PIN.',401);
      return response;
    }
    if(!['GET','HEAD'].includes(request.method))return error('Unknown action.',405);
    if(!await session(request,env)){
      if(path.startsWith('/assets/'))return error('Enter the site PIN.',401);
      return pinPage();
    }
    // Static assets receive no cookies, authorisation headers or form data.
    const asset=await env.ASSETS.fetch(new Request(url.origin+path,{method:request.method}));
    const out=new Response(asset.body,asset);
    for(const [key,value] of Object.entries(noStore))out.headers.set(key,value);
    out.headers.set('Referrer-Policy','same-origin');
    out.headers.set('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    return out;
  }};
}
export default createSite();
