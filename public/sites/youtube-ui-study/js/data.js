/* Seed data: デモ用の初期データ。実在のYouTube APIや動画は使用しません。 */
window.YTSeed = {
  channels: [
    {id:"ch-design",name:"Design Lab",handle:"@designlab",avatar:"D",subs:128000,description:"デザイン、UI/UX、制作プロセスを紹介する架空のチャンネル。"},
    {id:"ch-code",name:"Code Studio",handle:"@codestudio",avatar:"C",subs:86400,description:"Web制作とプログラミングの学習チャンネル。"},
    {id:"ch-game",name:"Game Archive",handle:"@gamearchive",avatar:"G",subs:215000,description:"ゲーム表現やゲームデザインを考察する架空チャンネル。"},
    {id:"ch-life",name:"Daily Sketch",handle:"@dailysketch",avatar:"S",subs:43200,description:"日常や創作の記録。"}
  ],
  videos: [
    ["v1","UIデザインの基本原則を15分で整理する","ch-design","UI / UX","12:48","18万回視聴","2日前","#6c8ba4"],
    ["v2","Three.jsで小さな3D空間を作ってみよう","ch-code","Three.js","24:16","9.2万回視聴","1週間前","#385c73"],
    ["v3","優れたWebサイトの情報設計を分析する","ch-design","Web Design","18:02","7.8万回視聴","3日前","#d0a36e"],
    ["v4","ゲームUIの気持ちよさはどこから生まれる？","ch-game","Game Design","16:35","31万回視聴","5日前","#775f91"],
    ["v5","JavaScriptの状態管理を図解してみた","ch-code","JavaScript","21:09","5.4万回視聴","4日前","#537b75"],
    ["v6","タイポグラフィと余白のデザイン","ch-design","Typography","9:42","12万回視聴","6日前","#a46d65"],
    ["v7","インディーゲームの世界観を作る方法","ch-game","Game Design","28:30","42万回視聴","2週間前","#77705c"],
    ["v8","作業環境を整える：デスクツアー","ch-life","Lifestyle","11:22","3.1万回視聴","1日前","#8d9caa"],
    ["v9","CSS Gridでレスポンシブレイアウト","ch-code","CSS","14:06","7.1万回視聴","3週間前","#5c7598"],
    ["v10","ロゴデザインのアイデア展開","ch-design","Graphic Design","19:54","22万回視聴","1か月前","#b27d62"],
    ["v11","ショート動画の編集テンポを研究する","ch-life","Video","0:42","8.6万回視聴","今日","#a75d76"],
    ["v12","Webアプリの画面遷移を設計する","ch-code","Architecture","17:20","4.8万回視聴","昨日","#667e9c"]
  ].map(v=>({id:v[0],title:v[1],channelId:v[2],category:v[3],duration:v[4],views:v[5],age:v[6],color:v[7],description:"この動画はUI Study用のサンプルコンテンツです。画面構成や操作による状態変化を観察できます。",likes:Math.floor(1200+Math.random()*24000)})),
  trends:["UIデザイン","Three.js","ゲームUI","Webアクセシビリティ","生成AIとデザイン","JavaScript","タイポグラフィ","インディーゲーム"]
};
YTSeed.videos.forEach(v=>{v.short=v.id==="v11";v.published="2026年11月20日"});
YTSeed.channels.forEach((c,i)=>{
 for(let j=0;j<3;j++)YTSeed.videos.push({id:"short-"+i+"-"+j,title:["制作の小さなヒント","30秒で見る制作工程","今日のアイデア"][j]+" — "+c.name,channelId:c.id,category:["Design","Code","Game","Lifestyle"][i],duration:"0:"+[30,45,55][j],views:(j+2)+"万回視聴",age:"今日",color:["#657e99","#487b70","#88679a","#b17a68"][i],description:"短い制作プロセスを紹介するサンプル動画。",likes:1200+j*300,short:true});
 YTSeed.videos.push({id:"live-"+i,title:c.name+" 制作ライブ アーカイブ",channelId:c.id,category:"Live",duration:"58:00",views:"1万回視聴",age:"昨日",color:"#455569",description:"ライブ配信のアーカイブを模したサンプル。",likes:500,live:true});
});
