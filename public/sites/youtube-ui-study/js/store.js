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
  comment(vid,text){this.update(s=>{(s.comments[vid]??=[]).unshift({id:"cm-"+Date.now(),author:"あなた",text,age:"たった今"})})}
 };
})();