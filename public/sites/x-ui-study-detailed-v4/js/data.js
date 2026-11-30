const makePost = (id,name,handle,time,avatar,color,text,replies,likes,reposts,views,following=true,topic="デザイン") =>
  ({id,name,handle,time,avatar,color,text,replies,likes,reposts,views,following,topic,liked:false,reposted:false});

const seedPosts = [
makePost("p01","Design Journal","@design_journal","2時間","D","purple","優れたUIは、見た目の美しさだけでなく、情報の優先順位と操作の流れまで設計されている。画面を観察するときは「なぜこの位置なのか」を考えるのが面白い。",18,386,42,"1.2万",true,"デザイン"),
makePost("p02","Creative Coding","@creative_code","4時間","C","green","Three.jsで複数ディスプレイを扱うとき、カメラの投影とワールド座標の関係を整理しておくと実装がかなり分かりやすくなる。",7,129,15,"3,204",true,"プログラミング"),
makePost("p03","映像とデザイン","@visual_notes","6時間","V","orange","今日の制作メモ。情報を詰め込むより、余白を使って視線の流れをつくる。シンプルに見える画面ほど、細かい判断の積み重ねでできている。",12,214,31,"8,912",true,"デザイン"),
makePost("p04","Tech News","@tech_news_jp","8時間","T","blue","WebのUI設計を学ぶなら、実際のサービスを観察して、共通パターンとサービス固有の工夫を切り分けてみるのがおすすめです。",23,502,58,"2.1万",false,"ニュース"),
makePost("p05","UI研究室","@ui_lab_jp","9時間","U","purple","ボタンの見た目を整える前に、押した後に何が起きるのかを決める。状態変化まで設計するとUIの一貫性が上がる。",9,178,22,"5,102",true,"デザイン"),
makePost("p06","Frontend Memo","@frontend_memo","10時間","F","blue","コンポーネントを分ける基準は「再利用するか」だけじゃない。責務がひとつにまとまっているかも大事。",14,243,37,"9,801",true,"プログラミング"),
makePost("p07","Game Graphics","@game_graphics","11時間","G","orange","ゲームのUIは世界観に溶け込ませつつ、必要な情報は一瞬で読み取れる必要がある。この両立が難しくて面白い。",31,617,89,"3.4万",true,"ゲーム"),
makePost("p08","日々の記録","@daily_sketch","12時間","日","green","散歩中に見つけた看板の配色が良かった。日常の中にあるデザインを記録しておくと、制作の引き出しになる。",4,96,8,"2,008",true,"日常"),
makePost("p09","Webアクセシビリティ","@a11y_jp","13時間","A","purple","色だけで状態を伝えない、キーボードでも操作できる、読み上げ順を整える。アクセシビリティは後付けではなく設計の一部。",16,332,71,"1.8万",true,"デザイン"),
makePost("p10","Indie Game Dev","@indie_dev_jp","14時間","I","blue","小さなゲームでも、最初の30秒で何をすればいいか伝わるかどうかで遊びやすさが大きく変わる。",22,408,64,"2.6万",false,"ゲーム"),
makePost("p11","写真のある生活","@photo_days","15時間","P","orange","夕方の光は同じ場所でも毎日違う。写真を撮ると、普段見落としていた色や形に気づける。",6,151,13,"4,311",true,"日常"),
makePost("p12","JavaScript Tips","@js_tips_jp","16時間","J","green","イベント委譲を使うと、後から追加した要素にも同じイベント処理を適用できる。動的リストを扱うときに便利。",11,291,49,"1.1万",true,"プログラミング"),
makePost("p13","映画ログ","@cinema_log","17時間","映","purple","エンドロールまで含めて一本の作品。スタッフの名前を眺める時間も好きです。",3,88,6,"1,920",false,"エンタメ"),
makePost("p14","Product Design","@product_design","18時間","P","blue","ユーザーが迷う場所は、説明を足すより選択肢そのものを整理した方が解決することがある。",19,354,52,"1.5万",true,"デザイン"),
makePost("p15","3Dのメモ","@three_d_note","19時間","3","orange","3D空間のデバッグでは、座標軸やカメラの向きを可視化するだけで原因を見つけやすくなる。",8,207,29,"7,621",true,"プログラミング"),
makePost("p16","ゲーム音楽好き","@game_music","20時間","音","green","ゲーム音楽は同じメロディでも、場面や操作によって印象が変わる。インタラクションと音の関係を考えるのが楽しい。",5,132,17,"3,090",false,"ゲーム"),
makePost("p17","Design Student","@design_student","21時間","S","purple","ラフをたくさん描いてから選ぶと、最初の案に固執しなくなる。手を動かすことで考えが整理される。",13,276,34,"1.0万",true,"デザイン"),
makePost("p18","Tech Watch","@tech_watch_jp","22時間","T","blue","新しい技術を試すときは、最小構成で動作を確認してから機能を増やす。問題の切り分けがしやすい。",27,489,83,"2.8万",false,"ニュース"),
makePost("p19","喫茶店めぐり","@cafe_walk","昨日","喫","orange","作業場所を変えると、考え方まで少し変わる気がする。今日は静かな喫茶店でアイデア出し。",2,73,5,"1,401",true,"日常"),
makePost("p20","Motion Lab","@motion_lab","昨日","M","green","アニメーションは動かすこと自体が目的ではなく、状態の変化や空間のつながりを伝えるために使いたい。",10,238,40,"8,506",true,"デザイン"),
makePost("p21","Indie Watch","@indie_watch","昨日","W","purple","インディーゲームの展示イベントで、開発者本人から制作の話を聞けるのが楽しみ。",7,166,21,"4,120",false,"エンタメ"),
makePost("p22","CSS Archive","@css_archive","昨日","C","blue","CSS GridとFlexboxは競合ではなく得意分野が違う。ページ全体の二次元配置はGrid、部品内の整列はFlexboxが考えやすい。",15,319,55,"1.4万",true,"プログラミング"),
makePost("p23","地域のニュース","@local_news_jp","昨日","N","orange","地域のお店やイベントの情報が、必要な人に届く仕組みをデザインの視点から考えてみたい。",12,194,27,"6,712",false,"ニュース"),
makePost("p24","Book & Design","@book_design","昨日","B","green","良い本の装丁は、タイトルを読む前から内容の温度感を伝えてくれる。紙と印刷の質感も含めてデザインだと思う。",6,143,12,"3,506",true,"デザイン")
];

const seedReplies = {
p01:[{id:"r01",name:"UI研究室",handle:"@ui_lab_jp",avatar:"U",color:"purple",time:"1時間",text:"情報設計の意図を読み解く視点、すごく大切ですね。"} ,{id:"r02",name:"Rin Watanabe",handle:"@rin_design",avatar:"R",color:"me",time:"48分",text:"配置の理由を考えると、普段見ている画面の印象も変わりますね。"}],
p02:[{id:"r03",name:"3Dのメモ",handle:"@three_d_note",avatar:"3",color:"orange",time:"3時間",text:"カメラのローカル座標とワールド座標を分けて考えると整理しやすいです。"}],
p07:[{id:"r04",name:"Game UI Notes",handle:"@game_ui_notes",avatar:"G",color:"green",time:"10時間",text:"チュートリアルで段階的に見せるのも有効ですよね。"}],
p09:[{id:"r05",name:"A11y Design",handle:"@a11y_design",avatar:"A",color:"blue",time:"12時間",text:"最初の設計段階からチェック項目に入れておきたいですね。"}]
};
const seedTrends = [
{ id:"t01",category:"テクノロジー · トレンド",label:"Three.js",posts:2891,group:"トレンド",rank:1},
{ id:"t02",category:"デザイン · トレンド",label:"#Webデザイン",posts:1284,group:"おすすめ",rank:2},
{ id:"t03",category:"日本のトレンド",label:"UI / UX",posts:856,group:"おすすめ",rank:3},
{ id:"t04",category:"ゲーム · トレンド",label:"ゲーム開発",posts:4203,group:"エンタメ",rank:4},
{ id:"t05",category:"プログラミング · トレンド",label:"JavaScript",posts:3520,group:"トレンド",rank:5},
{ id:"t06",category:"ニュース · 日本",label:"デジタル政策",posts:1940,group:"ニュース",rank:6},
{ id:"t07",category:"エンタメ · トレンド",label:"インディーゲーム",posts:1780,group:"エンタメ",rank:7},
{ id:"t08",category:"デザイン · トレンド",label:"モーションデザイン",posts:934,group:"おすすめ",rank:8},
{ id:"t09",category:"テクノロジー · トレンド",label:"生成AI",posts:5620,group:"トレンド",rank:9},
{ id:"t10",category:"ニュース · 日本",label:"地域イベント",posts:720,group:"ニュース",rank:10}
];


window.XSeed={posts:seedPosts,replies:seedReplies,trends:seedTrends};