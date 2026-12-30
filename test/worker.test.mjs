import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorker} from '../worker/index.mjs';
import {authorize,clearAccessKeyCache} from '../worker/access.mjs';
const base='https://automations.parishka.com';
const secret='test-secret-no-live-credential-'.repeat(2);
const authHeader={'Cf-Access-Jwt-Assertion':'fixture'};
const permit=async(req)=>{if(req.headers.get('Cf-Access-Jwt-Assertion')!=='fixture')throw Error('not signed in')};
test('proxy forwards fixed methods, uses server token only, rejects unauthorised and cross-origin access',async()=>{
 const calls=[],env={PUBLIC_HOST:'automations.parishka.com',EXPECTED_DESTINATION:'Demo',CONTROL_TOKEN:secret,INBOX_WORKER:{fetch:async req=>{
  calls.push(req);assert.equal(req.headers.get('Authorization'),'Bearer '+secret);
  return Response.json(req.method==='GET'?{inbox:4,destination:'Demo',sample:[{title:'Example',tasksIncludingSubtasks:1}]}:{moved:['id'],remaining:3});
 }}};
 const w=createWorker({authorizeRequest:permit});
 assert.equal((await w.fetch(new Request(base+'/api/inbox/preview'),env)).status,403);
 assert.equal((await w.fetch(new Request(base+'/api/inbox/import',{method:'POST',headers:{...authHeader,Origin:'https://other.invalid','X-Automation-Request':'1'}}),env)).status,403);
 assert.equal((await w.fetch(new Request(base+'/api/inbox/import',{method:'POST',headers:{...authHeader,Origin:base}}),env)).status,403);
 assert.equal(calls.length,0);
 const p=await w.fetch(new Request(base+'/api/inbox/preview',{headers:authHeader}),env);assert.equal(p.status,200);assert.equal((await p.json()).inbox,4);assert.equal(new URL(calls[0].url).pathname,'/preview');
 const m=await w.fetch(new Request(base+'/api/inbox/import',{method:'POST',headers:{...authHeader,Origin:base,'X-Automation-Request':'1'}}),env);assert.equal(m.status,200);assert.equal((await m.json()).remaining,3);assert.equal(new URL(calls[1].url).pathname,'/import');
 assert.equal((await w.fetch(new Request(base+'/api/delete',{method:'POST',headers:authHeader}),env)).status,404);
 assert.equal(calls.length,2);
});
test('access validates signature, expiry, audience and owner email; fails closed',async()=>{
 clearAccessKeyCache();
 const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const key={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'test-key',alg:'RS256'};
 const env={ACCESS_TEAM_DOMAIN:'https://test-team.cloudflareaccess.com',ACCESS_AUD:'test-audience',ALLOWED_EMAIL:'owner@example.com'};
 const fetcher=async url=>{assert.equal(url,env.ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs');return Response.json({keys:[key]})};
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 async function signed(extra={}){
    const h=encode({alg:'RS256',kid:'test-key'}),p=encode({iss:env.ACCESS_TEAM_DOMAIN,aud:[env.ACCESS_AUD],email:env.ALLOWED_EMAIL,exp:Math.floor(Date.now()/1000)+60,...extra});
    const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(h+'.'+p));
    return h+'.'+p+'.'+Buffer.from(sig).toString('base64url');
 }
 const req=t=>new Request(base+'/api/inbox/preview',{headers:{'Cf-Access-Jwt-Assertion':t}});
 const good=await signed();assert.equal((await authorize(req(good),env,fetcher)).email,env.ALLOWED_EMAIL);
 await assert.rejects(()=>authorize(req(good+'x'),env,fetcher));
 for(const extra of [{aud:['different']},{email:'wrong@example.com'},{exp:0},{iss:'https://other.cloudflareaccess.com'}]) {
   const bad=await signed(extra);await assert.rejects(()=>authorize(req(bad),env,fetcher));
 }
 await assert.rejects(()=>authorize(new Request(base),env,fetcher));
});
