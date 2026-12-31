import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHmac} from 'node:crypto';
import {createSite} from '../worker/site.mjs';

const root='https://automations.parishka.com';
const pin='030918';
function secret(){
  const key=randomBytes(32);
  return key.toString('hex')+'.'+createHmac('sha256',key).update('pin:'+pin).digest('hex');
}
const allow={limit:async()=>({success:true})};
function fixture(){
  let requests=0;
  const env={
    PUBLIC_HOST:new URL(root).host, SITE_AUTH:secret(),
    PIN_ATTEMPTS:allow,PIN_TOTAL:allow,
    ASSETS:{fetch:async request=>{
      assert.equal(request.headers.get('cookie'),null);
      return new Response('dashboard');
    }},
    FIREFLIES_WORKFLOW_TOKEN:'fake'
  };
  const site=createSite({githubFetch:async()=>{requests++;return Response.json({value:'6200000000'})}});
  const get=(path,cookie='')=>site.fetch(new Request(root+path,{headers:{cookie}}),env);
  const post=(path,body,origin=root,cookie='')=>site.fetch(new Request(root+path,{method:'POST',body,
    headers:{cookie,Origin:origin,'X-Automation-Request':'1','Content-Type':'application/x-www-form-urlencoded',
      'Content-Length':String(body?.length||0)}}),env);
  const login=(value=pin)=>post('/session/unlock','pin='+value);
  return {env,get,post,login,requests:()=>requests};
}

test('locked site, deep links and API never expose the dashboard or run a command',async()=>{
  const {get,post,env,login,requests}=fixture();
  for(const path of ['/','/#recordings','/thought-sync-preview.html']){
    const page=await get(path);
    assert.match(await page.text(),/Enter your PIN/);
    assert.match(page.headers.get('Cache-Control'),/no-store/);
  }
  assert.equal((await get('/api/inbox/preview')).status,401);
  assert.equal((await get('/assets/map.js')).status,401);
  assert.equal((await post('/api/fireflies/run')).status,401);
  assert.equal((await post('/session/unlock','pin='+pin,'https://other.invalid')).status,403);
  assert.equal((await login('111111')).status,401);
  env.PIN_TOTAL={limit:async()=>({success:false})};
  assert.equal((await login()).status,429);
  delete env.SITE_AUTH;
  assert.equal((await login()).status,503);
  assert.equal(requests(),0);
});

test('reopening a form URL returns to the dashboard without changing the session',async()=>{
  const {get,login,requests}=fixture();
  const cookie=(await login()).headers.get('Set-Cookie').split(';')[0];
  for(const path of ['/session/unlock','/session/lock']){
    for(const auth of ['',cookie]){
      const response=await get(path,auth);
      assert.equal(response.status,303);
      assert.equal(response.headers.get('location'),'/');
      assert.equal(response.headers.get('set-cookie'),null);
    }
  }
  assert.equal((await get('/api/inbox/ready')).status,401);
  assert.deepEqual(await (await get('/api/inbox/ready',cookie)).json(),{ready:false});
  assert.equal(requests(),0);
});

test('one PIN covers the site and commands, supports locking and revokes sessions on rotation',async()=>{
  const {get,post,env,login,requests}=fixture();
  const result=await login();
  assert.equal(result.status,303);
  const header=result.headers.get('Set-Cookie');
  assert.match(header,/HttpOnly; Secure; SameSite=Strict; Max-Age=43200/);
  const cookie=header.split(';')[0];
  assert.equal(await (await get('/',cookie)).text(),'dashboard');
  assert.equal((await get('/assets/map.js',cookie)).status,200);
  assert.deepEqual(await (await get('/api/fireflies/ready',cookie)).json(),{ready:true});
  assert.equal((await post('/api/fireflies/run',undefined,'https://other.invalid',cookie)).status,403);
  assert.equal(requests(),1);
  const tampered=cookie.slice(0,-1)+(cookie.endsWith('0')?'1':'0');
  assert.equal((await get('/api/fireflies/ready',tampered)).status,401);
  const locked=await post('/session/lock',undefined,root,cookie);
  assert.match(locked.headers.get('Set-Cookie'),/Max-Age=0/);
  env.SITE_AUTH=secret();
  assert.equal((await get('/api/fireflies/ready',cookie)).status,401);
  assert.equal(requests(),1);
});
