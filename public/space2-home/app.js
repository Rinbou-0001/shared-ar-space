// /space2/home portal client (windows-portal-v3 移植)
//   ・signin で入力した name を localStorage に保存 (key: 'space2.userName')
//   ・遷移先 (/space2, /space2/youtube, /space2/x) 側で読み取り avatar ラベルへ反映
//   ・画面遷移時に円拡大アニメ (750ms) + リンク先 location.href で遷移
const screens=[...document.querySelectorAll('.screen')];
function show(id){screens.forEach(s=>{const active=s.id===id;s.classList.toggle('active',active);s.inert=!active;});}
const input=document.querySelector('#name');
document.querySelector('#start').addEventListener('click',()=>show('signin'));
// socket.io ロード後に init (window.__homeInit = 一度だけ接続)
let __homeSocket = null;
window.__homeInit = function(){
 if (__homeSocket || typeof io === 'undefined') return;
 const cfg = window.APP_CONFIG || {};
 try {
   __homeSocket = cfg.socketUrl ? io(cfg.socketUrl) : io();
 } catch(e) { console.log('[home] socket err', e); }
};
try { if (typeof io !== 'undefined') window.__homeInit(); } catch(_) {}

document.querySelector('#login').addEventListener('submit',e=>{
 e.preventDefault();
 const name=input.value.trim();
 if(!name){input.focus();return;}
 // 遷移先で共通利用: localStorage.space2.userName
 try{localStorage.setItem('space2.userName',name)}catch{}
 try{sessionStorage.setItem('windowsName',name)}catch{}
 // サインイン時刻 + userToken (/youtube が emit 時に埋め込み、サーバが activeTrees に紐付け)
 let userToken = null;
 const signInTime = Date.now();
 try{
   userToken = localStorage.getItem('space2.userToken');
   if (!userToken) {
     if (window.crypto && window.crypto.randomUUID) userToken = window.crypto.randomUUID();
     else userToken = 'u-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
     localStorage.setItem('space2.userToken', userToken);
   }
   localStorage.setItem('space2.signInTime', String(signInTime));
 }catch{}
 // サインイン通知を全クライアントに broadcast
 //   → /space2 観測者側で overview モード ON 中なら解除される
 try {
   if (!__homeSocket) window.__homeInit();
   if (__homeSocket && __homeSocket.connected) {
     __homeSocket.emit('home-signin', { userToken, signInTime });
   } else if (__homeSocket) {
     // 接続待ち (1 回限りの one-shot)
     __homeSocket.once('connect', () => {
       try { __homeSocket.emit('home-signin', { userToken, signInTime }); } catch(_) {}
     });
   }
 } catch(_) {}
 document.querySelector('#display-name').textContent=name;
 // サインイン直後に /space2/youtube へ自動遷移 (portal 画面は廃止)
 //   emit の配達を保証するため 150ms 待機してから遷移
 setTimeout(() => { location.href = '/space2/youtube'; }, 150);
});
// hash #portal 直接アクセス: 保存済み name があれば portal へ、なければ signin へ
if(location.hash==='#portal'){
 let name='';try{name=localStorage.getItem('space2.userName')||sessionStorage.getItem('windowsName')||''}catch{}
 if(name){document.querySelector('#display-name').textContent=name;show('portal')}else show('signin');
}

let launching=false;
function launch(link){
 if(launching)return;launching=true;document.body.classList.add('launching');
 const r=link.getBoundingClientRect(), cx=r.left+r.width/2, cy=r.top+r.height/2;
 const cover=document.createElement('div');cover.className='launch-cover';cover.setAttribute('aria-hidden','true');
 Object.assign(cover.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',backgroundColor:getComputedStyle(link).backgroundColor});document.body.append(cover);
 const art=document.createElement('div');art.className='launch-art';art.setAttribute('aria-hidden','true');
 Object.assign(art.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
 const visual=link.querySelector('.world-art,svg');if(visual){const clone=visual.cloneNode(true);const v=visual.getBoundingClientRect();Object.assign(clone.style,{left:(v.left-r.left)+'px',top:(v.top-r.top)+'px',width:v.width+'px',height:v.height+'px',right:'auto',bottom:'auto'});art.append(clone);document.body.append(art);}
 link.classList.add('launch-source');
 const scale=(Math.max(...[[0,0],[innerWidth,0],[0,innerHeight],[innerWidth,innerHeight]].map(([x,y])=>Math.hypot(x-cx,y-cy)))+8)/(r.width/2);
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const go=()=>{location.href=link.href};
 if(reduced||!cover.animate){go();return;}
 if(visual)art.animate([{opacity:1},{opacity:0}],{duration:750,easing:'ease-in-out',fill:'forwards'});
 cover.animate([{transform:'scale(1)'},{transform:`scale(${Math.max(1,scale)})`}],{duration:750,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'}).finished.then(()=>{go()}).catch(go);
}
document.querySelectorAll('#portal .circle').forEach(link=>link.addEventListener('click',e=>{if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();launch(link)}));
window.addEventListener('pageshow',()=>{launching=false;document.body.classList.remove('launching');document.querySelectorAll('.launch-cover,.launch-art').forEach(el=>el.remove());document.querySelectorAll('.launch-source').forEach(el=>el.classList.remove('launch-source'))});
