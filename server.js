// server.js - フェーズ5 (VR背景 + マーカー追従)
// Socket.IO サーバー
//
// プロトコル:
//   - client→server 'pose' { x, y, z, qx, qy, qz, qw } (マーカー空間, メートル)
//   - server→client 'init' { id, self, users } (接続時、hasPose=trueのみ含む)
//   - server→others 'join' { id, ...pose, color } (初回pose受信時)
//   - server→others 'pose' { id, ...pose } (以降のpose更新)
//   - server→others 'leave' { id } (切断時)

const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const certsDir = path.join(__dirname, 'certs');
const certFile = path.join(certsDir, 'cert.pem');
const keyFile  = path.join(certsDir, 'key.pem');

let server, scheme;
if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
  server = https.createServer({
    cert: fs.readFileSync(certFile),
    key:  fs.readFileSync(keyFile),
  }, app);
  scheme = 'https';
} else {
  server = http.createServer(app);
  scheme = 'http';
}

// CORS: 環境変数 ALLOWED_ORIGINS (カンマ区切り) で許可するオリジンを指定可能
// 例: ALLOWED_ORIGINS="https://your-app.web.app,https://your-app.firebaseapp.com"
// 未指定なら * (開発時用)
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
  : '*';
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
  },
});
console.log('CORS allowed origins:', allowedOrigins);
app.use(express.static(path.join(__dirname, 'public')));

const users = new Map();
function randomColor() { return `hsl(${Math.floor(Math.random() * 360)}, 70%, 60%)`; }

// 入室した observer に順番タグ (#1, #2, #3, ...) を付与する counter。
//   ・observer ロールに初めて遷移したタイミングで割当。
//   ・切断しても番号は再利用しない (常にインクリメント)。
let observerCounter = 0;
// 付与可能なカスタムタグの一覧 (master が付け外し可能)
const ALLOWED_CUSTOM_TAGS = new Set(['hole_test', 'plate1', 'plate2', 'top', 'left', 'right', 'snap']);
const ALLOWED_SNAP_FACES = new Set(['+X', '-X', '+Y', '-Y', '+Z', '-Z']);

// space3 のシーンオブジェクト (master が空間に生成する光源等)
//   sceneObjects: id → { id, type, tags, x, y, z, config }
//   type 'light' → tags に 'light' が入る + config.intensity (0-1)
const sceneObjects = new Map();
let sceneObjectCounter = 0;
// 移動 Box (cube1..4) の質量 (kg): name → mass。master が設定、全クライアントで共有。
const cubeMasses = new Map();
// 移動 Box の ownership: name → socket.id。grab した最新クライアントがオーナー。
//   オーナー以外からの objectPose は broadcast 時に無視され、競合を防ぐ。
//   disconnect 時に該当オーナーの cube はすべて owner=null に戻す。
const cubeOwners = new Map();
// 移動 Box の透過度 (name → 0..1)。opacity タグ cube (cube13) 用
const cubeOpacities = new Map();
// space3 のグローバル環境光 (AmbientLight 強度、master スライダーから制御)。
//   light タグ PointLight とは別系統: 全体ベース照度を上げ下げする用途。
let sceneAmbientConfig = { intensity: 0.87 };
let sceneDirConfig     = { intensity: 1.0 };
let scenePointConfig   = { intensity: 0.0 };

// 壁を這う球体 (全クライアント共有)
// s: 周回パラメータ (北→東→南→西、メートル単位、0 で北壁の西端)
// y: 高さ (m)
const orbState = { s: 0, y: 2.5 };

// マルチディスプレイのオフアクシス投影用 共通視点位置
let viewerEye = { x: 0, y: 1.5, z: 0 };

// GPU 波動シミュレーション共有パラメータ (master が変更、全クライアントへ配信)
//   rippleMinM / rippleMaxM: 発生する波紋の直径 min / max (メートル)
//   waveSpeed              : 0-20 の抽象値、client 側で c² にマップ
//   rippleSpawnRate        : 自動発生の頻度 (回/秒、0 = 自動発生なし)
let shaderConfig = { rippleMinM: 0.5, rippleMaxM: 1.5, waveSpeed: 0.6, rippleSpawnRate: 0.05 };

// FogExp2 密度共有パラメータ (space2 で使用、master が変更 → 全クライアントへ配信)
//   density: 0 = フォグ無し、0.06 = ゆるめ、0.12 = 中、0.3 = 濃密、0.1 = デフォルト
let fogConfig = { density: 0.0 };

// space2 ペイントモード: null | 'wood' | 'river' | 'sky' (exclusive)
//   master の toggle で切替、camera ロールのクライアントは state.myColor を上書きしてスプレー色を変更
let currentPaintMode = null;

// オブジェクト移動感度 (space2 で使用、master が変更 → 全クライアントへ配信)
//   sensitivity: px/m。ドラッグ移動時、この px 動く毎に 1m スナップ (小=敏感、大=鈍感)
let moveConfig = { sensitivity: 10 };

// space3 検証用トグル (master → 全クライアント配信)
//   effect1: スマホ空間表示モード — false=VR 空間 (既定), true=AR passthrough
//   effect2: 視錐台レイアウト — false=Canvas-plane, true=実視点 (apex=avatar)
//   effect3: Fog 中心 — false=カメラ基準, true=原点固定
//   effect4: cube しなりモード — false=直結ばね, true=2段ばね+向き追従 (遠心力感)
//   新規接続時にも initEffects で現在値を送る
// 効果2 (camera のスプレー缶 UI モード) はデフォルト ON 恒常化
// 初期状態 (案 X): Shibuya skydome + content は常時表示 (baseline)、効果6 (Shibuya タイル) は OFF
//   効果5 (Google) / 効果13 (default 室内) は明示的 ON 時のみ表示
let effectState = { 1: true, 2: true, 3: false, 4: false, 5: false, 6: false, 7: false, 13: false, 14: false, 15: false, 16: false, 17: false };
// シーンモード: 'sphere' = 球体ワールド (default), 'plane' = 平面床 (従来)
// 各効果は所属モードが ON の時のみ機能する
let sceneMode = 'sphere';
// 窓枠グリッド自動生成用 seed: 接続時ごとに新規生成 (案 S-2、クライアント別固有窓)

// space3 スプレー履歴 (dome 上の全打点)。新規接続時に sprayBatch で送信して同期。
//   各要素: { u, v, c (hex 6文字) } — 1 件 ~24 bytes
//   SPRAY_HISTORY_CAP を超えた分は古い順に捨てる (リングバッファ的に運用)
const SPRAY_HISTORY_CAP = 20000;
let sprayHistory = [];
let sprayHistory2 = [];   // space2 専用アトラス UV 履歴

// space2 のシーン内オブジェクト位置 (name → {x,y,z}) — 全クライアント同期用
//   誰かが cube1 等を動かしたら、他クライアントに反映 & 新規参加者にも初期状態として配信
const objectPoses = new Map();

// 各周回オブジェクトの「累積位相 (factor-秒)」「位相凍結時刻 (ms)」「現在の倍率」
//   theta(t) = phase + factor * (Date.now() - t0) / 1000     (factor-秒単位、client が baseOmega を掛けて rad/距離 にする)
//   サーバーは baseOmega を知らないが phase/t0/factor だけで完全に同期させられる。
//   全クライアントは Date.now() (絶対時刻) を共有しているのでロード開始タイミングに依らず同じ位置を計算する。
// 全クライアントが共有できる固定エポック (= Unix epoch 0)。
// 各クライアントの初期 t0 も 0 にしておけば、broadcast 受信前後で位置が飛ばない。
const ORBIT_EPOCH = 0;
let orbitState = {
  whale: { phase: 0, t0: ORBIT_EPOCH, factor: 1.0 },
  fox:   { phase: 0, t0: ORBIT_EPOCH, factor: 1.0 },
  human: { phase: 0, t0: ORBIT_EPOCH, factor: 1.0 },
};
// 後方互換: 旧 orbitSpeeds API を引き続き露出 (現在の倍率だけ)
function orbitSpeedsBroadcastObj() {
  return {
    // クライアントがサーバー時刻に同期するためのアンカー
    //   client は (serverNow - 受信時の Date.now()) でオフセットを記録し、
    //   以降の orbit 計算は (Date.now() + offset) を「サーバー時刻」として扱う
    serverNow: Date.now(),
    whale: orbitState.whale.factor, whalePhase: orbitState.whale.phase, whaleT0: orbitState.whale.t0,
    fox:   orbitState.fox.factor,   foxPhase:   orbitState.fox.phase,   foxT0:   orbitState.fox.t0,
    human: orbitState.human.factor, humanPhase: orbitState.human.phase, humanT0: orbitState.human.t0,
  };
}

// 効果15 情報空間360 設定 (全クライアント共有、master/snap-panel から変更)
const info360Config = {
  rate: 28, size: 150, speed: 100, limit: 500, life: 5, fade: 1,
  pattern: 'mix', idle: true, ratio: 70
};

// STYLE タブ 設定 (snap-panel から変更、全クライアント共有)
//   floorOpacity: 0..1 床面の不透明度 (1=完全不透明)
// 球体モード 動的 TreeVoxel 管理
//   key: /youtube ソケット id (spawn 発起者)、value: { treeId, nx, ny, nz, growth, branching, comments, replies }
//   /youtube 入室時に生成、/youtube ソケット切断時に fade-out broadcast
//   新規 space2 接続時に既存ツリーを全て配信 (resync)
const activeTrees = new Map();
// /home sign-in token → signInTime 記録 (同時最大 8 人、LRU 風に最古を破棄)
const USER_TOKENS_MAX = 8;
const userTokens = new Map();   // userToken → { signInTime: epoch ms }
function _recordSignIn(token, signInTime) {
  if (!token) return;
  if (userTokens.has(token)) { userTokens.delete(token); userTokens.set(token, { signInTime }); return; }
  userTokens.set(token, { signInTime });
  while (userTokens.size > USER_TOKENS_MAX) {
    const first = userTokens.keys().next().value;
    userTokens.delete(first);
  }
}
let treeIdCounter = 0;

// 球体モード ランダム TreeVoxel (サーバー自動 spawn、/youtube 無関係)
//   slot ベース個別タイマー: 各 slot が独立に 60〜90 秒 ランダム寿命、死後は次 tick で respawn
//   (tick 粒度 10 秒により 0〜10 秒の自然な "ゼロの瞬間" が発生 = 揺らぎ)
//   起動時は slot[0] 即時 / slot[1] 20〜40 秒遅延 で staggered 起動
//   key: treeId、value: { fadeAt, nx, ny, nz, growth, branching, color }
const randomTrees = new Map();
let randomTreeCounter = 0;
const RANDOM_TREE_LIFE_MIN_MS = 30000;    // 30 秒
const RANDOM_TREE_LIFE_MAX_MS = 60000;    // 60 秒
const RANDOM_TREE_TICK_MS = 1000;         // 保守 tick 1 秒粒度 (案 イ: slot 同期回避)
const RANDOM_TREE_DEATH_GAP_MIN_MS = 1000;  // 案 ア: 死後ギャップ 1〜4 秒ランダム
const RANDOM_TREE_DEATH_GAP_MAX_MS = 4000;
const RANDOM_TREE_SLOT_COUNT = 2;
const RANDOM_TREE_STAGGER_MIN_MS = 20000; // 2 本目の初期 stagger 20〜40 秒
const RANDOM_TREE_STAGGER_MAX_MS = 40000;
// 初回 spawn 基準時刻がサーバー起動時にずれてしまうと、client が遅れて接続した際に
// slot[1] の stagger が既に消費済みとなり同時 spawn してしまう。
// 最初に 1 本でも実 spawn 成功した時点で残り空 slot の stagger を仕切り直す。
let randomTreeInitialStaggerLocked = false;
const RANDOM_TREE_PALETTE = [0x22d3ee, 0xf472b6, 0xa78bfa, 0xfacc15, 0x4ade80,
                             0xf97316, 0x60a5fa, 0xef4444, 0xec4899, 0x14b8a6];
// slot = { treeId: string|null, nextSpawnAt: number(ms) }
const randomTreeSlots = [];
(function _initRandomTreeSlots() {
  const now = Date.now();
  for (let i = 0; i < RANDOM_TREE_SLOT_COUNT; i++) {
    const stagger = (i === 0) ? 0
      : RANDOM_TREE_STAGGER_MIN_MS + Math.random() * (RANDOM_TREE_STAGGER_MAX_MS - RANDOM_TREE_STAGGER_MIN_MS);
    randomTreeSlots.push({ treeId: null, nextSpawnAt: now + stagger });
  }
})();

// 球面上の normal (unit vec) を視線方向にランダム回転: θ ∈ [20°, 40°] + Δ ∈ ±20°
//   (Three.js なし、Rodrigues 回転公式)
//   x,y,z: クライアント位置 (球面上の立ち位置 → normalize で normal)
//   qx,qy,qz,qw: クライアント quaternion (forward 算出に使用)
//     forward = (0,0,-1).applyQuaternion(q) → 接線成分だけ取り出し、その方向に回転
function rotateSpawnNormal(x, y, z, qx, qy, qz, qw, opts) {
  const nL = Math.sqrt(x*x + y*y + z*z) || 1;
  const n = [x/nL, y/nL, z/nL];
  // forward = (0,0,-1).applyQuaternion(q)
  //   quat × vec 公式: v' = v + 2*cross(q.xyz, cross(q.xyz,v) + q.w*v)
  //   v = (0,0,-1) に特化すると:
  const f = [
    -2 * (qx*qz + qw*qy),
    -2 * (qy*qz - qw*qx),
    -(1 - 2*(qx*qx + qy*qy))
  ];
  // forward の normal 方向成分を除去 → 接線 forward
  const fDotN = f[0]*n[0] + f[1]*n[1] + f[2]*n[2];
  let t = [f[0] - n[0]*fDotN, f[1] - n[1]*fDotN, f[2] - n[2]*fDotN];
  let tL = Math.sqrt(t[0]*t[0]+t[1]*t[1]+t[2]*t[2]);
  // forward が normal とほぼ平行なら、fallback に worldY (または worldX)
  if (tL < 0.01) {
    const refY = Math.abs(n[1]) > 0.98 ? [1,0,0] : [0,1,0];
    const d2 = refY[0]*n[0] + refY[1]*n[1] + refY[2]*n[2];
    t = [refY[0]-n[0]*d2, refY[1]-n[1]*d2, refY[2]-n[2]*d2];
    tL = Math.sqrt(t[0]*t[0]+t[1]*t[1]+t[2]*t[2]) || 1;
  }
  const tn = [t[0]/tL, t[1]/tL, t[2]/tL];   // 接線 forward (unit)
  // 回転軸 = cross(normal, tangentForward)
  //   この axis 周りに n を θ 回転すると、n は tangentForward 方向へ進む
  const ax = [
    n[1]*tn[2] - n[2]*tn[1],
    n[2]*tn[0] - n[0]*tn[2],
    n[0]*tn[1] - n[1]*tn[0],
  ];
  const aL = Math.sqrt(ax[0]*ax[0]+ax[1]*ax[1]+ax[2]*ax[2]) || 1;
  const a = [ax[0]/aL, ax[1]/aL, ax[2]/aL];
  // θ / Δ はオプションで上書き可 (ランダム TreeVoxel 用に広めの範囲を指定)
  //   default: θ ∈ [20°, 40°], Δ ∈ ±20° (/youtube 入室 tree)
  //   custom : opts.thetaMin / thetaMax / deltaHalf (degrees)
  const o = opts || {};
  const thetaMin = (typeof o.thetaMin === 'number') ? o.thetaMin : 20;
  const thetaMax = (typeof o.thetaMax === 'number') ? o.thetaMax : 40;
  const deltaHalf = (typeof o.deltaHalf === 'number') ? o.deltaHalf : 20;
  const theta = (thetaMin + Math.random() * (thetaMax - thetaMin)) * Math.PI / 180;
  const delta = ((Math.random() - 0.5) * (deltaHalf * 2)) * Math.PI / 180;
  // Step1: n を axis 周りに theta 回転 (axis ⊥ n なので dot=0 の簡略式)
  let ct = Math.cos(theta), st = Math.sin(theta);
  const cx = a[1]*n[2] - a[2]*n[1];
  const cy = a[2]*n[0] - a[0]*n[2];
  const cz = a[0]*n[1] - a[1]*n[0];
  let r = [ n[0]*ct + cx*st, n[1]*ct + cy*st, n[2]*ct + cz*st ];
  // Step2: 結果を n 周りに delta 回転 (Rodrigues 一般式、dot != 0)
  ct = Math.cos(delta); st = Math.sin(delta);
  const dot = n[0]*r[0] + n[1]*r[1] + n[2]*r[2];
  const cx2 = n[1]*r[2] - n[2]*r[1];
  const cy2 = n[2]*r[0] - n[0]*r[2];
  const cz2 = n[0]*r[1] - n[1]*r[0];
  r = [
    r[0]*ct + cx2*st + n[0]*dot*(1-ct),
    r[1]*ct + cy2*st + n[1]*dot*(1-ct),
    r[2]*ct + cz2*st + n[2]*dot*(1-ct),
  ];
  // 正規化
  const rL = Math.sqrt(r[0]*r[0]+r[1]*r[1]+r[2]*r[2]) || 1;
  return { nx: r[0]/rL, ny: r[1]/rL, nz: r[2]/rL };
}

const styleConfig = {
  floorOpacity: 1.0,
  fixedCubePaused: false,
  sphRadius: 10,          // 球体ワールド 半径 (8..80m)
  sphFov: 90,             // 球体ワールド カメラ FOV (50..150°)
  sphOverview: false,     // 球体ワールド Overview モード (true=俯瞰 / false=主観)
  sphGrowth: 100,         // TreeVoxel 成長度 (0..200、100%基準)
  sphBranching: 55,       // TreeVoxel 分岐度 (0..100)
  sphPaintColorOverride: null,  // 球面侵食塗りの共通色上書き (null = 既定 videoId ハッシュ色、整数 hex = 全塗り統一色)
  commentPopSound: false,       // /youtube コメント受信時の pop sound 再生 (観測者/マスター側で発音)
  sphDimEnabled: true,          // 球体モード 全体照明低下 (TreeVoxel 以外) ON/OFF — 標準 ON
  sphDimLevel:   0.7,           // 全体照明の係数 (0.0=真暗 / 1.0=通常)、ON 時に適用
  bgmVolume:     0.3,           // BGM 音量 (0..1、トグル ON 時の初期値)
  // 案D: 色相=pulse / 明度=下地 の合成に使う BOOST 係数 (下地輝度の増幅)
  landscapeGrassBoost: 2.2,     // 草 ripple glow BOOST (0..5)
  landscapeRockBoost:  1.8,     // 岩 ripple glow BOOST (0..5)
  treePulseBoost:      3.0,     // Tree Pulse BOOST (枝 diffuse が暗い分、強めに) (0..10)
};

// Tweet ポスト → 草原％ 上昇 のレート制限 Map (socket.id → 最終受理 ms)
//   Q5=b: 同一 socket あたり 1 秒 1 件まで加算
const _tweetPostedLast = new Map();
const TWEET_GRASS_DELTA = 2.0;       // Q2=c: 1 ポストあたり +2%
const TWEET_GRASS_MAX   = 80.0;      // Q4=b: grass 上限 80%
// landscapeConfig.grassPct を Δ だけ増やし、river/rock から現比率で Δ を差し引く
//   実際に増やせる量は min(Δ, 80-grass, river+rock)
function _applyTweetPostedToLandscape() {
  const g0 = landscapeConfig.grassPct;
  const r0 = landscapeConfig.riverPct;
  const k0 = landscapeConfig.rockPct;
  const headroom = Math.max(0, Math.min(TWEET_GRASS_MAX - g0, r0 + k0));
  const delta = Math.min(TWEET_GRASS_DELTA, headroom);
  if (delta <= 0) return;
  // Q3=a: 比率維持 — river/rock の現在の比率に応じて delta を配分
  const sum = r0 + k0;
  let dr, dk;
  if (sum > 0) {
    dr = delta * (r0 / sum);
    dk = delta * (k0 / sum);
  } else {
    dr = 0; dk = 0;
  }
  // 片方が 0 を切ったら残りを他方へ寄せる
  if (r0 - dr < 0) { const over = (dr - r0); dr = r0; dk += over; }
  if (k0 - dk < 0) { const over = (dk - k0); dk = k0; dr += over; }
  landscapeConfig.grassPct = Math.min(TWEET_GRASS_MAX, g0 + delta);
  landscapeConfig.riverPct = Math.max(0, r0 - dr);
  landscapeConfig.rockPct  = Math.max(0, k0 - dk);
  io.emit('landscapeConfig', landscapeConfig);
}

// 球体ワールド ランドスケープ設定 (rock / grass / river 領域の面積比率 + 河川パラメータ)
//   seed: 24000 サンプル生成の決定論的 seed (起動時固定、全クライアント共通)
//   rockPct/grassPct/riverPct: 0..100 (合計 ≤ 100、超過時は river 優先 → grass → rock の順でクリップ)
//   riverY0: 緯度オフセット (-0.6..+0.6)、riverPhi0: 経度回転 (-π..+π)
//   書込権: master + snap-panel ロールのみ
const landscapeConfig = {
  seed:      1,          // 固定値 (サーバ起動時決定)
  rockPct:   20,
  grassPct:  35,
  riverPct:  10,
  riverY0:   0,
  riverPhi0: 0,
};
function _clampPct(v, lo, hi) { v = Number(v); if (!isFinite(v)) return 0; return Math.max(lo, Math.min(hi, v)); }

io.on('connection', (socket) => {
  const color = randomColor();
  const me = {
    color,
    role: 'camera',
    lightOn: false,
    x: 0, y: 0, z: 0,
    qx: 0, qy: 0, qz: 0, qw: 1,
    hasPose: false,
    // ディスプレイ設定: クライアントが自身の物理サイズを送信、master が向きと offaxis を設定
    display: {
      width: 0.5,  // m (クライアントが上書き)
      height: 0.3, // m
      yaw: 0,      // 度
      pitch: 0,    // 度
      roll: 0,     // 度
      offaxis: false,
    },
    // 入室順タグ (observer ロールへの遷移時に割当、以後不変)。null = 未割当。
    entryTag: null,
    // master が付与するカスタムタグ (ALLOWED_CUSTOM_TAGS のみ)
    customTags: [],
    // snap タグ ON 時にクライアントが報告する、現在スナップ中の壁面 ('+X' 等、未スナップは null)
    snapFace: null,
  };
  users.set(socket.id, me);
  console.log(`[+] ${socket.id} (total=${users.size})`);

  const existing = {};
  for (const [id, u] of users.entries()) {
    if (id !== socket.id && u.hasPose) existing[id] = u;
  }
  socket.emit('init', { id: socket.id, self: me, users: existing });
  // 接続時に現在の orb 位置を送る
  socket.emit('orb', orbState);
  // 接続時に viewerEye も送る
  socket.emit('viewerEye', viewerEye);
  // 接続時に全周回オブジェクトの速度倍率を送る
  socket.emit('orbitSpeed', orbitSpeedsBroadcastObj());
  // 接続直後に現在のシェーダー設定 (波紋 min/max, 波速) を送る
  socket.emit('shaderConfig', shaderConfig);
  // 接続直後に現在の fog 設定 (space2 のみ利用、他クライアントは無視)
  socket.emit('fogConfig', fogConfig);
  // 現在のペイントモード (null | wood | river | sky) を接続直後に送信
  socket.emit('paintMode', { mode: currentPaintMode });
  // 接続直後に現在の移動感度 (space2 のみ利用)
  socket.emit('moveConfig', moveConfig);
  // 接続直後に space3 検証トグルの現在値を配信 (新規 camera クライアントの初期モード決定用)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]) {
    socket.emit('effectState', { effect: n, on: !!effectState[n] });
  }
  // 窓枠グリッド seed を配信 (接続時にクライアント別の新規 seed を生成)
  const clientFrameSeed = Math.floor(Math.random() * 0xFFFFFFFF);
  socket.emit('frameSeed', { seed: clientFrameSeed });
  // 効果15 情報空間360 設定値を接続直後に配信
  socket.emit('info360Config', info360Config);
  socket.emit('styleConfig', styleConfig);
  socket.emit('landscapeConfig', landscapeConfig);
  socket.emit('sceneMode', sceneMode);
  // 既存の動的 TreeVoxel を resync (新規接続時に全ツリーを個別送信)
  //   + 各 tree の comments / replies 履歴も個別に送信 (Q2-E=a)
  for (const [, entry] of activeTrees) {
    socket.emit('siteAction', {
      clientId: 'server', site: 'server', action: 'tree-spawn-sphere',
      t: Date.now(), treeId: entry.treeId,
      nx: entry.nx, ny: entry.ny, nz: entry.nz,
      growth: entry.growth, branching: entry.branching,
      signInTime: entry.signInTime || null,
      currentPlayTime: entry.currentPlayTime || 0,
    });
    // 球面侵食塗り: 現在の paint state を resync
    {
      const nowMs = Date.now();
      const effectiveAccum = (entry.accumPlayMs || 0) +
        ((entry.playing && entry.playStartAt !== null) ? Math.max(0, nowMs - entry.playStartAt) : 0);
      socket.emit('siteAction', {
        clientId: 'server', site: 'server', action: 'tree-paint-state',
        t: nowMs, treeId: entry.treeId, target: entry.currentVid || '',
        playing: !!entry.playing, accumPlayMs: effectiveAccum,
        serverNow: nowMs,
      });
    }
    // Q2: comments 順に resync
    if (Array.isArray(entry.comments)) {
      for (const c of entry.comments) {
        socket.emit('siteAction', {
          clientId: 'server', site: 'server', action: 'yt-comment',
          t: Date.now(), treeId: entry.treeId, commentId: c.id,
        });
      }
    }
    // Q2: replies 順に resync (親 → 子)
    if (entry.replies && typeof entry.replies === 'object') {
      for (const parentId in entry.replies) {
        const list = entry.replies[parentId];
        if (!Array.isArray(list)) continue;
        for (const r of list) {
          socket.emit('siteAction', {
            clientId: 'server', site: 'server', action: 'yt-reply',
            t: Date.now(), treeId: entry.treeId, replyId: r.id, parent: parentId,
          });
        }
      }
    }
  }
  // ランダム tree (サーバー自動 spawn) の resync
  for (const [treeId, entry] of randomTrees) {
    socket.emit('siteAction', {
      clientId: 'server', site: 'server', action: 'tree-spawn-sphere',
      t: Date.now(), treeId,
      nx: entry.nx, ny: entry.ny, nz: entry.nz,
      growth: entry.growth, branching: entry.branching,
      color: entry.color, kind: 'random',
      signInTime: entry.signInTime || null,
    });
  }
  // 接続直後に space3 スプレー履歴をまとめて配信 (チャンク化して送信、新規接続者に塗りを同期)
  if (sprayHistory.length > 0) {
    const CHUNK = 1000;
    for (let i = 0; i < sprayHistory.length; i += CHUNK) {
      socket.emit('sprayBatch', sprayHistory.slice(i, i + CHUNK));
    }
  }
  // space2 専用スプレー履歴配信 (space3 クライアントは 'sprayBatch2' を購読しないので無害)
  if (sprayHistory2.length > 0) {
    const CHUNK = 1000;
    for (let i = 0; i < sprayHistory2.length; i += CHUNK) {
      socket.emit('sprayBatch2', sprayHistory2.slice(i, i + CHUNK));
    }
  }
  // 接続直後にサーバー保持中の全オブジェクト位置を配信 (新規参加者への初期状態同期)
  for (const [name, pose] of objectPoses.entries()) {
    socket.emit('objectPose', { name, x: pose.x, y: pose.y, z: pose.z });
  }
  // space3 のシーンオブジェクト (光源等) を配信
  for (const obj of sceneObjects.values()) {
    socket.emit('sceneObjectCreated', obj);
  }
  // space3 グローバル環境光の現在値
  socket.emit('sceneAmbient', sceneAmbientConfig);
  socket.emit('sceneDirLight', sceneDirConfig);
  socket.emit('scenePointLight', scenePointConfig);
  // 既存の cube 質量設定を配信
  for (const [name, mass] of cubeMasses.entries()) {
    socket.emit('cubeMass', { name, mass });
  }
  // 既存の cube ownership を配信 (非 null のみ)
  for (const [name, owner] of cubeOwners.entries()) {
    if (owner) socket.emit('cubeOwnership', { name, owner });
  }
  // 既存の cube opacity を配信
  for (const [name, opacity] of cubeOpacities.entries()) {
    socket.emit('cubeOpacity', { name, opacity });
  }

  socket.on('orb', (data) => {
    if (typeof data.s === 'number' && typeof data.y === 'number' &&
        isFinite(data.s) && isFinite(data.y)) {
      orbState.s = data.s;
      orbState.y = data.y;
      socket.broadcast.emit('orb', orbState);
    }
  });

  socket.on('pose', (pose) => {
    const u = users.get(socket.id);
    if (!u) return;
    const wasFirst = !u.hasPose;
    if (pose.role === 'camera' || pose.role === 'observer' || pose.role === 'master') u.role = pose.role;
    if (typeof pose.x === 'number') u.x = pose.x;
    if (typeof pose.y === 'number') u.y = pose.y;
    if (typeof pose.z === 'number') u.z = pose.z;
    if (typeof pose.qx === 'number') u.qx = pose.qx;
    if (typeof pose.qy === 'number') u.qy = pose.qy;
    if (typeof pose.qz === 'number') u.qz = pose.qz;
    if (typeof pose.qw === 'number') u.qw = pose.qw;
    // 塗装色更新 (sprayer のランダム色 / paint mode 変更の同期用)
    if (typeof pose.c === 'string' && pose.c.length > 0 && pose.c.length < 16) u.color = pose.c;
    u.hasPose = true;

    // 案 C: この接続が最初に hasPose=true になった瞬間、spawn 可能な空 slot があれば即 kick
    //   (起動直後の即時 spawn が候補ゼロで skip された場合の救済)
    if (wasFirst && (u.role === 'master' || u.role === 'observer' || u.role === 'camera')) {
      const nowMs = Date.now();
      const hasReadyEmpty = randomTreeSlots.some(s => s.treeId === null && nowMs >= s.nextSpawnAt);
      if (hasReadyEmpty) {
        console.log('[random-tree-kick] triggered by first-pose socket=' + socket.id + ' role=' + u.role);
        randomTreeMaintenanceTick();
      }
    }

    // 入室時に 1 度だけ entryTag を割り当てる (#1, #2, ...)
    //   旧: observer ロールのみ対象 → 修正: 全ロール (camera/observer/master) に付与し、
    //       送信者自身にも 'selfEntryTag' で通知 (broadcast だけでは本人に届かないため)
    if (!u.entryTag) {
      observerCounter++;
      u.entryTag = '#' + observerCounter;
      socket.emit('selfEntryTag', { entryTag: u.entryTag });
    }

    if (wasFirst) {
      socket.broadcast.emit('join', {
        id: socket.id, color: u.color, role: u.role, lightOn: u.lightOn,
        display: u.display,
        entryTag: u.entryTag, customTags: u.customTags,
        snapFace: u.snapFace,
        x: u.x, y: u.y, z: u.z,
        qx: u.qx, qy: u.qy, qz: u.qz, qw: u.qw,
      });
    } else {
      socket.broadcast.emit('pose', {
        id: socket.id, role: u.role,
        entryTag: u.entryTag,
        x: u.x, y: u.y, z: u.z,
        qx: u.qx, qy: u.qy, qz: u.qz, qw: u.qw,
        c: u.color,  // 塗装色の継続同期
      });
    }
  });

  // 懐中電灯 ON/OFF 同期
  socket.on('light', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    if (typeof data.on === 'boolean') u.lightOn = data.on;
    socket.broadcast.emit('light', { id: socket.id, on: u.lightOn });
  });

  // クライアントから自身の物理ディスプレイサイズ報告
  socket.on('displaySize', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    if (typeof data.width === 'number' && data.width > 0) u.display.width = data.width;
    if (typeof data.height === 'number' && data.height > 0) u.display.height = data.height;
    socket.broadcast.emit('displayConfig', { id: socket.id, display: u.display });
  });

  // ディスプレイ向き / オフアクシス / サイズ 設定
  //   - master: 任意の targetId に対し他人 / 自分の display を変更可
  //   - non-master: targetId を省略 (= 自身) のみ許可
  // これでオブザーバー自身の offaxis トグルもサーバーへ反映され、その後に master が
  // controlPose+displayConfig (yaw/pitch/roll のみ) を打っても offaxis が保持される。
  socket.on('displayConfig', (data) => {
    const sender = users.get(socket.id);
    if (!sender || !data) return;
    const isMaster = (sender.role === 'master');
    const targetId = (typeof data.targetId === 'string') ? data.targetId : socket.id;
    if (!isMaster && targetId !== socket.id) return;  // 非 master は自分以外を変更不可
    const target = users.get(targetId);
    if (!target) return;
    if (typeof data.yaw === 'number') target.display.yaw = data.yaw;
    if (typeof data.pitch === 'number') target.display.pitch = data.pitch;
    if (typeof data.roll === 'number') target.display.roll = data.roll;
    if (typeof data.offaxis === 'boolean') target.display.offaxis = data.offaxis;
    if (typeof data.width === 'number' && data.width > 0) target.display.width = data.width;
    if (typeof data.height === 'number' && data.height > 0) target.display.height = data.height;
    io.emit('displayConfig', { id: targetId, display: target.display });
  });

  // Master からの viewerEye 設定
  socket.on('viewerEye', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (typeof data.x === 'number') viewerEye.x = data.x;
    if (typeof data.y === 'number') viewerEye.y = data.y;
    if (typeof data.z === 'number') viewerEye.z = data.z;
    io.emit('viewerEye', viewerEye);
  });

  // スプレーイベント中継 (全クライアントに同じパルスを再生させる)
  //   data = { x, y, z, dx, dy, dz, color, halfAngle, time }
  socket.on('spray', (data) => {
    if (!data || typeof data !== 'object') return;
    socket.broadcast.emit('spray', data);
  });

  // 波紋イベント中継 (GPU 波動シミュレーション用: 発生位置 + 強度 + 時刻)
  //   data = { u, v, strength, radius, time }
  //   各クライアントが同一シミュレーションを走らせるので状態全体は送らない
  socket.on('ripple', (data) => {
    if (!data || typeof data !== 'object') return;
    socket.broadcast.emit('ripple', data);
  });

  // master からのシェーダー制御設定 (波紋 min/max, 波速) → 全クライアントへ配信
  socket.on('shaderConfig', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data !== 'object') return;
    if (typeof data.rippleMinM === 'number' && isFinite(data.rippleMinM)) {
      shaderConfig.rippleMinM = Math.max(0.05, Math.min(10, data.rippleMinM));
    }
    if (typeof data.rippleMaxM === 'number' && isFinite(data.rippleMaxM)) {
      shaderConfig.rippleMaxM = Math.max(0.1, Math.min(10, data.rippleMaxM));
    }
    if (typeof data.waveSpeed === 'number' && isFinite(data.waveSpeed)) {
      shaderConfig.waveSpeed = Math.max(0, Math.min(20, data.waveSpeed));
    }
    if (typeof data.rippleSpawnRate === 'number' && isFinite(data.rippleSpawnRate)) {
      shaderConfig.rippleSpawnRate = Math.max(0, Math.min(20, data.rippleSpawnRate));
    }
    // min > max のときは自動スワップ
    if (shaderConfig.rippleMinM > shaderConfig.rippleMaxM) {
      const t = shaderConfig.rippleMinM;
      shaderConfig.rippleMinM = shaderConfig.rippleMaxM;
      shaderConfig.rippleMaxM = t;
    }
    io.emit('shaderConfig', shaderConfig);
  });

  // space2 オブジェクト位置同期 (誰でも emit 可 = 全クライアントで cube1 等を動かせる)
  //   data: { name: 'cube1', x, y, z }
  //   受信 → 保持 → 送信元以外に broadcast
  socket.on('objectPose', (data) => {
    if (!data || typeof data.name !== 'string') return;
    if (typeof data.x !== 'number' || typeof data.y !== 'number' || typeof data.z !== 'number') return;
    if (!isFinite(data.x) || !isFinite(data.y) || !isFinite(data.z)) return;
    // ownership チェック: 送信者が cube の所有者 (cubeOwners.get(name) === socket.id) でなければ無視
    //   → 誤って送られてきた位置を他クライアントへブロードキャストして競合を起こすのを防ぐ
    const curOwner = cubeOwners.get(data.name);
    if (curOwner && curOwner !== socket.id) return;
    const pose = { x: data.x, y: data.y, z: data.z };
    if (typeof data.qx === 'number') { pose.qx = data.qx; pose.qy = data.qy; pose.qz = data.qz; pose.qw = data.qw; }
    objectPoses.set(data.name, pose);
    socket.broadcast.emit('objectPose', Object.assign({ name: data.name }, pose));
  });

  // 移動 Box の ownership transfer (grab 時に送信者が宣言、全クライアントへ配信 + 保存)
  //   ・サーバー保存で、新規参加者にも初期配信される (下記 connection 時)
  //   ・disconnect 時に所有権を自動解放
  socket.on('cubeOwnership', (data) => {
    if (!data || typeof data.name !== 'string') return;
    const owner = (typeof data.owner === 'string') ? data.owner : null;
    if (owner && owner !== socket.id) return;   // 他人のアカウントで宣言は拒否
    cubeOwners.set(data.name, owner);
    io.emit('cubeOwnership', { name: data.name, owner });
  });

  // cubeHold: 掴み状態 (held) の全視点同期 — rope ビジュアライザー用
  //   data = { name, heldBy } : heldBy は自分の socket.id または null (release)
  //   自分の id 以外からの heldBy=非 null は拒否 (なりすまし防止)
  socket.on('cubeHold', (data) => {
    if (!data || typeof data.name !== 'string') return;
    const heldBy = (typeof data.heldBy === 'string') ? data.heldBy : null;
    if (heldBy && heldBy !== socket.id) return;
    io.emit('cubeHold', { name: data.name, heldBy });
  });

  // cubeOpacity: cube の透過度 (0-1) 全視点同期
  socket.on('cubeOpacity', (data) => {
    if (!data || typeof data.name !== 'string' || typeof data.opacity !== 'number') return;
    const o = Math.max(0, Math.min(1, data.opacity));
    cubeOpacities.set(data.name, o);
    io.emit('cubeOpacity', { name: data.name, opacity: o });
  });

  // Master からのオブジェクト移動感度設定 (space2 で使用)
  socket.on('moveConfig', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data !== 'object') return;
    if (typeof data.sensitivity === 'number' && isFinite(data.sensitivity)) {
      moveConfig.sensitivity = Math.max(5, Math.min(500, data.sensitivity));
    }
    io.emit('moveConfig', moveConfig);
  });

  // Master からの FogExp2 密度設定 (space2 で使用)
  //   0-1 の範囲でクランプ、全クライアントへ配信 (未対応クライアントは受信して無視)
  socket.on('fogConfig', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data !== 'object') return;
    if (typeof data.density === 'number' && isFinite(data.density)) {
      fogConfig.density = Math.max(0, Math.min(1, data.density));
    }
    io.emit('fogConfig', fogConfig);
  });

  // space2 ペイントモード (master のみ変更可、全クライアントへ再配信)
  //   data: { mode: null | 'wood' | 'river' | 'sky' }
  socket.on('paintMode', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data) return;
    const m = data.mode;
    if (m !== null && m !== 'wood' && m !== 'river' && m !== 'sky') return;
    currentPaintMode = m;
    io.emit('paintMode', { mode: currentPaintMode });
  });

  // space3 スプレー発射 (全ロールが発火可、broadcast して全員に反映)
  //   data: { u, v, c (hex) } — 1 件 20Hz 以下の軽量イベント想定
  //   履歴に蓄積 (CAP 超えたら古いものから削除) → 新規接続者へのリプレイ用
  socket.on('spray', (data) => {
    if (!data || typeof data.u !== 'number' || typeof data.v !== 'number') return;
    if (!(data.u >= 0 && data.u <= 1 && data.v >= 0 && data.v <= 1)) return;
    const c = (typeof data.c === 'string') ? data.c.slice(0, 6) : 'ffffff';
    const rec = { u: data.u, v: data.v, c };
    sprayHistory.push(rec);
    if (sprayHistory.length > SPRAY_HISTORY_CAP) {
      sprayHistory.splice(0, sprayHistory.length - SPRAY_HISTORY_CAP);
    }
    socket.broadcast.emit('spray', rec);
  });

  // space2 専用スプレー (space3 と履歴を分離するため別イベント名)
  //   data: { tgt, u, v, c, r?, s? }
  //     tgt = ペイント対象のメッシュ名 ('wall-N' | 'wall-S' | 'wall-E' | 'wall-W' | 'floor-paint' | 'ceiling' 等)
  //     u, v = 対象メッシュ標準 UV (0..1)
  //     r = UV radius (0..1 の小数)
  //     s = ノイズ seed
  // 共通: 1 件 spray2 を正規化して history に push、返す (broadcast 用 rec)
  // mode spawn 分散生成のための world 座標 (wx/wy/wz/nx/ny/nz/wr) も受信者に転送する。
  function _normalizeSpray2(data) {
    if (!data || typeof data.u !== 'number' || typeof data.v !== 'number') return null;
    if (!(data.u >= 0 && data.u <= 1 && data.v >= 0 && data.v <= 1)) return null;
    const c = (typeof data.c === 'string') ? data.c.slice(0, 6) : 'ffffff';
    const rec = { u: data.u, v: data.v, c };
    if (typeof data.tgt === 'string' && data.tgt.length > 0 && data.tgt.length < 64) rec.tgt = data.tgt;
    if (typeof data.r === 'number' && data.r > 0 && data.r < 1)   rec.r = data.r;
    if (typeof data.s === 'number' && isFinite(data.s))           rec.s = data.s >>> 0;
    // world 座標 (mode spawn 分散生成用、各クライアントが独立に _pushPaintHit を走らせる)
    if (typeof data.wx === 'number' && isFinite(data.wx)) rec.wx = data.wx;
    if (typeof data.wy === 'number' && isFinite(data.wy)) rec.wy = data.wy;
    if (typeof data.wz === 'number' && isFinite(data.wz)) rec.wz = data.wz;
    if (typeof data.nx === 'number' && isFinite(data.nx)) rec.nx = data.nx;
    if (typeof data.ny === 'number' && isFinite(data.ny)) rec.ny = data.ny;
    if (typeof data.nz === 'number' && isFinite(data.nz)) rec.nz = data.nz;
    if (typeof data.wr === 'number' && isFinite(data.wr) && data.wr > 0) rec.wr = data.wr;
    // ペイントロール (per-camera): 'wood' | 'river' | 'sky' のみ許可。他は無視
    if (typeof data.role === 'string' && (data.role === 'wood' || data.role === 'river' || data.role === 'sky')) {
      rec.role = data.role;
    }
    return rec;
  }
  function _pushSpray2History(rec) {
    sprayHistory2.push(rec);
    if (sprayHistory2.length > SPRAY_HISTORY_CAP) {
      sprayHistory2.splice(0, sprayHistory2.length - SPRAY_HISTORY_CAP);
    }
  }
  socket.on('spray2', (data) => {
    const rec = _normalizeSpray2(data);
    if (!rec) return;
    _pushSpray2History(rec);
    socket.broadcast.emit('spray2', rec);
  });
  // バッチ版: クライアントが 50ms 窓で集約した配列を受信
  //   consistency 優先で reliable 配信 (volatile は drop による状態不一致を招くため廃止)
  socket.on('spray2Batch', (list) => {
    if (!Array.isArray(list) || list.length === 0) return;
    if (list.length > 256) list = list.slice(0, 256);  // DoS 保険
    const accepted = [];
    for (const d of list) {
      const rec = _normalizeSpray2(d);
      if (rec) { _pushSpray2History(rec); accepted.push(rec); }
    }
    if (accepted.length) socket.broadcast.emit('spray2Batch', accepted);
  });
  // space2 専用リセット (アトラスのみ)
  socket.on('resetAtlas2', () => {
    sprayHistory2 = [];
    io.emit('resetAtlas2', { t: Date.now() });
    io.emit('resetModeSpawn', { t: Date.now() });
  });



  // space3 リセット (master 専用: 塗り + cube 位置を全クライアントで一括リセット)
  socket.on('resetSpace', () => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    sprayHistory = [];
    // objectPoses (cube 位置の最新スナップショット) も消す → 新規接続者も初期位置になる
    for (const key of Array.from(objectPoses.keys())) {
      if (key && key.indexOf('cube') === 0) objectPoses.delete(key);
    }
    // ownership もクリア
    if (typeof cubeOwners !== 'undefined') {
      for (const key of Array.from(cubeOwners.keys())) {
        if (key && key.indexOf('cube') === 0) cubeOwners.set(key, null);
      }
    }
    io.emit('resetSpace', { t: Date.now() });
  });

  // space3 検証用トグル (master → 全クライアント配信)
  //   data: { effect: 1|2|3, on: boolean }
  socket.on('effectState', (data) => {
    const sender = users.get(socket.id);
    if (!sender) {
      console.log('[effectState] rejected: sender not found', socket.id);
      return;
    }
    if (sender.role !== 'master' && sender.role !== 'snap-panel') {
      console.log('[effectState] rejected: role =', sender.role, 'socket =', socket.id);
      return;
    }
    if (!data || typeof data !== 'object') return;
    const n = data.effect;
    if (n !== 1 && n !== 2 && n !== 3 && n !== 4 && n !== 5 && n !== 6 && n !== 7 && n !== 8 && n !== 9 && n !== 10 && n !== 11 && n !== 12 && n !== 13 && n !== 14 && n !== 15 && n !== 16 && n !== 17) return;
    effectState[n] = !!data.on;
    console.log('[effectState] accepted: 効果' + n + ' →', effectState[n], '(from role=' + sender.role + ')');
    io.emit('effectState', { effect: n, on: effectState[n] });
  });

  // 効果10 環境エネルギー系: Energy/Tension/Flow 値を他クライアントへ中継 (1Hz 想定)
  //   data: { e, t, f } (各 0-1)
  //   → 他クライアント (自身を除く) へ 'envParams' broadcast
  //   送信者 socket.id を付与して受信側でクライアント別管理
  socket.on('envParams', (data) => {
    if (!data || typeof data !== 'object') return;
    const e = Number(data.e), t = Number(data.t), f = Number(data.f);
    if (!isFinite(e) || !isFinite(t) || !isFinite(f)) return;
    const eC = Math.max(0, Math.min(1, e));
    const tC = Math.max(0, Math.min(1, t));
    const fC = Math.max(0, Math.min(1, f));
    socket.broadcast.emit('envParams', { id: socket.id, e: eC, t: tC, f: fC });
  });

  // /space2/youtube 等の専用クライアントが発信する site インタラクション
  //   data: { action: 'video-select'|'logo-tap'|'category'|'nav'|'recommendation-select'|'search'|'scroll', site, videoId?, category?, target?, query?, t? }
  //   → 他クライアント (送信者を除く) へ 'siteAction' broadcast
  //   マスター / オブザーバーが受信し、可視化・Energy ブースト等に使用
  const ALLOWED_SITE_ACTIONS = new Set([
    'video-select', 'logo-tap', 'category', 'nav', 'recommendation-select', 'search', 'scroll', 'generic',
    // 動画連動立方体プール用
    'cube-spawn', 'cube-speed', 'cube-despawn',
    // チャンネル登録・いいね連動 radial wave
    'channel-subscribe', 'channel-like',
    // /space2/x 専用アクション (将来拡張用、現状は minimum 実装)
    'post-select', 'post-like', 'repost', 'follow', 'media-view', 'trend-select', 'profile-view',
    // /space2/x ボタン別タップ (like / repost / follow) — radial wave 他クライアント発火用
    'x-like', 'x-repost', 'x-follow',
    // 効果15 情報空間360 ライブ投稿 (post 内容は data.payload に JSON)
    'info360-post',
    // 球体モード 動的 TreeVoxel: /youtube 入室時トリガー + サーバーが座標計算 + 切断で fade-out
    'youtube-enter', 'tree-spawn-sphere', 'tree-fade-out', 'yt-time', 'tree-time-update',
    // 動画 play/pause 状態 → 該当 tree の pulse animation 制御
    'video-play-state',
    // Pulse パラメータ変更 (STYLE 連動)
    'tree-pulse-opts',
    // Feature 1+2: /youtube コメント/返信 → 該当 videoId の tree の構造追加
    'yt-comment', 'yt-reply',
    // Tweet ポスト → 草原％ 自動上昇 (/youtube Tweet タブ経由のみ、親→子 postMessage で中継)
    'tweet-posted'
  ]);
  socket.on('siteAction', (data) => {
    if (!data || typeof data !== 'object') return;
    if (typeof data.action !== 'string' || !ALLOWED_SITE_ACTIONS.has(data.action)) return;
    const site = (typeof data.site === 'string' && data.site.length <= 32) ? data.site : 'unknown';
    const relayed = {
      clientId: socket.id,
      site: site,
      action: data.action,
      t: Number(data.t) || Date.now(),
    };
    // 任意フィールド (型チェック + 長さ制限)
    if (typeof data.videoId === 'number' && isFinite(data.videoId)) relayed.videoId = data.videoId;
    if (typeof data.category === 'string' && data.category.length <= 64) relayed.category = data.category;
    if (typeof data.target === 'string' && data.target.length <= 64) relayed.target = data.target;
    if (typeof data.query === 'string' && data.query.length <= 80) relayed.query = data.query;
    if (typeof data.title === 'string' && data.title.length <= 120) relayed.title = data.title;
    // cube-spawn/speed/despawn 用追加フィールド
    if (typeof data.posX === 'number' && isFinite(data.posX)) relayed.posX = data.posX;
    if (typeof data.posZ === 'number' && isFinite(data.posZ)) relayed.posZ = data.posZ;
    if (typeof data.speed === 'number' && isFinite(data.speed)) relayed.speed = Math.max(0, Math.min(5, data.speed));
    // tree-spawn-sphere 用: 球面上の normal 単位ベクトル + growth/branching
    if (typeof data.nx === 'number' && isFinite(data.nx)) relayed.nx = Math.max(-1.5, Math.min(1.5, data.nx));
    if (typeof data.ny === 'number' && isFinite(data.ny)) relayed.ny = Math.max(-1.5, Math.min(1.5, data.ny));
    if (typeof data.nz === 'number' && isFinite(data.nz)) relayed.nz = Math.max(-1.5, Math.min(1.5, data.nz));
    if (typeof data.growth === 'number' && isFinite(data.growth))    relayed.growth    = Math.max(0, Math.min(200, data.growth));
    if (typeof data.branching === 'number' && isFinite(data.branching)) relayed.branching = Math.max(0, Math.min(200, data.branching));
    if (typeof data.treeId === 'string' && data.treeId.length <= 64) relayed.treeId = data.treeId;
    if (typeof data.playing === 'boolean') relayed.playing = data.playing;
    // Q2: /youtube コメント/返信 ID + 親 ID
    if (typeof data.commentId === 'string' && data.commentId.length <= 80) relayed.commentId = data.commentId;
    if (typeof data.replyId === 'string' && data.replyId.length <= 80) relayed.replyId = data.replyId;
    if (typeof data.parent === 'string' && data.parent.length <= 80) relayed.parent = data.parent;
    // ランダム tree 用: kind ('yt' | 'random') と color (hex int)
    if (typeof data.kind === 'string' && data.kind.length <= 16) relayed.kind = data.kind;
    if (typeof data.color === 'number' && isFinite(data.color)) relayed.color = Math.max(0, Math.min(0xffffff, Math.floor(data.color)));
    // info360-post 用 payload (ライブ投稿の JSON オブジェクト、長さ制限付き)
    if (data.payload && typeof data.payload === 'object') {
      try {
        const str = JSON.stringify(data.payload);
        if (str.length <= 4000) relayed.payload = data.payload;
      } catch (_) {}
    }
    // Tree 根本リング フラッシュ: 発起者 socket の yt tree を特定して treeId/color を注入
    //   対象アクション: channel-like=pink / channel-subscribe=orange / x-like=pink / x-repost=green
    if (data.action === 'channel-like' || data.action === 'channel-subscribe'
     || data.action === 'x-like' || data.action === 'x-repost') {
      const entry = activeTrees.get(socket.id);
      if (entry && entry.treeId) {
        relayed.treeId = entry.treeId;
        relayed.color  = (data.action === 'x-repost')         ? 0x22c55e
                       : (data.action === 'channel-subscribe') ? 0xf97316
                                                               : 0xec4899;
      }
    }
    socket.broadcast.emit('siteAction', relayed);
    // Tweet ポスト (/youtube Tweet タブ経由) → landscapeConfig.grassPct を上昇
    //   Q1=a: 親 /youtube ソケット発信のみ受理 (iframe → 親 postMessage で中継)
    //   Q2=c: Δ=+2% / Q3=a: 比率維持で river/rock 減算 / Q4=b: grass 上限 80% / Q5=b: 1Hz rate limit / Q7=a: 後勝ち (スライダー上書き許可)
    if (data.action === 'tweet-posted') {
      const now = Date.now();
      const last = _tweetPostedLast.get(socket.id) || 0;
      if (now - last >= 1000) {
        _tweetPostedLast.set(socket.id, now);
        _applyTweetPostedToLandscape();
      }
    }
    // 球体モード 動的 TreeVoxel: /youtube 入室 (youtube-enter) をサーバーが処理
    //   全クライアント pose を総合したエリアからランダム選択し、tree-spawn-sphere を全員に broadcast
    //   spawn 発起者 (/youtube ソケット) を activeTrees に紐付け、切断時に fade-out
    if (data.action === 'youtube-enter') {
      try {
        // space2 クライアント (role=master/observer/camera かつ hasPose) を収集
        const candidates = [];
        for (const [, u] of users) {
          if (!u || !u.hasPose) continue;
          const r = u.role;
          if (r !== 'master' && r !== 'observer' && r !== 'camera') continue;
          // 距離が 0 に近い (原点) は球体 normal 計算不能なのでスキップ
          const d = Math.sqrt((u.x||0)**2 + (u.y||0)**2 + (u.z||0)**2);
          if (d < 0.001) continue;
          candidates.push(u);
        }
        if (candidates.length === 0) {
          console.log('[tree-spawn] skip: no space2 clients with pose');
          return;
        }
        // ランダム 1 クライアントを選択 (全視界エリア総合の代わりに、繰り返しでカバレッジ実現)
        const u = candidates[Math.floor(Math.random() * candidates.length)];
        // 視線方向 (quaternion) を含めてスポーン位置を計算 — tree はユーザの視界前方に生える
        //   動画再生 Tree: θ=10〜15° / Δ=±20° (さらに近めに配置)
        const rot = rotateSpawnNormal(
          u.x, u.y, u.z,
          u.qx || 0, u.qy || 0, u.qz || 0, (typeof u.qw === 'number') ? u.qw : 1,
          { thetaMin: 10, thetaMax: 15, deltaHalf: 20 }
        );
        treeIdCounter++;
        const treeId = 't' + treeIdCounter + '-' + Date.now().toString(36);
        // /home サインインとの紐付け: payload に userToken があれば signInTime 復元
        let signInTime = null;
        if (data.userToken) {
          // 直接 payload に signInTime があれば優先 (初回接続時)
          if (typeof data.signInTime === 'number' && data.signInTime > 0) {
            signInTime = data.signInTime;
            _recordSignIn(data.userToken, signInTime);
          } else if (userTokens.has(data.userToken)) {
            signInTime = userTokens.get(data.userToken).signInTime;
          }
        }
        // Q3: signInTime が取得できない場合は spawn 時刻をフォールバックとして使用
        if (!signInTime) signInTime = Date.now();
        activeTrees.set(socket.id, {
          treeId, nx: rot.nx, ny: rot.ny, nz: rot.nz, growth: 150, branching: 11,
          comments: [], replies: {},   // Q2: comment / reply 履歴
          userToken: data.userToken || null,
          signInTime,                  // /home サインイン時刻 (epoch ms、null = 未サインイン)
          currentPlayTime: 0,          // /youtube 再生中の現在秒 (yt-time で更新)
          // 球面侵食塗り (sphere paint) 状態
          currentVid: null,            // 直近に play された videoId (色算定用)
          playing: false,              // 再生中フラグ
          accumPlayMs: 0,              // 累積再生ミリ秒
          playStartAt: null,           // 再生開始サーバー時刻 (null = 停止中)
        });
        const spawnPayload = {
          clientId: 'server',
          site: 'server',
          action: 'tree-spawn-sphere',
          t: Date.now(),
          treeId, nx: rot.nx, ny: rot.ny, nz: rot.nz,
          growth: 150, branching: 11,
          signInTime, currentPlayTime: 0,
        };
        io.emit('siteAction', spawnPayload);   // 全員に送信 (/youtube 発起者含む)
        console.log('[tree-spawn] id=' + treeId + ' n=(' + rot.nx.toFixed(2) + ',' + rot.ny.toFixed(2) + ',' + rot.nz.toFixed(2) + ') base=' + (u.entryTag || u.role) + ' owner=' + socket.id.slice(0,6));
      } catch (err) { console.log('[tree-spawn] err:', err.message); }
    }
    // Q2: /youtube yt-comment → 該当 /youtube ソケットの tree に comment 記録 + treeId 添付再 broadcast
    if (data.action === 'yt-comment') {
      const entry = activeTrees.get(socket.id);
      if (entry && data.commentId) {
        if (entry.comments.length < 50 && !entry.comments.find((c) => c.id === data.commentId)) {
          entry.comments.push({ id: data.commentId });
        }
        io.emit('siteAction', {
          clientId: 'server', site: 'server', action: 'yt-comment',
          t: Date.now(), treeId: entry.treeId, commentId: data.commentId, target: data.target,
        });
        console.log('[yt-comment] tree=' + entry.treeId + ' cid=' + data.commentId + ' total=' + entry.comments.length);
      }
    }
    // /youtube 再生中の currentTime を周期的に受信 → 該当 tree の currentPlayTime を更新 + broadcast
    //   パネル #1 (経過時間表示) 用
    if (data.action === 'yt-time') {
      const entry = activeTrees.get(socket.id);
      if (entry && typeof data.currentTime === 'number' && isFinite(data.currentTime)) {
        entry.currentPlayTime = Math.max(0, data.currentTime);
        io.emit('siteAction', {
          clientId: 'server', site: 'server', action: 'tree-time-update',
          t: Date.now(), treeId: entry.treeId, currentPlayTime: entry.currentPlayTime,
        });
      }
    }
    // Q2: /youtube yt-reply → 親コメントの replies 配列に追加 + treeId 添付再 broadcast
    //   親不在時: パターン一致でシードコメント (*-seed-\d+) と判定した場合のみ auto-create
    //   (通信不良 / ID 不一致との区別を保つ。シード以外の orphan は警告ログで止める)
    // 球面侵食塗り: /youtube socket から video-play-state を受けたら paint state を更新 + broadcast
    if (data.action === 'video-play-state') {
      const entry = activeTrees.get(socket.id);
      if (!entry) {
        console.log('[video-play-state] skip: no activeTree for socket=' + socket.id.slice(0,6) + ' target=' + (data.target||'(empty)'));
      }
      if (entry) {
        const nowMs = Date.now();
        const nextPlaying = (data.playing === true);
        const vid = (typeof data.target === 'string') ? data.target : entry.currentVid;
        const vidChanged = (vid && vid !== entry.currentVid);
        // 直前が play 中なら経過分を accumPlayMs に積む (旧動画のフラッシュ)
        if (entry.playing && entry.playStartAt !== null) {
          entry.accumPlayMs += Math.max(0, nowMs - entry.playStartAt);
        }
        // 動画切替検出 → 新 session として accumPlayMs をリセット
        //   (client 側は新 vid を検知して新 paint slot を作成、旧 slot は fade まで残存)
        if (vidChanged) {
          entry.accumPlayMs = 0;
        }
        entry.playing = nextPlaying;
        entry.playStartAt = nextPlaying ? nowMs : null;
        entry.currentVid = vid;
        // 送信時点での「有効累積再生時間」(= play 中なら現在セッション分も加算した total)
        const effectiveAccum = entry.accumPlayMs +
          ((entry.playing && entry.playStartAt !== null) ? Math.max(0, nowMs - entry.playStartAt) : 0);
        console.log('[tree-paint-broadcast] treeId=' + entry.treeId + ' vid=' + (vid||'(empty)') + ' playing=' + nextPlaying + ' acc=' + Math.round(effectiveAccum) + 'ms owner=' + socket.id.slice(0,6));
        io.emit('siteAction', {
          clientId: 'server', site: 'server', action: 'tree-paint-state',
          t: nowMs, treeId: entry.treeId, target: vid || '',
          playing: nextPlaying, accumPlayMs: effectiveAccum,
          serverNow: nowMs,
        });
      }
    }
    if (data.action === 'yt-reply') {
      const entry = activeTrees.get(socket.id);
      if (entry && data.replyId && data.parent) {
        let parentOk = entry.comments.find((c) => c.id === data.parent);
        if (!parentOk) {
          // シードコメント判定 (id が `-seed-\d+` で終わる)
          const isSeed = /-seed-\d+$/.test(data.parent) || /^reply-/.test(data.parent) === false && /-r\d+$/.test(data.parent);
          if (isSeed && entry.comments.length < 50) {
            entry.comments.push({ id: data.parent });
            io.emit('siteAction', {
              clientId: 'server', site: 'server', action: 'yt-comment',
              t: Date.now(), treeId: entry.treeId, commentId: data.parent,
            });
            console.log('[yt-reply] auto-created seed parent=' + data.parent + ' tree=' + entry.treeId);
            parentOk = { id: data.parent };
          } else {
            console.log('[yt-reply] orphan: parent=' + data.parent + ' (not seed, skip — check for ID mismatch / network issue)');
            return;
          }
        }
        const list = entry.replies[data.parent] || (entry.replies[data.parent] = []);
        if (list.length < 20 && !list.find((r) => r.id === data.replyId)) {
          list.push({ id: data.replyId });
        }
        io.emit('siteAction', {
          clientId: 'server', site: 'server', action: 'yt-reply',
          t: Date.now(), treeId: entry.treeId, replyId: data.replyId, parent: data.parent, target: data.target,
        });
        console.log('[yt-reply] tree=' + entry.treeId + ' rid=' + data.replyId + ' parent=' + data.parent + ' totalRep=' + list.length);
      }
    }
  });

  // ===== 効果15 情報空間360 設定共有 =====
  //   master / snap-panel から info360Config が送られたらサーバー状態として保持し、全クライアント broadcast
  //   新規接続時にも現在の設定を配信 (info360Config は module スコープ)
  socket.on('info360Config', (data) => {
    if (!data || typeof data !== 'object') return;
    const sender = users.get(socket.id);
    if (!sender) return;
    if (sender.role !== 'master' && sender.role !== 'snap-panel') return;
    if (typeof data.rate === 'number')    info360Config.rate    = Math.max(1, Math.min(35, data.rate));
    if (typeof data.size === 'number')    info360Config.size    = Math.max(20, Math.min(200, data.size));
    if (typeof data.speed === 'number')   info360Config.speed   = Math.max(25, Math.min(250, data.speed));
    if (typeof data.limit === 'number')   info360Config.limit   = Math.max(100, Math.min(2400, data.limit));
    if (typeof data.life === 'number')    info360Config.life    = Math.max(1, Math.min(60, data.life));
    if (typeof data.fade === 'number')    info360Config.fade    = Math.max(0.1, Math.min(10, data.fade));
    if (typeof data.pattern === 'string') info360Config.pattern = data.pattern;
    if (typeof data.idle === 'boolean')   info360Config.idle    = data.idle;
    if (typeof data.ratio === 'number')   info360Config.ratio   = Math.max(0, Math.min(100, data.ratio));
    io.emit('info360Config', info360Config);
  });

  // STYLE タブ (snap-panel 専用) — floorOpacity / 将来の色設定等を broadcast
  socket.on('styleConfig', (data) => {
    if (!data || typeof data !== 'object') return;
    const sender = users.get(socket.id);
    if (!sender) return;
    if (sender.role !== 'master' && sender.role !== 'snap-panel') return;
    if (typeof data.floorOpacity === 'number') styleConfig.floorOpacity = Math.max(0, Math.min(1, data.floorOpacity));
    if (typeof data.fixedCubePaused === 'boolean') styleConfig.fixedCubePaused = data.fixedCubePaused;
    if (typeof data.sphRadius === 'number')  styleConfig.sphRadius  = Math.max(8, Math.min(80, data.sphRadius));
    if (typeof data.sphFov === 'number')     styleConfig.sphFov     = Math.max(50, Math.min(150, data.sphFov));
    if (typeof data.sphOverview === 'boolean') styleConfig.sphOverview = data.sphOverview;
    if (typeof data.sphGrowth === 'number')    styleConfig.sphGrowth    = Math.max(0, Math.min(200, data.sphGrowth));
    if (typeof data.sphBranching === 'number') styleConfig.sphBranching = Math.max(0, Math.min(100, data.sphBranching));
    // 球面侵食塗り: 共通色上書き (null でリセット、整数 hex で全塗り統一)
    if (data.sphPaintColorOverride === null) {
      styleConfig.sphPaintColorOverride = null;
    } else if (typeof data.sphPaintColorOverride === 'number' && isFinite(data.sphPaintColorOverride)) {
      styleConfig.sphPaintColorOverride = Math.max(0, Math.min(0xffffff, Math.floor(data.sphPaintColorOverride)));
    }
    // コメント pop sound トグル (観測者/マスター側で発音)
    if (typeof data.commentPopSound === 'boolean') styleConfig.commentPopSound = data.commentPopSound;
    if (typeof data.sphDimEnabled === 'boolean')   styleConfig.sphDimEnabled   = data.sphDimEnabled;
    if (typeof data.sphDimLevel   === 'number')    styleConfig.sphDimLevel     = Math.max(0, Math.min(1, data.sphDimLevel));
    if (typeof data.bgmVolume     === 'number')    styleConfig.bgmVolume       = Math.max(0, Math.min(1, data.bgmVolume));
    // 案D: BOOST 3 種
    if (typeof data.landscapeGrassBoost === 'number') styleConfig.landscapeGrassBoost = Math.max(0, Math.min(5,  data.landscapeGrassBoost));
    if (typeof data.landscapeRockBoost  === 'number') styleConfig.landscapeRockBoost  = Math.max(0, Math.min(5,  data.landscapeRockBoost));
    if (typeof data.treePulseBoost      === 'number') styleConfig.treePulseBoost      = Math.max(0, Math.min(10, data.treePulseBoost));
    io.emit('styleConfig', styleConfig);
  });

  // ランドスケープ設定 (master / snap-panel 専用) — rock/grass/river 面積比率 + 河川パラメータ
  socket.on('landscapeConfig', (data) => {
    if (!data || typeof data !== 'object') return;
    const sender = users.get(socket.id);
    if (!sender) return;
    if (sender.role !== 'master' && sender.role !== 'snap-panel') return;
    if (typeof data.rockPct   === 'number') landscapeConfig.rockPct   = _clampPct(data.rockPct, 0, 100);
    if (typeof data.grassPct  === 'number') landscapeConfig.grassPct  = _clampPct(data.grassPct, 0, 100);
    if (typeof data.riverPct  === 'number') landscapeConfig.riverPct  = _clampPct(data.riverPct, 0, 100);
    if (typeof data.riverY0   === 'number') landscapeConfig.riverY0   = _clampPct(data.riverY0, -0.6, 0.6);
    if (typeof data.riverPhi0 === 'number') landscapeConfig.riverPhi0 = _clampPct(data.riverPhi0, -Math.PI, Math.PI);
    // 合計 > 100 の場合は river > grass > rock の優先順でクリップ
    const total = landscapeConfig.rockPct + landscapeConfig.grassPct + landscapeConfig.riverPct;
    if (total > 100) {
      let over = total - 100;
      const sub = (k) => { const d = Math.min(over, landscapeConfig[k]); landscapeConfig[k] -= d; over -= d; };
      sub('rockPct'); sub('grassPct'); sub('riverPct');
    }
    io.emit('landscapeConfig', landscapeConfig);
  });

  // sceneMode 切替 (master / snap-panel 専用) — 'sphere' | 'plane'
  socket.on('sceneMode', (data) => {
    const m = (typeof data === 'string') ? data : (data && data.mode);
    if (m !== 'sphere' && m !== 'plane') return;
    const sender = users.get(socket.id);
    if (!sender) return;
    if (sender.role !== 'master' && sender.role !== 'snap-panel') return;
    sceneMode = m;
    io.emit('sceneMode', sceneMode);
  });

  // snap パネルからの identify — role を 'snap-panel' に設定して effectState 送信権限を付与
  socket.on('identify', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    if (data && data.role === 'snap-panel') {
      u.role = 'snap-panel';
      console.log('[identify] socket', socket.id, '→ role=snap-panel');
    }
  });

  // Master からの周回速度設定
  //   各倍率変更時、その時点の累積位相を凍結し新しい factor / t0 で次区間を開始する。
  //   これにより周回位置が変更前後で「飛ばず」連続し、新規参加クライアントも同じ位相を再現できる。
  socket.on('orbitSpeed', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data !== 'object') return;
    const now = Date.now();
    function applyChange(key, newFactor) {
      const s = orbitState[key];
      if (!s) return;
      // 直前まで factor で進めた分を phase に積み上げる
      s.phase = s.phase + s.factor * (now - s.t0) / 1000;
      s.t0 = now;
      s.factor = newFactor;
    }
    if (typeof data.whale === 'number' && isFinite(data.whale)) applyChange('whale', data.whale);
    if (typeof data.fox   === 'number' && isFinite(data.fox))   applyChange('fox',   data.fox);
    if (typeof data.human === 'number' && isFinite(data.human)) applyChange('human', data.human);
    io.emit('orbitSpeed', orbitSpeedsBroadcastObj());
  });

  // Master ロールからの強制ポーズ制御 → 全クライアントへ forcePose 配信
  // 対象クライアント自身も受け取り、自分の camera をそこにスナップする
  socket.on('controlPose', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return; // master 以外は無視
    if (!data || typeof data.targetId !== 'string') return;
    const target = users.get(data.targetId);
    if (!target) return;
    if (typeof data.x === 'number') target.x = data.x;
    if (typeof data.y === 'number') target.y = data.y;
    if (typeof data.z === 'number') target.z = data.z;
    if (typeof data.qx === 'number') target.qx = data.qx;
    if (typeof data.qy === 'number') target.qy = data.qy;
    if (typeof data.qz === 'number') target.qz = data.qz;
    if (typeof data.qw === 'number') target.qw = data.qw;
    io.emit('forcePose', {
      id: data.targetId,
      x: target.x, y: target.y, z: target.z,
      qx: target.qx, qy: target.qy, qz: target.qz, qw: target.qw,
    });
  });

  // Master からのカスタムタグ付け外し (ALLOWED_CUSTOM_TAGS のみ受付)
  //   data: { targetId, tag: 'hole_test', on: true/false }
  //   結果は全クライアントに 'avatarTag' で配信 (各クライアントは自身の avatar 記録を更新)
  socket.on('avatarTag', (data) => {
    const sender = users.get(socket.id);
    if (!sender) return;
    if (!data || typeof data.targetId !== 'string' || typeof data.tag !== 'string') return;
    if (!ALLOWED_CUSTOM_TAGS.has(data.tag)) return;
    // master 以外の送信は、自分自身への plate1/plate2/top/left/right/snap のセルフタグに限定許可
    //   ただし snap-panel は snap タグに限り任意の targetId へ設定可能 (/snap 操作の auto-ON 用)
    const SELF_ALLOWED = new Set(['plate1', 'plate2', 'top', 'left', 'right', 'snap']);
    if (sender.role !== 'master') {
      const isSnapPanelSnap = (sender.role === 'snap-panel' && data.tag === 'snap');
      if (!isSnapPanelSnap) {
        if (data.targetId !== socket.id) return;
        if (!SELF_ALLOWED.has(data.tag)) return;
      }
    }
    const target = users.get(data.targetId);
    if (!target) return;
    target.customTags = target.customTags || [];
    const on = !!data.on;
    const idx = target.customTags.indexOf(data.tag);
    if (on && idx < 0) target.customTags.push(data.tag);
    if (!on && idx >= 0) target.customTags.splice(idx, 1);
    io.emit('avatarTag', {
      id: data.targetId, tag: data.tag, on,
      tags: target.customTags.slice(),
    });
  });

  // snap タグ ON クライアントが現在スナップ中の壁面を報告 (未スナップは face=null)
  //   data: { face: '+X' | ... | null }
  //   → 全クライアントへ 'snapFace' broadcast (スナップパネル UI の描画用)
  socket.on('snapFace', (data) => {
    const u = users.get(socket.id);
    if (!u) return;
    const face = (data && typeof data.face === 'string') ? data.face : null;
    if (face !== null && !ALLOWED_SNAP_FACES.has(face)) return;
    u.snapFace = face;
    io.emit('snapFace', { id: socket.id, face });
  });

  // スナップパネルから特定クライアントへの位置強制
  //   data: { targetId, face, u, v }
  //     - face: '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z'
  //     - u, v: 壁面上の接線座標 (世界座標、壁面範囲内)
  //   → 対象クライアントにのみ 'forceSnapPos' を送信
  socket.on('forceSnapPos', (data) => {
    if (!data || typeof data.targetId !== 'string') return;
    if (!ALLOWED_SNAP_FACES.has(data.face)) return;
    const u = Number(data.u), v = Number(data.v);
    if (!isFinite(u) || !isFinite(v)) return;
    const target = users.get(data.targetId);
    if (!target) return;
    io.to(data.targetId).emit('forceSnapPos', { face: data.face, u, v });
  });

  // スナップパネルから特定クライアントへのディスプレイサイズ強制
  //   data: { targetId, width, height } (単位 m、0 < v ≦ 10)
  //   → 対象クライアントにのみ 'forceDisplaySize' を送信
  //   対象側は myDisplay 更新 + localStorage 永続化 + 既存 displaySize ブロードキャスト経路で全同期
  socket.on('forceDisplaySize', (data) => {
    if (!data || typeof data.targetId !== 'string') return;
    const width = Number(data.width), height = Number(data.height);
    if (!isFinite(width)  || width  <= 0 || width  > 10) return;
    if (!isFinite(height) || height <= 0 || height > 10) return;
    const target = users.get(data.targetId);
    if (!target) return;
    io.to(data.targetId).emit('forceDisplaySize', { width, height });
  });

  // Master がシーンにオブジェクト生成 (現状 type='light' のみ)
  //   data: { type: 'light', x, y, z, tags? }
  //   結果: sceneObjectCreated を全クライアントに配信
  socket.on('sceneObjectCreate', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data !== 'object') return;
    const type = (typeof data.type === 'string') ? data.type : null;
    if (type !== 'light') return; // 現状 light のみ許可
    sceneObjectCounter++;
    const id = 'obj-' + sceneObjectCounter;
    const obj = {
      id,
      type,
      tags: ['light'],
      x: (typeof data.x === 'number') ? data.x : 0,
      y: (typeof data.y === 'number') ? data.y : 2,
      z: (typeof data.z === 'number') ? data.z : 0,
      config: { intensity: 0.5 },
    };
    sceneObjects.set(id, obj);
    io.emit('sceneObjectCreated', obj);
  });

  // Master がシーンオブジェクトの config (光強度等) を更新
  //   data: { id, config: { intensity } }
  socket.on('sceneObjectConfig', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.id !== 'string') return;
    const obj = sceneObjects.get(data.id);
    if (!obj) return;
    if (data.config && typeof data.config === 'object') {
      if (typeof data.config.intensity === 'number' && isFinite(data.config.intensity)) {
        obj.config.intensity = Math.max(0, Math.min(1, data.config.intensity));
      }
    }
    io.emit('sceneObjectUpdated', { id: obj.id, config: obj.config });
  });

  // Master がシーンオブジェクトの位置を更新 (WASD/QE 移動)
  //   data: { id, x, y, z }
  socket.on('sceneObjectPose', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.id !== 'string') return;
    const obj = sceneObjects.get(data.id);
    if (!obj) return;
    if (typeof data.x === 'number' && isFinite(data.x)) obj.x = data.x;
    if (typeof data.y === 'number' && isFinite(data.y)) obj.y = data.y;
    if (typeof data.z === 'number' && isFinite(data.z)) obj.z = data.z;
    io.emit('sceneObjectPose', { id: obj.id, x: obj.x, y: obj.y, z: obj.z });
  });

  // Master がグローバル環境光の強度を設定 (0-1)
  //   light タグ PointLight とは別系統。全クライアントに配信。
  socket.on('sceneAmbient', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.intensity !== 'number' || !isFinite(data.intensity)) return;
    sceneAmbientConfig.intensity = Math.max(0, Math.min(1, data.intensity));
    io.emit('sceneAmbient', sceneAmbientConfig);
  });

  // Master が平行光源 (DirectionalLight) の強度を設定 (0-3)
  socket.on('sceneDirLight', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.intensity !== 'number' || !isFinite(data.intensity)) return;
    sceneDirConfig.intensity = Math.max(0, Math.min(3, data.intensity));
    io.emit('sceneDirLight', sceneDirConfig);
  });

  // Master が PointLight の強度を設定 (0-5)
  socket.on('scenePointLight', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.intensity !== 'number' || !isFinite(data.intensity)) return;
    scenePointConfig.intensity = Math.max(0, Math.min(5, data.intensity));
    io.emit('scenePointLight', scenePointConfig);
  });

  // Master が移動 Box の質量を設定
  //   data: { name, mass }
  socket.on('cubeMass', (data) => {
    const sender = users.get(socket.id);
    if (!sender || sender.role !== 'master') return;
    if (!data || typeof data.name !== 'string') return;
    if (typeof data.mass !== 'number' || !isFinite(data.mass)) return;
    const mass = Math.max(0.01, Math.min(1000, data.mass));
    cubeMasses.set(data.name, mass);
    io.emit('cubeMass', { name: data.name, mass });
  });

  // /space2/home サインイン通知 — 全クライアントに broadcast
  //   各 /space2 観測者はこれを受けて overview モード ON 中なら解除する
  socket.on('home-signin', (data) => {
    const userToken = (data && data.userToken) || null;
    const signInTime = (data && typeof data.signInTime === 'number') ? data.signInTime : Date.now();
    if (userToken) _recordSignIn(userToken, signInTime);
    io.emit('home-signin', { userToken, signInTime });
    console.log('[home-signin] userToken=' + (userToken ? userToken.slice(0,8) : '-') + ' broadcast');
  });

  socket.on('disconnect', () => {
    const u = users.get(socket.id);
    users.delete(socket.id);
    _tweetPostedLast.delete(socket.id);   // Tweet レート制限 Map から除去
    if (u && u.hasPose) io.emit('leave', { id: socket.id });
    // この socket が所有していた cube の ownership を解放
    for (const [name, owner] of cubeOwners.entries()) {
      if (owner === socket.id) {
        cubeOwners.set(name, null);
        io.emit('cubeOwnership', { name, owner: null });
      }
    }
    // 球体モード 動的 TreeVoxel: この /youtube ソケットが所有していたツリーを fade-out
    if (activeTrees.has(socket.id)) {
      const entry = activeTrees.get(socket.id);
      activeTrees.delete(socket.id);
      io.emit('siteAction', {
        clientId: 'server', site: 'server', action: 'tree-fade-out',
        t: Date.now(), treeId: entry.treeId,
      });
      console.log('[tree-fade-out] id=' + entry.treeId + ' (owner /youtube ' + socket.id.slice(0,6) + ' disconnected)');
    }
    console.log(`[-] ${socket.id} (total=${users.size})`);
  });
});

function getLanIPs() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address);
    }
  }
  return ips;
}

// ===== ランダム TreeVoxel 自動 spawn ループ (slot ベース個別タイマー) =====
//   各 slot が独立に 60〜90 秒ランダム寿命 → 死亡後は次 tick で respawn
//   (10 秒粒度により自然な 0〜10 秒のゼロ瞬間が発生 = 揺らぎ)
//   起動時: slot[0] は即 spawn、slot[1] は 20〜40 秒遅延して初期 spawn
//   クライアント不在時は spawn skip して次 tick で再試行
function _spawnOneRandomTreeForSlot(slot) {
  const candidates = [];
  for (const [, u] of users) {
    if (!u || !u.hasPose) continue;
    if (u.role !== 'master' && u.role !== 'observer' && u.role !== 'camera') continue;
    const d = Math.sqrt((u.x||0)**2 + (u.y||0)**2 + (u.z||0)**2);
    if (d < 0.001) continue;
    candidates.push(u);
  }
  if (candidates.length === 0) {
    console.log('[rnd-tree] spawn skip (slot=' + randomTreeSlots.indexOf(slot) + '): no space2 clients with pose');
    return false;
  }
  const u = candidates[Math.floor(Math.random() * candidates.length)];
  // Spawn デッドゾーン: 北極 (0,1,0) を中心とする球面弧 1m 半径内は spawn 不可
  //   閾値: cos(arc / R)。R=10 で arc=1m → cos(0.1) ≈ 0.995
  //   最大 10 回 retry。全部 fail したら spawn スキップ
  const _R = styleConfig.sphRadius || 10;
  const _deadzoneArc = 2.0;
  const _deadzoneCosThresh = Math.cos(_deadzoneArc / _R);
  let rot = null;
  for (let tr = 0; tr < 10; tr++) {
    const r0 = rotateSpawnNormal(
      u.x, u.y, u.z,
      u.qx || 0, u.qy || 0, u.qz || 0, (typeof u.qw === 'number') ? u.qw : 1,
      { thetaMin: 35, thetaMax: 50, deltaHalf: 45 }
    );
    if (r0.ny < _deadzoneCosThresh) { rot = r0; break; }   // 北極から 1m 以上離れた
  }
  if (!rot) {
    console.log('[rnd-tree] spawn skip: deadzone retry exhausted');
    return false;
  }
  randomTreeCounter++;
  const treeId = 'rnd-' + randomTreeCounter + '-' + Date.now().toString(36);
  const color = RANDOM_TREE_PALETTE[Math.floor(Math.random() * RANDOM_TREE_PALETTE.length)];
  const branching = 40 + Math.floor(Math.random() * 61);   // 40-100
  const lifespan = RANDOM_TREE_LIFE_MIN_MS + Math.random() * (RANDOM_TREE_LIFE_MAX_MS - RANDOM_TREE_LIFE_MIN_MS);
  const fadeAt = Date.now() + lifespan;
  const signInTime = Date.now();   // Q3: 全 tree に signInTime を割当 (random は spawn 時刻)
  randomTrees.set(treeId, {
    fadeAt, nx: rot.nx, ny: rot.ny, nz: rot.nz,
    growth: 150, branching, color, signInTime,
  });
  slot.treeId = treeId;
  console.log('[random-tree-emit] treeId=' + treeId);
  io.emit('siteAction', {
    clientId: 'server', site: 'server', action: 'tree-spawn-sphere',
    t: Date.now(), treeId,
    nx: rot.nx, ny: rot.ny, nz: rot.nz,
    growth: 150, branching, color, kind: 'random', signInTime,
  });
  console.log('[rnd-tree] spawn id=' + treeId + ' slot=' + randomTreeSlots.indexOf(slot) +
              ' color=#' + color.toString(16).padStart(6, '0') +
              ' branching=' + branching + ' lifespan=' + Math.round(lifespan/1000) + 's');
  // 初回 spawn 時に残り空 slot の stagger を仕切り直す (起動時の時刻ずれ対策)
  if (!randomTreeInitialStaggerLocked) {
    randomTreeInitialStaggerLocked = true;
    const nowRel = Date.now();
    for (const other of randomTreeSlots) {
      if (other === slot || other.treeId !== null) continue;
      const stagger = RANDOM_TREE_STAGGER_MIN_MS +
                      Math.random() * (RANDOM_TREE_STAGGER_MAX_MS - RANDOM_TREE_STAGGER_MIN_MS);
      other.nextSpawnAt = nowRel + stagger;
      console.log('[rnd-tree] stagger re-lock slot=' + randomTreeSlots.indexOf(other) +
                  ' nextSpawnAt=+' + Math.round(stagger/1000) + 's');
    }
  }
  return true;
}

function randomTreeMaintenanceTick() {
  // 1 秒粒度になったためログは実イベント発生時のみ出す (tick running は廃止)
  const now = Date.now();
  // Step 1: 期限切れ slot を fade-out (slot は空にする、nextSpawnAt は now のまま → 次 Step で即再生成候補)
  //         死亡と再生成の間に最低 1 tick (10 秒) 自然な間隔が生まれる揺らぎを保つため、ここでは spawn しない
  for (const slot of randomTreeSlots) {
    if (slot.treeId === null) continue;
    const entry = randomTrees.get(slot.treeId);
    if (!entry || entry.fadeAt <= now) {
      io.emit('siteAction', {
        clientId: 'server', site: 'server', action: 'tree-fade-out',
        t: now, treeId: slot.treeId,
      });
      console.log('[rnd-tree] fade-out id=' + slot.treeId + ' slot=' + randomTreeSlots.indexOf(slot));
      randomTrees.delete(slot.treeId);
      slot.treeId = null;
      // 案 ア: 死後ギャップを slot 毎にランダム化して tick 同期を破る
      slot.nextSpawnAt = now + RANDOM_TREE_DEATH_GAP_MIN_MS +
                        Math.random() * (RANDOM_TREE_DEATH_GAP_MAX_MS - RANDOM_TREE_DEATH_GAP_MIN_MS);
    }
  }
  // Step 2: 空 slot で nextSpawnAt 到達済なら spawn (startup stagger 含む)
  for (const slot of randomTreeSlots) {
    if (slot.treeId === null && now >= slot.nextSpawnAt) {
      _spawnOneRandomTreeForSlot(slot);
    }
  }
}
randomTreeMaintenanceTick();                                  // 起動直後に 1 回 (slot[0] 即時 / slot[1] は stagger 残り)
setInterval(randomTreeMaintenanceTick, RANDOM_TREE_TICK_MS);  // 10 秒粒度で保守

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log('[server-version] random-tree-v1');
  const lanIps = getLanIPs();
  console.log(`\n  Shared VR Space (${scheme.toUpperCase()}) - フェーズ5 (VR+マーカー)`);
  console.log(`  ----------------------------`);
  console.log(`  PC:    ${scheme}://localhost:${PORT}`);
  for (const ip of lanIps) console.log(`  スマホ: ${scheme}://${ip}:${PORT}`);
  console.log('');
});
