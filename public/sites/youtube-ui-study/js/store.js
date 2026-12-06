/* Repository / State: localStorageを使ったデモ用データ永続化レイヤー */
(function(){
 const KEY="yt-ui-study-v2";
 const clone=x=>JSON.parse(JSON.stringify(x));
 const initial=()=>({videos:clone(YTSeed.videos),channels:clone(YTSeed.channels),subscriptions:[],liked:[],saved:[],history:[],playlists:[{id:"pl-watch-later",title:"後で見る",privacy:"private",videoIds:[]}],comments:{},settings:{autoplay:true,restricted:false},activeCategory:"すべて"});
 let state;
 try{state=JSON.parse(localStorage.getItem(KEY))||initial()}catch(e){state=initial()}
 state.videos=YTSeed.videos.map(v=>({...state.videos.find(x=>x.id===v.id),...v}));
 state.channels=clone(YTSeed.channels);
 for(const v of state.videos){if(!state.comments[v.id])state.comments[v.id]=["画面構成が分かりやすいです。","制作の参考になりました！","次回の解説も楽しみです。"].map((text,i)=>({id:v.id+"-seed-"+i,author:["Studio Fan","Design Note","Web Learner"][i],text,age:"2日前"}))}
 for(const list of Object.values(state.comments))for(const cm of list){if(!Array.isArray(cm.replies)){cm.replies=cm.id.endsWith('-seed-0')?[{id:cm.id+'-r1',author:'Creative Viewer',text:'私も参考になりました！',age:'1日前',likes:2},{id:cm.id+'-r2',author:'Studio Fan',text:'ありがとうございます。',age:'1日前',likes:1}]:[]}}
 // Refresh only built-in sample comments, preserving user posts and replies.
 const samples={政治:['仕組みがよく分かりました。','いろいろな視点から考えたいです。','次の解説も楽しみです。'],ニュース:['分かりやすい解説でした。','背景も知れてよかったです。','今後の動きも気になります。'],キャンプ:['焚き火の雰囲気がいいですね。','次の休日に行きたくなりました。','キャンプ飯も楽しみです。'],動物:['かわいくて癒やされました。','何度も見てしまいます。','元気に育ってほしいです。'],商品紹介:['比較が参考になりました。','使い心地が気になります。','購入前に見られてよかったです。'],ゲーム:['この場面は熱いですね！','自分でも挑戦してみます。','次回も楽しみです。'],やってみた:['面白い企画ですね！','自分でも試してみたいです。','結果が意外でした。']};
 for(const v of state.videos){for(const c of state.comments[v.id]||[]){const i=[0,1,2].find(i=>c.id===v.id+'-seed-'+i);if(i!==undefined){c.text=(samples[v.category]||['配信楽しみにしていました。','面白かったです。','次回も見ます。'])[i];c.author=['Weekend Viewer','Movie Fan','Daily Note'][i];}}}
 const persist=()=>localStorage.setItem(KEY,JSON.stringify(state));
 const emit=()=>{persist();window.dispatchEvent(new CustomEvent("ytstatechange",{detail:state}))};
 window.YTStore={
  get:()=>state,
  reset:()=>{state=initial();emit()},
  video:id=>state.videos.find(v=>v.id===id),
  channel:id=>state.channels.find(c=>c.id===id),
  update(fn){fn(state);emit()},
  toggle(list,id){this.update(s=>{s[list]=s[list].includes(id)?s[list].filter(x=>x!==id):[...s[list],id]})},
  subscribe(id){this.toggle("subscriptions",id)},
  addHistory(id){this.update(s=>{s.history=[id,...s.history.filter(x=>x!==id)].slice(0,100)})},
  createPlaylist(title,privacy){const id="pl-"+Date.now();this.update(s=>s.playlists.push({id,title,privacy,videoIds:[]}));return id},
  addToPlaylist(pid,vid){this.update(s=>{const p=s.playlists.find(x=>x.id===pid);if(p&&!p.videoIds.includes(vid))p.videoIds.push(vid)})},
  removeFromPlaylist(pid,vid){this.update(s=>{const p=s.playlists.find(x=>x.id===pid);if(p)p.videoIds=p.videoIds.filter(x=>x!==vid)})},
  reply(vid,parent,target,text){let created=null;this.update(s=>{let root=(s.comments[vid]||[]).find(c=>c.id===parent);if(!root)return;let to=(root.replies||[]).find(r=>r.id===target);created={id:'reply-'+Date.now()+'-'+Math.random().toString(36).slice(2,7),author:'あなた',text,age:'たった今',mention:to?'@'+to.author.replace(/\s/g,''):''};(root.replies??=[]).push(created)});return created},
  comment(vid,text){let created=null;this.update(s=>{created={id:"cm-"+Date.now(),author:"あなた",text,age:"たった今"};(s.comments[vid]??=[]).unshift(created)});return created}
 };
})();