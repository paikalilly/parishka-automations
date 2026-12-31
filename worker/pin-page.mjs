// Rendered by the Worker before any dashboard content is served.
export function pinPage(message='', status=200) {
  const html=`<!doctype html>
<html lang="en-ZA">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Unlock · Parishka Automations</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#232323;color:#ece8e1;font:16px/1.5 system-ui,sans-serif;color-scheme:dark}
header{display:flex;align-items:center;justify-content:space-between;padding:0 4%;height:84px;border-bottom:1px solid #ffffff25}
.brand{font:italic 42px Georgia,serif;letter-spacing:-.055em;padding-right:5px;
 background:linear-gradient(90deg,#e54fc0,#a252ed 30%,#7558ff 65%,#43a8f3);background-clip:text;color:transparent}
small{font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#c5c4c4}
main{display:grid;place-items:center;min-height:calc(100svh - 84px);padding:32px 22px 10vh;
 background:radial-gradient(#ffffff1a .8px,transparent 1px) center/24px 24px}
form{width:min(100%,340px);text-align:center}
svg{display:block;margin:auto auto 25px;color:#bdbce8}
h1{margin:0 0 24px;font:400 28px/1.4 system-ui,sans-serif;letter-spacing:-.025em}
input,button{width:100%;border-radius:11px;font:inherit;min-height:52px;display:block}
input{font-size:23px;letter-spacing:.32em;text-align:center;border:1px solid #97979a;background:#2c2c2c;color:#ece8e1;padding-left:.32em}
button{margin-top:16px;cursor:pointer;background:#8bcfd2;color:#222;border:none;font-weight:500}
button:hover{background:#a6e0df}
:focus-visible{outline:2px solid #bdbce8;outline-offset:4px}
p{font-size:14px;margin:14px 0 0;color:#f0b0c6}
p:empty{display:none}
@media(max-width:480px){.brand{font-size:34px}header{height:68px;padding:0 20px}small{font-size:10px}}
</style>
</head>
<body>
<header><span class="brand">Parishka</span><small>Automations</small></header>
<main>
<form method="post" action="/session/unlock">
<svg width="158" height="46" viewBox="0 0 158 46" aria-hidden="true">
<path d="M1 23h62m32 0h62M70 19v-6a9 9 0 0 1 18 0v6" fill="none" stroke="currentColor" stroke-width="1.8"/>
<rect x="63" y="18" width="32" height="24" rx="6" stroke="currentColor" stroke-width="1.8" fill="#2c2c2c"/>
<circle cx="79" cy="30" r="3.6" fill="#8bcfd2"/></svg>
<h1><label for="pin">Enter your PIN</label></h1>
<input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="off" required
 minlength="6" maxlength="12" pattern="[0-9]{6,12}" autofocus aria-describedby="message">
<p id="message" role="alert">${message}</p>
<button>Unlock</button>
</form></main></body></html>`;
  return new Response(html,{status,headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...(status===429?{'Retry-After':'60'}:{})
  }});
}
