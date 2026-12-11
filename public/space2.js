// public/space2.js
// 実験用の新しい共有空間 (URL: /space2, master: /space2/master)
//
// 継承した機能:
//   - observer / master ロール検出 (URL ハッシュ/クエリ/パス、UA デフォルト)
//   - observer パネル (座標入力・移動・俯瞰・真上・Off-Axis)
//   - master パネル (クライアント選択・強制ポーズ・Off-Axis・viewerEye)
//   - パネル表示条件:
//       observer role  → observer-panel のみ
//       master   role  → observer-panel + master-panel
//   - pose / displayConfig / viewerEye / controlPose の socket.io 同期
//
// 空間:
//   - 原点 (0,0,0) を中心に 20m × 20m の床 (Y=0 平面)
//   - 1m 間隔グリッド (見た目補助)
//   - 環境光 + 方向光

(function main() {
  const log = (msg, cls) => window.uiLog && window.uiLog(msg, cls);

  // ========== THREE ロード待ち ==========
  function waitForThree(cb, n = 100) {
    if (typeof THREE !== 'undefined') return cb();
    if (n <= 0) { log('THREE ロードタイムアウト', 'err'); return; }
    setTimeout(() => waitForThree(cb, n - 1), 50);
  }
  waitForThree(start);

  function start() {
    log('THREE r' + THREE.REVISION + ' loaded', 'ok');

    // ========== 診断: id → 要素を返す。null なら「どの id が欠けているか」ログして
    //   その後の .addEventListener の連鎖エラーを未然に防ぐ (機能欠落として続行) ==========
    function _bind(id, evt, fn) {
      const el = document.getElementById(id);
      if (!el) {
        log('bind FAIL: #' + id + ' が DOM に無い (HTML が古い/未デプロイ の可能性)', 'err');
        return null;
      }
      el.addEventListener(evt, fn);
      return el;
    }
    function _by(id) {
      const el = document.getElementById(id);
      if (!el) log('$: #' + id + ' が DOM に無い', 'err');
      return el;
    }

    // ========== ロール判定 ==========
    //   優先順:
    //     1) URL ハッシュ #master
    //     2) URL クエリ ?role=master / observer / camera
    //     3) URL パス末尾 /master  (firebase rewrite /space2/master → /space2.html)
    //     4) UA で observer / camera デフォルト
    const params = new URLSearchParams(location.search);
    const fromHash = (location.hash || '').replace(/^#/, '').toLowerCase();
    const fromPath = location.pathname.replace(/\/+$/, '').endsWith('/master') ? 'master' : null;
    const forced =
      ['master', 'observer', 'camera'].indexOf(fromHash) >= 0 ? fromHash :
      (params.get('role') || fromPath);
    const isMobile = /Mobile|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const ROLE = forced === 'observer' ? 'observer'
              : forced === 'camera'   ? 'camera'
              : forced === 'master'   ? 'master'
              : (isMobile ? 'camera' : 'observer');
    log('role: ' + ROLE + ' (forced=' + forced + ', path=' + location.pathname + ')', 'ok');
    // sphere off-axis 用: 2 画面構成 (II) のため URL ?face=+X / -X / +Z / -Z / +Y / -Y で特定面を割当
    //   指定なし (= null) の場合は自動選択 (視線に最も近い面)
    const FORCED_FACE = (() => {
      const raw = (params.get('face') || '').trim();
      return ['+X','-X','+Z','-Z','+Y','-Y'].indexOf(raw) >= 0 ? raw : null;
    })();
    if (FORCED_FACE) log('[sphere off-axis] forced face = ' + FORCED_FACE + ' (2-screen L mode)', 'ok');

    // URL プリセット (起動時自動設定)
    //   ?snapFace=A|F  — A=+X, F=-Z 強制スナップ面 (overview OFF 時にこの面へ着地)
    //   ?overview=1    — 入室直後 overview 視点 (ローカルのみ、サーバ非同期)
    //   ?fullscreen=1  — Enter キー押下で全画面化 (初回のみ)
    //   使用例: /space2?role=observer&snapFace=A&overview=1&fullscreen=1
    const URL_PRESET = {
      snapFaceLabel: (() => {
        const raw = (params.get('snapFace') || '').trim().toUpperCase();
        return (raw === 'A' || raw === 'F') ? raw : null;
      })(),
      overview:   params.get('overview')   === '1',
      fullscreen: params.get('fullscreen') === '1',
    };
    // ラベル → face name (A=+X, F=-Z)
    URL_PRESET.snapFaceName = URL_PRESET.snapFaceLabel === 'A' ? '+X'
                            : URL_PRESET.snapFaceLabel === 'F' ? '-Z' : null;
    if (URL_PRESET.snapFaceName || URL_PRESET.overview || URL_PRESET.fullscreen) {
      log('[URL preset] ' + JSON.stringify(URL_PRESET), 'ok');
    }
    // URL overview がロックされている間は styleConfig.sphOverview を無視する (Q2=①)
    window.__urlOverviewLocked = !!URL_PRESET.overview;

    document.body.classList.toggle('is-camera',   ROLE === 'camera');
    document.body.classList.toggle('is-observer', ROLE === 'observer');
    document.body.classList.toggle('is-master',   ROLE === 'master');

    {
      const badge = document.getElementById('role-badge');
      if (badge) { badge.textContent = ROLE.toUpperCase(); badge.className = ROLE; }
    }

    // ========== Three.js セットアップ ==========
    const scene = new THREE.Scene();

    // canvasBox 前面 (Base と接する +Z 面) 用の共有テクスチャ。
    //   ・画像を全 canvasBox で使い回す (ロードは 1 回だけ)
    //   ・残り 5 面 (背面 + 側面 4) はグレー基調
    const _canvasBoxTex = new THREE.TextureLoader().load('/assets/canvas-front.png');
    if ('colorSpace' in _canvasBoxTex) _canvasBoxTex.colorSpace = THREE.SRGBColorSpace;
    else _canvasBoxTex.encoding = THREE.sRGBEncoding;
    _canvasBoxTex.anisotropy = 4;
    // 背景 = 白。距離フェード先の色と一致させると「遠方が空気に溶ける」ように見える
    scene.background = new THREE.Color(0xffffff);
    // 指数フォグ (視点から距離 d のフラグメントの色は color との mix になる):
    //   factor = exp(-(density * d)²), density=0.12 なら 10m で 24%→白 76%、15m でほぼ完全に白
    //   Fog (linear) より遠近の変化が自然。GridHelper (LineBasicMaterial) も対応する。
    //   ★ 床面自体は純白 (0xffffff) なので視覚的変化なし (白+白=白)。
    //      グリッド/境界線 (濃グレー) と他クライアントのアバターだけがフェードして見える。
    //   density は master 制御パネルから変更可能 (fogConfig で全クライアントに配信)
    // Plan B: linear Fog に変更 (near から far にかけて色が線形補間)
    //   ・床面グリッド・Shibuya 街並み・その他オブジェクトが同一の fog でカメラ距離フェード
    //   ・Shibuya baseline 色 (地平線色 #edf7fc)、near=20m、far=150m
    //   ・effect13 ON (default 室内) では far を縮めて "壁がもやに消える" 効果を抑制
    scene.fog = new THREE.Fog(0xedf7fc, 20, 150);

    // 効果3 (Fog 原点固定) は廃止。__patchSceneFog は完全削除 (呼出側も剥離済み)。
    window.__applyFogOriginMode = function () {};

    const camera = new THREE.PerspectiveCamera(
      72,
      window.innerWidth / window.innerHeight,
      0.005, 500   // near 5mm: canvasBox (奥行 2cm、base から 2cm 前方) を近接表示可能に
    );
    // 全ロール共通: 入室座標 (0, 1.5, 0)、初期回転 Yaw=-130°, Pitch=0, Roll=0
    const SPAWN_POS = { x: 0, y: 1.5, z: 0 };
    const INIT_YAW = -135 * Math.PI / 180;   // -135°
    const INIT_PITCH = 0;
    const INIT_ROLL = 0;
    camera.position.set(SPAWN_POS.x, SPAWN_POS.y, SPAWN_POS.z);
    camera.quaternion.setFromEuler(new THREE.Euler(INIT_PITCH, INIT_YAW, INIT_ROLL, 'YXZ'));

    // マスター専用 ワイヤーボックス (スポーン位置中心、2x2x2m、面なし、マゼンタ border)
    //   他ロールには非表示、マスターから見える参照指標として配置
    {
      const _mwbGeo = new THREE.BoxGeometry(2, 2, 2);
      const _mwbEdges = new THREE.EdgesGeometry(_mwbGeo);
      const _mwbMat = new THREE.LineBasicMaterial({ color: 0xff00ff });
      const _mwbMesh = new THREE.LineSegments(_mwbEdges, _mwbMat);
      _mwbMesh.name = 'master-wirebox';
      _mwbMesh.position.set(SPAWN_POS.x, SPAWN_POS.y, SPAWN_POS.z);
      _mwbMesh.visible = (ROLE === 'master');
      _mwbGeo.dispose();   // BoxGeometry は EdgesGeometry 作成後は不要
      scene.add(_mwbMesh);
    }

    // alpha:true にすると scene.background=null 時に canvas が透過し、下敷きの
    //   #bg-video (getUserMedia の背面カメラ映像) が透けて見える (camera role の AR モード)。
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    // モバイル GPU は DPR=3 (iPhone) だと 9x のピクセル処理となりフレームレートが
    // 著しく落ちる。camera (スマホ) ロールでは DPR を 2 に制限して描画コストを抑える。
    const _rawDPR = window.devicePixelRatio || 1;
    const _dprCap = (ROLE === 'camera') ? Math.min(_rawDPR, 2) : _rawDPR;
    renderer.setPixelRatio(_dprCap);
    renderer.setSize(window.innerWidth, window.innerHeight);
    // Tone mapping は無効化 (ACES では背景色/フォグ色が灰色寄りに圧縮され、
    //   オブジェクトは白みがかる視覚不一致が出るため)。
    //   トレードオフ: ambient=1 では影がほぼ見えなくなる → shadow を見たい時は ambient < 0.7 を推奨
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
    document.getElementById('stage').appendChild(renderer.domElement);

    // _bloomComposer / _bloomPass: applyCanvasLayout 内で参照されるため、
    //   TDZ 回避のためここで null で先行宣言 (本来の初期化は L474+ の _ensureBloomComposer で行う)
    let _bloomComposer = null;
    let _bloomPass = null;

    // canvas レイアウト: canvas は常に window 全体を占有 (letterbox しない)。
    //   同期 ON/OFF はカメラ視野内で「self の視錐台 base 面が canvas をちょうど埋める」
    //   ように、self avatar 側の base 距離 (depth) を動的計算することで実現する。
    //   → 視野やアスペクトは変えず、base=canvas viewport の見え方だけを変える。
    // 案 C: 窓枠 shape のアスペクトを canvas aspect に合わせて伸縮 (短辺保持)
    //   myDisplay の短辺 (min(w, h)) を保持し、もう一方を canvas aspect に追従させる。
    //   両 aspect が一致するため overlay camera の distV と distH も等しくなり、
    //   余白・食み出しなしで完全フィット。shape 更新後は myDisplay も同期して
    //   他機能 (UV 正規化 / snap パネル表示 / avatar frustum) と整合させる。
    function _computeFrameShapeSize(canvasAspect) {
      const baseW = (typeof myDisplay !== 'undefined' && myDisplay.width  > 0) ? myDisplay.width  : 0.30;
      const baseH = (typeof myDisplay !== 'undefined' && myDisplay.height > 0) ? myDisplay.height : 0.20;
      const shortSide = Math.min(baseW, baseH);
      let dispW, dispH;
      if (canvasAspect >= 1) {
        // canvas 横長 → 短辺を縦に、横を canvasAspect 倍に
        dispH = shortSide;
        dispW = shortSide * canvasAspect;
      } else {
        // canvas 縦長 → 短辺を横に、縦を 1/canvasAspect 倍に
        dispW = shortSide;
        dispH = shortSide / canvasAspect;
      }
      return { dispW, dispH };
    }
    // 最後に emit した shape を記憶 (変化時のみ displaySize broadcast)
    let _lastEmittedShape = { w: 0, h: 0 };
    function applyCanvasLayout() {
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      camera.aspect = winW / winH;
      camera.updateProjectionMatrix();
      renderer.setSize(winW, winH);
      if (_bloomComposer) {
        _bloomComposer.setSize(winW, winH);
      }
      // 効果8 用 CSS3DRenderer のサイズ + iframe transform 更新
      if (_siteCSS3DRenderer) _siteCSS3DRenderer.setSize(winW, winH);
      if (typeof _updateSiteCSS3DTransform === 'function') _updateSiteCSS3DTransform();
      // 効果7: 窓枠オーバーレイ (PerspectiveCamera) のアスペクト + 距離更新 + frame 再生成
      if (_overlayCamera) {
        const aspect = winW / winH;
        _overlayCamera.aspect = aspect;
        // 案 C: shape を canvas aspect に合わせて補正 (短辺保持) → myDisplay も同期
        const { dispW, dispH } = _computeFrameShapeSize(aspect);
        if (typeof myDisplay !== 'undefined') {
          myDisplay.width  = dispW;
          myDisplay.height = dispH;
        }
        // FRAME_DEPTH 取得 (TDZ 回避のため try)
        let _frameDepth = 0.03;
        try { _frameDepth = FRAME_DEPTH; } catch (_) {}
        const frontFaceZ = _frameDepth / 2;
        const fovRad = _overlayCamera.fov * Math.PI / 180;
        const halfTan = Math.tan(fovRad / 2);
        //   効果9 ON かつ viewerEye が frame 前方 (vz > frontFaceZ) にある時 → off-axis 投影
        //   それ以外 → symmetric フォールバック (案 C + FRAME_DEPTH/2 補正)
        const _useFrameOffaxis = !!(window.__effect && window.__effect[9])
                              && (typeof viewerEye !== 'undefined')
                              && (viewerEye.z > frontFaceZ + 1e-4);
        if (_useFrameOffaxis) {
          // === Off-axis: front face を near plane、viewerEye を camera 位置とする非対称視錐台 ===
          //   shape は overlay 原点に (±dispW/2, ±dispH/2, ±FRAME_DEPTH/2)
          //   近平面 z = frontFaceZ、camera z = viewerEye.z → near = vz - frontFaceZ
          const vx = viewerEye.x, vy = viewerEye.y, vz = viewerEye.z;
          const near = vz - frontFaceZ;
          const far  = near + _frameDepth + 10;   // frame 背面を十分に包含
          // 近平面 (front face 位置) における frustum 境界 (camera-local 座標)
          //   world (x, y, frontFaceZ) → camera-local (x - vx, y - vy, frontFaceZ - vz = -near)
          const left   = -dispW / 2 - vx;
          const right  = +dispW / 2 - vx;
          const top    = +dispH / 2 - vy;
          const bottom = -dispH / 2 - vy;
          _overlayCamera.position.set(vx, vy, vz);
          _overlayCamera.quaternion.identity();   // 常に -Z 方向を向く
          _overlayCamera.projectionMatrix.makePerspective(left, right, top, bottom, near, far);
          _overlayCamera.projectionMatrixInverse.copy(_overlayCamera.projectionMatrix).invert();
          // ※ updateProjectionMatrix() は fov/aspect で上書きするので呼ばない
          _overlayCamera.updateMatrixWorld();
        } else {
          // === Symmetric フォールバック (現状の案 C + FRAME_DEPTH/2 補正) ===
          //   shape aspect == canvas aspect になるので distV == distH、min/max 不要
          //   距離は frame の FRONT FACE が viewport にフィットするよう FRAME_DEPTH/2 分後退
          const frontFit = dispH / (2 * halfTan);
          const dist = frontFit + _frameDepth / 2;
          _overlayCamera.position.set(0, 0, dist);
          _overlayCamera.lookAt(0, 0, 0);
          _overlayCamera.updateProjectionMatrix();
        }
        if (typeof _rebuildFrame === 'function') _rebuildFrame(aspect);
        // shape が変化したら snap パネル border を更新するため displaySize broadcast
        //   ※ socket は後段で let 宣言されているため、入室前の applyCanvasLayout 呼出しでは
        //     TDZ エラー回避のため try/catch で握りつぶす (socket が無い時点では broadcast 不要)
        try {
          if (socket && socket.connected) {
            if (Math.abs(_lastEmittedShape.w - dispW) > 1e-6 || Math.abs(_lastEmittedShape.h - dispH) > 1e-6) {
              socket.emit('displaySize', { width: dispW, height: dispH });
              _lastEmittedShape.w = dispW;
              _lastEmittedShape.h = dispH;
            }
          }
        } catch (_) { /* socket 未初期化 (TDZ) → broadcast は後続の applyCanvasLayout 呼出しで発火 */ }
      }
    }

    // myDisplay は後段 (L6400 付近) で本初期化されるが、overlay setup で早期参照されるため
    //   ここで const 宣言を前倒し (TDZ 回避)。中身はデフォルト、後段で動的に更新される
    const myDisplay = { width: 0.30, height: 0.20, yaw: 0, pitch: 0, roll: 0, offaxis: false };

    // ===== 効果7: 窓枠オーバーレイ (PerspectiveCamera 重畳) =====
    //   メイン描画後に perspective カメラで額縁を前景として重ねる。
    //   ・独立 scene + 専用光源 (DirectionalLight ×2 + AmbientLight) でメイン光源と無関係に照明
    //   ・寸法は myDisplay (物理メートル) 参照、画面中央固定、奥行き 3cm
    //   ・内側 20×10 グリッドで open セルを指定可能
    const _overlayScene  = new THREE.Scene();
    // PerspectiveCamera: FOV 72°, near/far は小さな物理寸法に合わせ 0.001/1.0
    //   位置 Z は applyCanvasLayout で display サイズ + FOV から自動計算
    // FOV 72° は inline (FRAME_FOV 定数は後段で宣言されるため TDZ 回避)
    const _overlayCamera = new THREE.PerspectiveCamera(
      72,
      window.innerWidth / window.innerHeight,
      0.001, 1.0
    );
    _overlayCamera.position.set(0, 0, 0.2);   // 仮、applyCanvasLayout で上書き
    _overlayCamera.lookAt(0, 0, 0);
    const _frameGroup = new THREE.Group();
    _overlayScene.add(_frameGroup);
    // 側面・bevel 用 (shaded)。光源強度は案 L-1 (Dir 0.5 + Ambient 0.2)
    const _frameMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.6, metalness: 0.0,
    });
    // 前面 (caps) 用 (unlit、常に指定色固定)。
    //   ExtrudeGeometry の material group 0 = caps (前後の平面)
    //   group 1 = sides + bevel。_rebuildFrame で geom.groups を 3 分割し
    //   [back(白), sides, front(画像or白)] を Mesh materials 配列として渡す
    const _capsMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    // 前面専用 (効果8 とは別用途で残存、常に白一色)
    const _frontMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, map: null });
    // ===== 効果8 (改): 窓枠に自前サイトを iframe として重ね描き (CSS3DRenderer) =====
    //   ・SITE_POOL からランダム 1 サイトを選択 (入室時、各クライアント独立)
    //   ・CSS3DRenderer で iframe を 3D 平面として配置、_overlayCamera と同期
    //   ・効果8 ON → iframe 表示 (pointer-events 有効、操作可能)
    //   ・効果8 OFF → iframe 非表示
    //   ・将来、SITE_POOL にファイル追加するだけで抽選対象が拡張可能
    //   ※ 末尾スラッシュ必須: Firebase Hosting の cleanUrls: true が index.html を
    //     特殊 redirect し、相対パスの base URL が `/.../index/` と誤認されて CSS/JS
    //     参照が 404 になる (案 R-1)。`/sites/foo/` 形式なら cleanUrls は発動しない。
    //   firebase.json の redirect (`/sites/:sitename/index.html` → `/sites/:sitename/`) により、
    //   サイト内で href="index.html" を使っているサイトも自動的に末尾スラッシュ URL に正規化される。
    const SITE_POOL = [
      '/sites/youtube-ui-study/',
      '/sites/yahoo_ui-study/',
      '/sites/x-ui-study/',
      '/sites/google_ui-study/',
      '/sites/instagram_ui-study/',
    ];
    let _siteCSS3DRenderer = null;
    let _siteCSS3DScene    = null;
    let _siteIframe        = null;
    let _siteCSS3DObject   = null;
    const SITE_IFRAME_W = 1920;   // iframe の内部 pixel 幅 (CSS ピクセル)
    const SITE_IFRAME_H = 1080;
    function _initSiteCSS3D() {
      if (_siteCSS3DRenderer) return;   // 多重初期化防止
      if (typeof THREE.CSS3DRenderer !== 'function') {
        if (typeof log === 'function') log('[site] CSS3DRenderer 未ロード', 'err');
        return;
      }
      _siteCSS3DRenderer = new THREE.CSS3DRenderer();
      _siteCSS3DRenderer.setSize(window.innerWidth, window.innerHeight);
      _siteCSS3DRenderer.domElement.style.position = 'absolute';
      _siteCSS3DRenderer.domElement.style.top = '0';
      _siteCSS3DRenderer.domElement.style.left = '0';
      _siteCSS3DRenderer.domElement.style.pointerEvents = 'none';   // コンテナは透過
      const container = document.getElementById('css3d-container');
      if (container) container.appendChild(_siteCSS3DRenderer.domElement);
      _siteCSS3DScene = new THREE.Scene();
      _siteIframe = document.createElement('iframe');
      _siteIframe.style.width  = SITE_IFRAME_W + 'px';
      _siteIframe.style.height = SITE_IFRAME_H + 'px';
      _siteIframe.style.border = '0';
      _siteIframe.style.background = 'white';
      _siteIframe.style.pointerEvents = 'auto';   // iframe 単体ではクリック・スクロール受付
      _siteIframe.setAttribute('allow', 'autoplay; encrypted-media; fullscreen');
      _siteCSS3DObject = new THREE.CSS3DObject(_siteIframe);
      _siteCSS3DScene.add(_siteCSS3DObject);
      _updateSiteCSS3DTransform();
      // iframe 生成直後に clip-path を初期適用 (mask 既存の場合に備え)
      if (typeof _updateSiteIframeClipPath === 'function') _updateSiteIframeClipPath();
      // キー forwarder (効果10 と独立、常時): Enter/Escape 等のフルスクリーン操作キーを親 window に転送
      _siteIframe.addEventListener('load', () => {
        _attachSiteIframeKeyForwarder();
      });
      // 初期 attach (既にロード済の場合に備え)
      setTimeout(() => _attachSiteIframeKeyForwarder(), 100);
      if (typeof log === 'function') log('[site] CSS3DRenderer initialized', 'ok');
    }
    // iframe contentWindow に keydown forwarder を attach
    //   対象キー: Enter / NumpadEnter / Escape (フルスクリーン解除・ショートカット用)
    //   iframe 内で keydown が完結するのを防ぎ、親 window の既存 handler に届ける
    //   効果10 とは独立に動作 (常時 attach)
    function _attachSiteIframeKeyForwarder() {
      if (!_siteIframe) { log('[site] key forwarder skip: iframe null', 'warn'); return; }
      let win = null;
      try { win = _siteIframe.contentWindow; }
      catch (err) { log('[site] key forwarder cross-origin err: ' + err.message, 'err'); return; }
      if (!win) { log('[site] key forwarder skip: contentWindow null', 'warn'); return; }
      // 多重 attach 防止 (navigate のたびに新 contentWindow なので毎回 attach 必要)
      if (win.__space2KeyForwarderAttached) return;
      try {
        win.addEventListener('keydown', (e) => {
          if (e.code !== 'Enter' && e.code !== 'NumpadEnter' && e.code !== 'Escape') return;
          // iframe 内の trusted event (isTrusted=true) で親 document の requestFullscreen を直接呼ぶ。
          //   KeyboardEvent を dispatchEvent で再生成すると isTrusted=false となりユーザジェスチャ扱い
          //   されず requestFullscreen が拒否されるため、転送より先に fullscreen を実行する。
          //   INPUT/TEXTAREA にフォーカスがある場合はスキップ (フォーム入力中の誤発火を避ける)
          if (e.code === 'Enter' || e.code === 'NumpadEnter') {
            const tag = e.target && e.target.tagName;
            const isForm = (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT');
            if (!isForm && !document.fullscreenElement) {
              try {
                const el = document.documentElement;
                if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
                else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
              } catch (_) {}
            }
          }
          // 親 window の keydown handler (URL プリセット onEnter / Escape 解除等) に転送
          try {
            const ev = new KeyboardEvent('keydown', {
              code: e.code, key: e.key,
              altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
              bubbles: true, cancelable: true,
            });
            window.dispatchEvent(ev);
          } catch (err) { log('[site] key forward dispatch err: ' + err.message, 'err'); }
        }, { capture: true });
        win.__space2KeyForwarderAttached = true;
        log('[site] key forwarder attached (Enter/NumpadEnter/Escape → parent)', 'ok');
      } catch (err) {
        log('[site] key forwarder attach err: ' + err.message, 'err');
      }
    }
    window.__attachSiteIframeKeyForwarder = _attachSiteIframeKeyForwarder;
    function _updateSiteCSS3DTransform() {
      if (!_siteCSS3DObject) return;
      const w = (typeof myDisplay !== 'undefined' && myDisplay.width)  ? myDisplay.width  : 0.3;
      const h = (typeof myDisplay !== 'undefined' && myDisplay.height) ? myDisplay.height : 0.2;
      // iframe (SITE_IFRAME_W × SITE_IFRAME_H px) を dispW × dispH m にスケール
      _siteCSS3DObject.scale.set(w / SITE_IFRAME_W, h / SITE_IFRAME_H, 1);
      // 窓枠 front face (z = +FRAME_DEPTH/2) に位置合わせ
      const frontZ = (typeof FRAME_DEPTH !== 'undefined') ? FRAME_DEPTH / 2 : 0.015;
      _siteCSS3DObject.position.set(0, 0, frontZ);
      _siteCSS3DObject.quaternion.identity();
      _siteCSS3DObject.updateMatrixWorld();
    }
    // 案 M-1: 閉 cell 領域のみに iframe を表示するため SVG clipPath を適用
    //   evenodd 塗り規則で「iframe 全域 (+)」 − 「各 open cell (−)」として生成
    //   閉 cell + 外周枠 (FRAME_THICK) が可視、open cell は透過 → world と穴構造が視認可能
    //   _rebuildFrame のたびに _updateSiteIframeClipPath() が呼ばれマスク変化に追従
    function _ensureSiteClipSVG() {
      if (document.getElementById('site-clip-svg')) return;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.id = 'site-clip-svg';
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.style.position = 'absolute';
      svg.style.pointerEvents = 'none';
      const defs = document.createElementNS(ns, 'defs');
      const cp = document.createElementNS(ns, 'clipPath');
      cp.id = 'site-clip';
      cp.setAttribute('clipPathUnits', 'userSpaceOnUse');
      const pathEl = document.createElementNS(ns, 'path');
      pathEl.id = 'site-clip-path';
      pathEl.setAttribute('fill-rule', 'evenodd');
      cp.appendChild(pathEl);
      defs.appendChild(cp);
      svg.appendChild(defs);
      document.body.appendChild(svg);
    }
    function _updateSiteIframeClipPath() {
      if (!_siteIframe) return;
      const w = (typeof myDisplay !== 'undefined' && myDisplay.width)  ? myDisplay.width  : 0.3;
      const h = (typeof myDisplay !== 'undefined' && myDisplay.height) ? myDisplay.height : 0.2;
      if (w <= 0 || h <= 0) return;
      // shape 座標 ([-w/2, +w/2] × [-h/2, +h/2]) → iframe px ([0, W_px] × [0, H_px])
      //   iframe の Y 軸は下向き、shape の Y 軸は上向き (反転必要)
      const sx = (x) => (x + w / 2) / w * SITE_IFRAME_W;
      const sy = (y) => (h / 2 - y) / h * SITE_IFRAME_H;
      // 外周矩形 (+): iframe 全域を可視候補
      let d = 'M 0 0 L ' + SITE_IFRAME_W + ' 0 L ' + SITE_IFRAME_W + ' ' + SITE_IFRAME_H +
              ' L 0 ' + SITE_IFRAME_H + ' Z';
      const outerW = w / 2, outerH = h / 2;
      const availW = w - 2 * FRAME_THICK - (FRAME_GRID_COLS - 1) * INNER_WALL_THICK;
      const availH = h - 2 * FRAME_THICK - (FRAME_GRID_ROWS - 1) * INNER_WALL_THICK;
      let holeCount = 0;
      if (availW > 0 && availH > 0) {
        const cellW = availW / FRAME_GRID_COLS;
        const cellH = availH / FRAME_GRID_ROWS;
        // WebGL 窓枠と同じ merged polygon を使用して clip-path を生成
        //   ・_frameMergeAdjacent = true (default): 隣接 open cell を連結 → 1 つの多角形 hole
        //     → iframe 側も同じ多角形で穴を開けることで、WebGL と clip-path の境界が完全一致 →
        //        隣接 open cell 間の "細い格子壁" が iframe に現れない
        //   ・false: 旧 ロジックで cell 毎の矩形を subtract
        if (_frameMergeAdjacent && typeof _computeFrameHolesMerged === 'function') {
          const aspect = (window.innerWidth) / (window.innerHeight || 1);
          const mergedPaths = _computeFrameHolesMerged(aspect, cellW, cellH, outerW, outerH);
          for (const p of mergedPaths) {
            const pts = (typeof p.getPoints === 'function') ? p.getPoints() : null;
            if (!pts || pts.length < 3) continue;
            holeCount++;
            d += ' M ' + sx(pts[0].x).toFixed(2) + ' ' + sy(pts[0].y).toFixed(2);
            for (let i = 1; i < pts.length; i++) {
              d += ' L ' + sx(pts[i].x).toFixed(2) + ' ' + sy(pts[i].y).toFixed(2);
            }
            d += ' Z';
          }
        } else {
          // Fallback: 個別 cell 矩形で subtract (格子壁が残るが単純で安全)
          for (let r = 0; r < FRAME_GRID_ROWS; r++) {
            for (let c = 0; c < FRAME_GRID_COLS; c++) {
              if (!_openMask[r] || !_openMask[r][c]) continue;
              holeCount++;
              const x0 = -outerW + FRAME_THICK + c * (cellW + INNER_WALL_THICK);
              const x1 = x0 + cellW;
              const y1 = outerH - FRAME_THICK - r * (cellH + INNER_WALL_THICK);
              const y0 = y1 - cellH;
              const px0 = sx(x0), px1 = sx(x1);
              const py0 = sy(y1), py1 = sy(y0);
              d += ' M ' + px0.toFixed(2) + ' ' + py0.toFixed(2) +
                   ' L ' + px1.toFixed(2) + ' ' + py0.toFixed(2) +
                   ' L ' + px1.toFixed(2) + ' ' + py1.toFixed(2) +
                   ' L ' + px0.toFixed(2) + ' ' + py1.toFixed(2) + ' Z';
            }
          }
        }
      }
      const clipExpr = 'path(evenodd, "' + d + '")';
      try {
        _siteIframe.style.clipPath = clipExpr;
        _siteIframe.style.webkitClipPath = clipExpr;
      } catch (_) {}
      _ensureSiteClipSVG();
      const pathEl = document.getElementById('site-clip-path');
      if (pathEl) pathEl.setAttribute('d', d);
      if (typeof log === 'function') {
        log('[site-clip] updated: holes=' + holeCount + ' merged=' + !!_frameMergeAdjacent +
            ' pathLen=' + d.length, 'ok');
      }
    }
    function _pickAndLoadSite() {
      _initSiteCSS3D();
      if (!_siteIframe) return;
      if (!SITE_POOL || SITE_POOL.length === 0) {
        if (typeof log === 'function') log('[site] SITE_POOL 空', 'warn');
        return;
      }
      const chosen = SITE_POOL[Math.floor(Math.random() * SITE_POOL.length)];
      _siteIframe.src = chosen;
      if (typeof log === 'function') log('[site] 選択 → ' + chosen, 'ok');
    }
    window.__pickAndLoadSite = _pickAndLoadSite;
    // ===== 物理メートル値での窓枠定数 (PerspectiveCamera 使用) =====
    const FRAME_THICK   = 0.008;   // 8mm 外周枠太さ
    const FRAME_DEPTH   = 0.015;   // 1.5cm 奥行き (指定)
    const BEVEL_THICK   = 0.006;   // 6mm 斜面 Z 方向
    const BEVEL_SIZE    = 0.004;   // 4mm 斜面 XY 方向 (セルサイズに応じ動的縮小)
    const BEVEL_SEG     = 1;
    const FRAME_FOV     = 72;      // PerspectiveCamera 垂直 FOV (度)
    // === グリッド構造 (20×10 固定、マスターローカル) ===
    const FRAME_GRID_COLS = 20;
    const FRAME_GRID_ROWS = 10;
    const INNER_WALL_THICK = FRAME_THICK;   // セル間の仕切り太さ = 外周と同じ (指定)
    // 開閉マスク (true = 穴、false = 枠材) — 既定: 中央 cols 5-14 × rows 2-7 を開く
    const _openMask = [];
    for (let r = 0; r < FRAME_GRID_ROWS; r++) {
      const row = [];
      for (let c = 0; c < FRAME_GRID_COLS; c++) {
        row.push(c >= 5 && c <= 14 && r >= 2 && r <= 7);
      }
      _openMask.push(row);
    }
    // Frame は 1 本の ExtrudeGeometry Mesh で構築、aspect/マスク変化時に再生成
    let _frameMesh = null;
    let _lastFrameAspect = window.innerWidth / window.innerHeight;
    // 案 GR-B: 隣接する open セルを融合 (仕切り消去) するフラグ (一時要素、OFF で案 GR-A 復帰)
    let _frameMergeAdjacent = true;

    // ===== 案 GR-B: open セル連結領域を融合し境界 Path を構築 =====
    //   ・サブピクセル格子 (cell + 壁 + コーナー) でラスタライズ
    //   ・各 open サブピクセルの 4 辺で「隣接する closed/OOB があれば境界」判定
    //   ・CCW 方向付き辺を map に収集 → 連結チェーンで多角形トレース
    //   ・共線頂点を簡素化
    function _computeFrameHolesMerged(aspect, cellW, cellH, outerW, outerH) {
      const SR = 2 * FRAME_GRID_ROWS + 1;
      const SC = 2 * FRAME_GRID_COLS + 1;
      // サブセル境界の世界 x/y 座標
      const sx = new Array(SC + 1);
      const sy = new Array(SR + 1);
      sx[0] = -outerW;
      sx[1] = -outerW + FRAME_THICK;
      for (let c = 0; c < FRAME_GRID_COLS; c++) {
        const xL = -outerW + FRAME_THICK + c * (cellW + INNER_WALL_THICK);
        const xR = xL + cellW;
        sx[2 * c + 1] = xL;
        sx[2 * c + 2] = xR;
      }
      sx[SC] = outerW;
      sy[0] = outerH;
      sy[1] = outerH - FRAME_THICK;
      for (let r = 0; r < FRAME_GRID_ROWS; r++) {
        const yT = outerH - FRAME_THICK - r * (cellH + INNER_WALL_THICK);
        const yB = yT - cellH;
        sy[2 * r + 1] = yT;
        sy[2 * r + 2] = yB;
      }
      sy[SR] = -outerH;
      // 各サブピクセルの open/closed 判定
      const open = Array.from({ length: SR }, () => new Array(SC).fill(false));
      for (let r = 0; r < FRAME_GRID_ROWS; r++) {
        for (let c = 0; c < FRAME_GRID_COLS; c++) {
          if (!_openMask[r] || !_openMask[r][c]) continue;
          open[2 * r + 1][2 * c + 1] = true;  // セル本体
          // 水平壁 (下、row r と r+1 の間)
          if (r + 1 < FRAME_GRID_ROWS && _openMask[r + 1] && _openMask[r + 1][c]) {
            open[2 * r + 2][2 * c + 1] = true;
          }
          // 垂直壁 (右、col c と c+1 の間)
          if (c + 1 < FRAME_GRID_COLS && _openMask[r][c + 1]) {
            open[2 * r + 1][2 * c + 2] = true;
          }
          // コーナー (4 セル全てが open の時のみ)
          if (r + 1 < FRAME_GRID_ROWS && c + 1 < FRAME_GRID_COLS
              && _openMask[r + 1] && _openMask[r + 1][c] && _openMask[r][c + 1] && _openMask[r + 1][c + 1]) {
            open[2 * r + 2][2 * c + 2] = true;
          }
        }
      }
      // ★ バグ修正: サブピクセル間で対角接触する「別領域同士」が同一頂点を共有するとき、
      //   edgesFrom.set が後勝ちで上書きされてしまい、ウォーカーが斜めに切り裂かれた
      //   不正ポリゴンを生成し、ExtrudeGeometry の triangulation で斜線になる。
      //   対策: 4-連結 flood fill で "open サブピクセルの連結領域" を分離し、
      //   各領域ごとに独立した edgesFrom を構築してウォーク。
      //   対角接触の 2 領域は 4-連結では同じ領域にならないため、頂点衝突が解消。
      const vKey = (r, c) => r + ',' + c;
      const visited = Array.from({ length: SR }, () => new Array(SC).fill(false));
      const regions = [];
      for (let sr = 0; sr < SR; sr++) {
        for (let sc = 0; sc < SC; sc++) {
          if (!open[sr][sc] || visited[sr][sc]) continue;
          const region = [];
          const stack = [[sr, sc]];
          visited[sr][sc] = true;
          while (stack.length) {
            const cur = stack.pop();
            region.push(cur);
            const cr = cur[0], cc = cur[1];
            const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
            for (let di = 0; di < 4; di++) {
              const nr = cr + dirs[di][0], nc = cc + dirs[di][1];
              if (nr < 0 || nr >= SR || nc < 0 || nc >= SC) continue;
              if (!open[nr][nc] || visited[nr][nc]) continue;
              visited[nr][nc] = true;
              stack.push([nr, nc]);
            }
          }
          regions.push(region);
        }
      }
      // 各領域ごとに境界 Path を構築
      const paths = [];
      for (let ri = 0; ri < regions.length; ri++) {
        const region = regions[ri];
        // この領域のみの open set (他領域のサブピクセルは "closed" 扱い)
        const inRegion = new Set();
        for (let i = 0; i < region.length; i++) inRegion.add(region[i][0] * SC + region[i][1]);
        const isOpenInRegion = (sr, sc) => (sr >= 0 && sr < SR && sc >= 0 && sc < SC && inRegion.has(sr * SC + sc));
        // ★ 案 B-1: マルチマップで複数出力エッジを許容
        //   同一領域内の pinch point (斜め接触で頂点共有) で、1 頂点から 2 本の
        //   出力エッジが生じるケースを正しく分離するため
        const edgesFrom = new Map();   // Map<key, Array<nextKey>>
        const addEdge = (from, to) => {
          if (!edgesFrom.has(from)) edgesFrom.set(from, []);
          edgesFrom.get(from).push(to);
        };
        let totalEdges = 0;
        for (let i = 0; i < region.length; i++) {
          const sr = region[i][0], sc = region[i][1];
          const up    = isOpenInRegion(sr - 1, sc);
          const down  = isOpenInRegion(sr + 1, sc);
          const left  = isOpenInRegion(sr, sc - 1);
          const right = isOpenInRegion(sr, sc + 1);
          if (!up)    { addEdge(vKey(sr, sc + 1), vKey(sr, sc));               totalEdges++; }
          if (!down)  { addEdge(vKey(sr + 1, sc), vKey(sr + 1, sc + 1));       totalEdges++; }
          if (!left)  { addEdge(vKey(sr, sc), vKey(sr + 1, sc));               totalEdges++; }
          if (!right) { addEdge(vKey(sr + 1, sc + 1), vKey(sr, sc + 1));       totalEdges++; }
        }
        // 右手則 walker: 複数出力時に左折 (CCW 90°) を最優先に選択
        //   cross > 0 → 左折、cross = 0 && dot > 0 → 直進、cross < 0 → 右折、cross = 0 && dot < 0 → U ターン
        //   スコア: 左折=3 > 直進=2 > 右折=1 > U=0
        const pickNextIdx = (currKey, incomingDir, outsArr) => {
          if (outsArr.length === 1) return 0;
          const cparts = currKey.split(',');
          const cr = +cparts[0], cc = +cparts[1];
          let bestIdx = 0, bestScore = -Infinity;
          for (let j = 0; j < outsArr.length; j++) {
            const nparts = outsArr[j].split(',');
            const nr = +nparts[0], nc = +nparts[1];
            const odr = nr - cr, odc = nc - cc;
            const cross = incomingDir[0] * odc - incomingDir[1] * odr;
            const dot   = incomingDir[0] * odr + incomingDir[1] * odc;
            let score;
            if (cross > 0)                  score = 3;   // 左折 (最優先)
            else if (cross === 0 && dot > 0) score = 2;   // 直進
            else if (cross < 0)              score = 1;   // 右折
            else                              score = 0;   // U ターン (ほぼ発生しない)
            if (score > bestScore) { bestScore = score; bestIdx = j; }
          }
          return bestIdx;
        };
        // 全エッジを消費するまで複数ポリゴンを抽出
        const safetyMax = totalEdges + 10;
        let safety = 0;
        while (edgesFrom.size > 0) {
          if (++safety > safetyMax * 2) break;
          // 開始頂点: 残っている最初の頂点
          let startKey = null;
          for (const [k, outs] of edgesFrom) {
            if (outs && outs.length > 0) { startKey = k; break; }
          }
          if (!startKey) break;
          const seq = [];
          let current = startKey;
          let incomingDir = null;
          for (let i = 0; i < safetyMax; i++) {
            seq.push(current);
            const outs = edgesFrom.get(current);
            if (!outs || outs.length === 0) break;
            const idx = (incomingDir === null) ? 0 : pickNextIdx(current, incomingDir, outs);
            const next = outs[idx];
            outs.splice(idx, 1);
            if (outs.length === 0) edgesFrom.delete(current);
            // 新しい incomingDir を計算
            const cparts = current.split(',');
            const nparts = next.split(',');
            incomingDir = [(+nparts[0]) - (+cparts[0]), (+nparts[1]) - (+cparts[1])];
            if (next === startKey) break;
            current = next;
          }
          if (seq.length < 3) continue;
          // 世界座標へ
          const worldPts = seq.map((k) => {
            const parts = k.split(',');
            return [sx[+parts[1]], sy[+parts[0]]];
          });
          // 共線頂点を除去
          const simp = [];
          for (let i = 0; i < worldPts.length; i++) {
            const p0 = worldPts[(i - 1 + worldPts.length) % worldPts.length];
            const p1 = worldPts[i];
            const p2 = worldPts[(i + 1) % worldPts.length];
            const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
            if (Math.abs(cross) > 1e-9) simp.push(p1);
          }
          if (simp.length < 3) continue;
          // ===== 診断ログ (inset 前): 符号付面積・頂点数・最初の 3 頂点 =====
          let sArea = 0;
          for (let i = 0; i < simp.length; i++) {
            const a = simp[i], b = simp[(i + 1) % simp.length];
            sArea += (a[0] * b[1] - b[0] * a[1]);
          }
          sArea *= 0.5;
          const windingPre = sArea > 0 ? 'CCW' : sArea < 0 ? 'CW' : 'ZERO';
          let vertsStr = '';
          for (let i = 0; i < Math.min(simp.length, 4); i++) {
            vertsStr += ' (' + simp[i][0].toFixed(4) + ',' + simp[i][1].toFixed(4) + ')';
          }
          // ★ 頂点を微小に重心方向へインセット
          let gx = 0, gy = 0;
          for (const p of simp) { gx += p[0]; gy += p[1]; }
          gx /= simp.length; gy /= simp.length;
          const EPS = 1e-5;
          const inset = simp.map((p) => {
            const dx = gx - p[0], dy = gy - p[1];
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len < 1e-9) return [p[0], p[1]];
            return [p[0] + (dx / len) * EPS, p[1] + (dy / len) * EPS];
          });
          // ===== 診断ログ (inset 後): 符号付面積・サイズ変化 =====
          let sAreaPost = 0;
          for (let i = 0; i < inset.length; i++) {
            const a = inset[i], b = inset[(i + 1) % inset.length];
            sAreaPost += (a[0] * b[1] - b[0] * a[1]);
          }
          sAreaPost *= 0.5;
          const areaChange = Math.abs(sArea) > 1e-12 ? (sAreaPost / sArea) : 0;
          log('[poly-diag] region#' + ri + ' poly=' + paths.length + ' verts=' + simp.length +
              ' winding=' + windingPre + ' area=' + sArea.toFixed(6) +
              ' → postArea=' + sAreaPost.toFixed(6) +
              ' ratio=' + areaChange.toFixed(3) +
              (areaChange < 0.5 || areaChange > 1.5 ? ' ⚠️ large area change!' : '') +
              ' first:' + vertsStr, 'ok');
          const path = new THREE.Path();
          path.moveTo(inset[0][0], inset[0][1]);
          for (let i = 1; i < inset.length; i++) path.lineTo(inset[i][0], inset[i][1]);
          path.lineTo(inset[0][0], inset[0][1]);
          paths.push(path);
        }
      }
      return paths;
    }

    // ===== 窓枠グリッド自動生成 (案 E: seed 配信 + Perlin + 連結化 + 二分探索) =====
    //   条件:
    //     ① open 比率 20〜60%
    //     ② 全 open セルが 1 つの連結領域
    //     ③ Noise-based (Perlin) 分布
    //     ④ noiseScale = 4.0、最大 5 回 retry、全失敗時は中央 10×6 全開
    function _makePerlin2D(seed) {
      // seed から permutation table を shuffle
      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) p[i] = i;
      let s = (seed >>> 0) || 1;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      for (let i = 255; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
      }
      const perm = new Uint8Array(512);
      for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
      const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
      const lerp = (a, b, t) => a + t * (b - a);
      const grad = (hash, x, y) => {
        const h = hash & 3;
        const u = h < 2 ? x : y;
        const v = h < 2 ? y : x;
        return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
      };
      return function perlin2(x, y) {
        const X = Math.floor(x) & 255;
        const Y = Math.floor(y) & 255;
        const xf = x - Math.floor(x);
        const yf = y - Math.floor(y);
        const u = fade(xf);
        const v = fade(yf);
        const aa = perm[perm[X] + Y];
        const ab = perm[perm[X] + Y + 1];
        const ba = perm[perm[X + 1] + Y];
        const bb = perm[perm[X + 1] + Y + 1];
        const x1 = lerp(grad(aa, xf, yf), grad(ba, xf - 1, yf), u);
        const x2 = lerp(grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1), u);
        return lerp(x1, x2, v);   // 概ね [-1, 1] 範囲
      };
    }
    function _extractLargestConnected(rawMask, rows, cols) {
      const visited = Array.from({ length: rows }, () => new Array(cols).fill(false));
      let bestSize = 0;
      let bestComp = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (!rawMask[r][c] || visited[r][c]) continue;
          const comp = [];
          const stack = [[r, c]];
          visited[r][c] = true;
          while (stack.length) {
            const [cr, cc] = stack.pop();
            comp.push([cr, cc]);
            const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
            for (let di = 0; di < 4; di++) {
              const nr = cr + dirs[di][0], nc = cc + dirs[di][1];
              if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
              if (!rawMask[nr][nc] || visited[nr][nc]) continue;
              visited[nr][nc] = true;
              stack.push([nr, nc]);
            }
          }
          if (comp.length > bestSize) {
            bestSize = comp.length;
            bestComp = comp;
          }
        }
      }
      const newMask = Array.from({ length: rows }, () => new Array(cols).fill(false));
      for (const [r, c] of bestComp) newMask[r][c] = true;
      return { mask: newMask, size: bestSize };
    }
    // 案 F-2: open 領域内部の「孤立した閉セル (= 内側の閉じ穴)」を埋める
    //   外周から 4-連結で到達不能な closed セル = 周囲を open に囲まれた孤島
    //   これらを open 化することで、polygon 生成時に CW (= 内側境界) polygon が
    //   出ない = shape.holes が CCW のみになり、earcut の "入れ子穴" 誤処理を回避
    function _fillInteriorHoles(mask, rows, cols) {
      const exterior = Array.from({ length: rows }, () => new Array(cols).fill(false));
      const stack = [];
      // マスク外周の closed セルを "exterior" として seed
      for (let r = 0; r < rows; r++) {
        if (!mask[r][0] && !exterior[r][0])         { exterior[r][0] = true; stack.push([r, 0]); }
        if (!mask[r][cols - 1] && !exterior[r][cols - 1]) { exterior[r][cols - 1] = true; stack.push([r, cols - 1]); }
      }
      for (let c = 0; c < cols; c++) {
        if (!mask[0][c] && !exterior[0][c])         { exterior[0][c] = true; stack.push([0, c]); }
        if (!mask[rows - 1][c] && !exterior[rows - 1][c]) { exterior[rows - 1][c] = true; stack.push([rows - 1, c]); }
      }
      // 4-連結 flood fill で外周到達可能な closed セルを全てマーク
      while (stack.length) {
        const cur = stack.pop();
        const r = cur[0], c = cur[1];
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (let d = 0; d < 4; d++) {
          const nr = r + dirs[d][0], nc = c + dirs[d][1];
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
          if (mask[nr][nc] || exterior[nr][nc]) continue;
          exterior[nr][nc] = true;
          stack.push([nr, nc]);
        }
      }
      // exterior でない closed セル = 内部孤島 → open 化
      let filled = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (!mask[r][c] && !exterior[r][c]) {
            mask[r][c] = true;
            filled++;
          }
        }
      }
      return filled;
    }

    // 2×2 セルブロックの「斜めのみ open」パターンを除去
    //   NW+SE open & NE+SW closed → NE を open に
    //   NE+SW open & NW+SE closed → NW を open に
    //   iterate で再帰的に発生する新しい斜めも解消
    function _removeCellDiagonals(mask, rows, cols) {
      let iter = 0;
      let changed;
      do {
        changed = false;
        for (let r = 0; r < rows - 1; r++) {
          for (let c = 0; c < cols - 1; c++) {
            const tl = !!mask[r][c], tr = !!mask[r][c + 1];
            const bl = !!mask[r + 1][c], br = !!mask[r + 1][c + 1];
            if (tl && !tr && !bl && br) {
              mask[r][c + 1] = true;   // Pinch 1: NE 側を open に
              changed = true;
            } else if (!tl && tr && bl && !br) {
              mask[r][c] = true;       // Pinch 2: NW 側を open に
              changed = true;
            }
          }
        }
        iter++;
      } while (changed && iter < 10);
    }
    function _generateAutoMask(baseSeed) {
      const COLS = FRAME_GRID_COLS;
      const ROWS = FRAME_GRID_ROWS;
      const SCALE = 4.0;
      const TOTAL = COLS * ROWS;
      const MIN_RATIO = 0.40;
      const MAX_RATIO = 0.60;
      const MAX_RETRY = 5;
      for (let retry = 0; retry < MAX_RETRY; retry++) {
        const seed = ((baseSeed >>> 0) + retry * 1337) >>> 0;
        const perlin = _makePerlin2D(seed);
        // ノイズフィールドを生成
        const field = [];
        for (let r = 0; r < ROWS; r++) {
          const row = [];
          for (let c = 0; c < COLS; c++) {
            row.push(perlin(c / SCALE, r / SCALE));
          }
          field.push(row);
        }
        // 二分探索で threshold を調整
        let low = -1.0, high = 1.0;
        for (let iter = 0; iter < 30; iter++) {
          const mid = (low + high) / 2;
          const rawMask = field.map(row => row.map(v => v > mid));
          const { mask: connected, size } = _extractLargestConnected(rawMask, ROWS, COLS);
          const ratio = size / TOTAL;
          if (ratio >= MIN_RATIO && ratio <= MAX_RATIO) {
            // 斜めパターンを除去
            _removeCellDiagonals(connected, ROWS, COLS);
            // 案 F-2: open 領域内部の閉セル孤島を埋める (CW polygon 発生を根絶)
            const filledCount = _fillInteriorHoles(connected, ROWS, COLS);
            // 再度 largest connected を抽出 (孤立セル解消)
            const re = _extractLargestConnected(connected, ROWS, COLS);
            // ===== 診断ログ =====
            //   seed 16 進、cleaned ratio、Perlin 出力の範囲 (NaN/異常値検出)
            //   マスクを ASCII グリッドで出力 (console にコピーして解析用)
            const seedHex = '0x' + (seed >>> 0).toString(16).toUpperCase().padStart(8, '0');
            let perlinMin = Infinity, perlinMax = -Infinity, hasNaN = false;
            for (let rr = 0; rr < ROWS; rr++) {
              for (let cc = 0; cc < COLS; cc++) {
                const v = field[rr][cc];
                if (isNaN(v)) hasNaN = true;
                if (v < perlinMin) perlinMin = v;
                if (v > perlinMax) perlinMax = v;
              }
            }
            let maskStr = '';
            for (let rr = 0; rr < ROWS; rr++) {
              let line = '';
              for (let cc = 0; cc < COLS; cc++) {
                line += re.mask[rr][cc] ? 'O ' : '. ';
              }
              maskStr += '\n  ' + line;
            }
            log('[frame-diag] seed=' + seedHex + ' retry=' + retry + ' iter=' + iter +
                ' ratio=' + ratio.toFixed(3) + ' → cleaned=' + (re.size / TOTAL).toFixed(3) +
                ' interior-filled=' + filledCount +
                ' perlin=[' + perlinMin.toFixed(3) + ',' + perlinMax.toFixed(3) + ']' +
                (hasNaN ? ' ⚠️ NaN!' : '') +
                ' MASK:' + maskStr, 'ok');
            return re.mask;
          }
          if (ratio < MIN_RATIO) high = mid;   // open 増やす → threshold 下げる
          else                    low = mid;    // open 減らす → threshold 上げる
        }
        // この seed では収束失敗 → retry
      }
      // 全 retry 失敗: フォールバック 中央 10×6 全開
      log('[frame] auto-mask fallback: center 10x6', 'warn');
      const fallback = Array.from({ length: FRAME_GRID_ROWS }, () => new Array(FRAME_GRID_COLS).fill(false));
      for (let r = 2; r <= 7; r++) {
        for (let c = 5; c <= 14; c++) fallback[r][c] = true;
      }
      return fallback;
    }

    function _rebuildFrame(aspect) {
      _lastFrameAspect = aspect;
      // 既存の Mesh を破棄
      if (_frameMesh) {
        _frameGroup.remove(_frameMesh);
        if (_frameMesh.geometry) _frameMesh.geometry.dispose();
        _frameMesh = null;
      }
      // 外周 = ディスプレイサイズ (物理メートル)、画面中央固定
      const dispW = (typeof myDisplay !== 'undefined' && myDisplay.width)  || 0.30;
      const dispH = (typeof myDisplay !== 'undefined' && myDisplay.height) || 0.20;
      const outerW = dispW / 2;   // 半幅 (中心が原点)
      const outerH = dispH / 2;
      // グリッドセル寸法 (全セル分 + 内壁 + 外周厚みを差し引いた残りをセル数で分割)
      const availW = dispW - 2 * FRAME_THICK - (FRAME_GRID_COLS - 1) * INNER_WALL_THICK;
      const availH = dispH - 2 * FRAME_THICK - (FRAME_GRID_ROWS - 1) * INNER_WALL_THICK;
      if (availW <= 0 || availH <= 0) return;
      const cellW = availW / FRAME_GRID_COLS;
      const cellH = availH / FRAME_GRID_ROWS;
      if (cellW <= 0 || cellH <= 0) return;
      // PerspectiveCamera では内側斜面 (bevel) は不要 — 側面は perspective により自然に可視化
      //   bevel を完全に無効化し、ジャム (jamb) を視線に対して垂直な平面として描画
      const shape = new THREE.Shape();
      shape.moveTo(-outerW, -outerH);
      shape.lineTo( outerW, -outerH);
      shape.lineTo( outerW,  outerH);
      shape.lineTo(-outerW,  outerH);
      shape.lineTo(-outerW, -outerH);
      // Hole 生成: 案 GR-B (融合) か 案 GR-A (仕切り残す) を切替
      if (_frameMergeAdjacent) {
        // 案 GR-B: 隣接 open セルを融合、連結領域を 1 つの多角形 hole として生成
        const mergedPaths = _computeFrameHolesMerged(aspect, cellW, cellH, outerW, outerH);
        log('[frame-diag] merged paths count=' + mergedPaths.length +
            ' cellW=' + cellW.toFixed(5) + ' cellH=' + cellH.toFixed(5) +
            ' outerW=' + outerW.toFixed(5) + ' outerH=' + outerH.toFixed(5), 'ok');
        for (const p of mergedPaths) shape.holes.push(p);
      } else {
        // 案 GR-A: 各 open セルを独立 hole として追加 (仕切り残す、フォールバック)
        for (let row = 0; row < FRAME_GRID_ROWS; row++) {
          for (let col = 0; col < FRAME_GRID_COLS; col++) {
            if (!_openMask[row] || !_openMask[row][col]) continue;
            const x0 = -outerW + FRAME_THICK + col * (cellW + INNER_WALL_THICK);
            const x1 = x0 + cellW;
            const y1 = outerH - FRAME_THICK - row * (cellH + INNER_WALL_THICK);
            const y0 = y1 - cellH;
            const hole = new THREE.Path();
            hole.moveTo(x0, y0);
            hole.lineTo(x1, y0);
            hole.lineTo(x1, y1);
            hole.lineTo(x0, y1);
            hole.lineTo(x0, y0);
            shape.holes.push(hole);
          }
        }
      }
      const geom = new THREE.ExtrudeGeometry(shape, {
        depth: FRAME_DEPTH,
        bevelEnabled: false,   // perspective 投影で側面が自然に見える、bevel 不要
      });
      geom.translate(0, 0, -FRAME_DEPTH / 2);   // Z 中心を 0 に合わせる
      // 案 M-1 拡張: ExtrudeGeometry は groups=[{caps=back+front, matIdx:0}, {sides, matIdx:1}] を生成。
      //   bevel 無効時 buildLidFaces は back → front の順で三角形を積むため、
      //   caps.count の前半 = back、後半 = front。背面 (_capsMaterial 白) と前面 (_frontMaterial) を分離。
      if (geom.groups && geom.groups.length >= 2) {
        const capsCount = geom.groups[0].count;
        const sideStart = geom.groups[1].start;
        const sideCount = geom.groups[1].count;
        geom.clearGroups();
        geom.addGroup(0,              capsCount / 2, 0);   // back (白)
        geom.addGroup(capsCount / 2,  capsCount / 2, 2);   // front (効果8 で画像)
        geom.addGroup(sideStart,      sideCount,     1);   // sides (shaded)
      }
      _frameMesh = new THREE.Mesh(geom, [_capsMaterial, _frameMaterial, _frontMaterial]);
      _frameGroup.add(_frameMesh);
      // 効果8 (iframe) の CSS3D オブジェクトも新サイズに合わせて追従
      if (typeof _updateSiteCSS3DTransform === 'function') _updateSiteCSS3DTransform();
      // 案 M-1: iframe clip-path を閉 cell 配置に合わせて再生成 (mask 変化ごとに追従)
      if (typeof _updateSiteIframeClipPath === 'function') _updateSiteIframeClipPath();
    }
    // マスク制御 API (master UI から呼び出し)
    window.__frameGridDims = function() {
      return { cols: FRAME_GRID_COLS, rows: FRAME_GRID_ROWS };
    };
    window.__getFrameCellState = function(row, col) {
      if (row < 0 || row >= FRAME_GRID_ROWS || col < 0 || col >= FRAME_GRID_COLS) return false;
      return !!(_openMask[row] && _openMask[row][col]);
    };
    window.__toggleFrameCell = function(row, col) {
      if (row < 0 || row >= FRAME_GRID_ROWS || col < 0 || col >= FRAME_GRID_COLS) return;
      _openMask[row][col] = !_openMask[row][col];
      _rebuildFrame(_lastFrameAspect);
    };
    window.__setAllFrameCells = function(open) {
      for (let r = 0; r < FRAME_GRID_ROWS; r++) {
        for (let c = 0; c < FRAME_GRID_COLS; c++) _openMask[r][c] = !!open;
      }
      _rebuildFrame(_lastFrameAspect);
    };
    window.__invertFrameCells = function() {
      for (let r = 0; r < FRAME_GRID_ROWS; r++) {
        for (let c = 0; c < FRAME_GRID_COLS; c++) _openMask[r][c] = !_openMask[r][c];
      }
      _rebuildFrame(_lastFrameAspect);
    };
    // ===== 効果12: 窓枠スケルトン (外周 1 セル残し + 内側全開) =====
    //   ・ON  時: 現在の _openMask を退避し、外周 1 セルだけ枠材 / 内側全開に差替え → _rebuildFrame
    //   ・OFF 時: 退避したマスクを復元して _rebuildFrame
    //   ・ON 中に frameSeed 受信された場合は退避側だけ更新 (下記 socket.on('frameSeed') 側で判定)
    let _effect12SavedMask = null;
    function _setEffect12(on) {
      try {
        if (on) {
          if (!_effect12SavedMask) {
            // 現在のマスクをディープコピーで退避
            _effect12SavedMask = _openMask.map((row) => row.slice());
          }
          // 外周 1 セル残し (外周は枠材 = false、内側は開 = true)
          for (let r = 0; r < FRAME_GRID_ROWS; r++) {
            for (let c = 0; c < FRAME_GRID_COLS; c++) {
              const isOuter = (r === 0 || r === FRAME_GRID_ROWS - 1
                            || c === 0 || c === FRAME_GRID_COLS - 1);
              _openMask[r][c] = !isOuter;
            }
          }
          if (typeof log === 'function') log('[effect12] skeleton ON (outer border only)', 'ok');
        } else {
          if (_effect12SavedMask) {
            for (let r = 0; r < FRAME_GRID_ROWS; r++) {
              for (let c = 0; c < FRAME_GRID_COLS; c++) {
                _openMask[r][c] = !!(_effect12SavedMask[r] && _effect12SavedMask[r][c]);
              }
            }
            _effect12SavedMask = null;
            if (typeof log === 'function') log('[effect12] skeleton OFF (mask restored)', 'ok');
          }
        }
        _rebuildFrame(_lastFrameAspect);
        // グリッドエディタ UI も更新
        if (typeof window.__refreshFrameGridEditorUI === 'function') {
          window.__refreshFrameGridEditorUI();
        }
      } catch (err) {
        if (typeof log === 'function') log('[effect12] err: ' + err.message, 'err');
      }
    }
    window.__setEffect12 = _setEffect12;
    // 効果12 が ON 中かどうかを他所から参照 (frameSeed ハンドラが使用)
    window.__effect12IsOn = function() { return _effect12SavedMask !== null; };
    // 効果12 ON 中に frameSeed を受信した場合、退避マスクを新 seed の結果で更新する
    window.__effect12UpdateSaved = function(newMask) {
      if (_effect12SavedMask !== null && newMask) {
        _effect12SavedMask = newMask.map((row) => row.slice());
      }
    };
    // ===== 効果13: default 室内 (壁 + 天井 + 関連グリッド) 表示切替 =====
    //   ・OFF (既定): default 室内要素は非表示、Shibuya skydome + fog が可視 (基本状態)
    //   ・ON        : themeRestrict='default' のオブジェクトを表示、Shibuya skydome と Google を非表示
    //                 fog も white 0 (default) に差し替え → 明るい箱状の室内モード
    //   ・Shibuya タイル (効果6) / 街並み content は _themeShibuyaGroup 配下なので同時に隠れる
    window.__setEffect13 = function(on) {
      try {
        const visible = !!on;
        // themeRestrict='default' の全オブジェクト (壁4+壁grid4+天井+天井grid 等) を一括制御
        scene.traverse((obj) => {
          if (obj.userData && obj.userData.themeRestrict === 'default') {
            obj.visible = visible;
          }
        });
        // Shibuya グループ (skydome + content + tiles) 全体を反転
        const shibuyaRoot = scene.getObjectByName('theme-shibuya-root');
        if (shibuyaRoot) shibuyaRoot.visible = !visible;
        // Google グループ (effect 5 でも制御されるが effect 13 ON 中は強制 OFF)
        const googleRoot = scene.getObjectByName('theme-google-root');
        if (googleRoot) {
          if (visible) googleRoot.visible = false;
          else googleRoot.visible = !!(window.__effect && window.__effect[5]);
        }
        // fog を反転 (ON=default white near=100/far=300 緩め / OFF=Shibuya cyan near=20/far=150 標準)
        //   linear Fog に変更済みなので near/far で制御
        if (scene.fog) {
          if (visible) { scene.fog.color.setHex(0xffffff); scene.fog.near = 100; scene.fog.far = 300; }
          else         { scene.fog.color.setHex(0xedf7fc); scene.fog.near = 20;  scene.fog.far = 150; }
        }
        if (typeof log === 'function') log('[effect13] default-room ' + (visible ? 'ON' : 'OFF'), 'ok');
      } catch (err) {
        if (typeof log === 'function') log('[effect13] err: ' + err.message, 'err');
      }
    };
    // 案 GR-B の ON/OFF 切替 (一時要素、OFF で案 GR-A フォールバック)
    window.__setFrameMergeAdjacent = function(on) {
      _frameMergeAdjacent = !!on;
      _rebuildFrame(_lastFrameAspect);
    };
    window.__getFrameMergeAdjacent = function() {
      return _frameMergeAdjacent;
    };
    // 初回: applyCanvasLayout 経由でカメラ距離 + 窓枠を正しくディスプレイサイズへフィット
    //   (以降は resize/fullscreenchange が同じ処理をトリガー)
    applyCanvasLayout();
    // 傾けは削除 (bevel で内側斜面が投影面積を持つため不要)
    // 案 L-1: 光強度を比例縮小、明暗を 1.0 未満に収めて飽和解消
    // 両ライトの基準値 (スライダー 10/10 時の値)。master ローカルスライダーで乗算
    //   スライダー 10 = 最大光度として、十分な明るさを確保するよう上限を引き上げ
    //   (slider 10 で過剰に感じる場合は下げて使用、スライダー 5 で旧 L-1 相当)
    const FRAME_DIR_BASE = 1.0;
    const FRAME_AMB_BASE = 0.4;
    // 初期値は標準スライダー値 6 で起動 (base × 0.6)
    const FRAME_LIGHT_INITIAL = 6;
    const FRAME_FILL_RATIO = 0.5;   // fill light の main 対比強度
    const _frameDir = new THREE.DirectionalLight(0xffffff, FRAME_DIR_BASE * (FRAME_LIGHT_INITIAL / 10));
    _frameDir.position.set(-2, 3, 5);
    _frameDir.target.position.set(0, 0, 0);
    _overlayScene.add(_frameDir);
    _overlayScene.add(_frameDir.target);
    // 案 L-X1: 反対側 (右下前方) からの fill light、main の 50% で TOP/LEFT 内側 jamb を補助照射
    const _frameFill = new THREE.DirectionalLight(0xffffff, FRAME_DIR_BASE * FRAME_FILL_RATIO * (FRAME_LIGHT_INITIAL / 10));
    _frameFill.position.set(2, -3, 5);
    _frameFill.target.position.set(0, 0, 0);
    _overlayScene.add(_frameFill);
    _overlayScene.add(_frameFill.target);
    const _frameAmbient = new THREE.AmbientLight(0xffffff, FRAME_AMB_BASE * (FRAME_LIGHT_INITIAL / 10));
    _overlayScene.add(_frameAmbient);
    // マスターローカル専用: 窓枠光強度 (0〜10)、10 = 最大基準値
    window.__setFrameLightLevel = function(level) {
      const n = Math.max(0, Math.min(10, level | 0));
      const m = n / 10;
      _frameDir.intensity = FRAME_DIR_BASE * m;
      _frameFill.intensity = FRAME_DIR_BASE * FRAME_FILL_RATIO * m;
      _frameAmbient.intensity = FRAME_AMB_BASE * m;
    };
    // メイン描画直後に呼び出すヘルパ。_renderMain および off-axis 分岐から利用。
    //   autoClear を一時 false にして clearDepth → overlay 描画 → 元に戻す
    function _renderWindowFrameOverlay() {
      if (!window.__effect || !window.__effect[7]) return;
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(_overlayScene, _overlayCamera);
      renderer.autoClear = prevAutoClear;
      // 効果8 ON: CSS3DRenderer で iframe を描画 (overlay camera と同期)
      if (window.__effect && window.__effect[8] && _siteCSS3DRenderer && _siteCSS3DScene) {
        try {
          _siteCSS3DRenderer.render(_siteCSS3DScene, _overlayCamera);
        } catch (e) { /* 描画失敗は無視 (iframe クロスオリジン制約等) */ }
      }
    }

    // ===== 試験: スプレー塗装 Emissive + UnrealBloom =====
    //   有効化/無効化の切替フラグ (console から window.__paintBloomEnabled = false で即時無効化)
    //   true: 塗装を HDR 値で出力し、UnrealBloomPass で周囲に halo (発光) を広げる
    //   false: 従来通り gl_FragColor 直書き (単純上書き、発光効果なし)
    //   注: このフラグは _makePaintable (shader 注入) と render ループ (composer 使用) の両方で参照
    window.__paintBloomEnabled = (typeof window.__paintBloomEnabled === 'boolean') ? window.__paintBloomEnabled : false;
    // Composer 遅延生成: three postprocessing スクリプトのロードを待つため
    //   (変数 _bloomComposer / _bloomPass は上部で先行宣言済、ここでは重複宣言しない)
    function _ensureBloomComposer() {
      if (_bloomComposer) return _bloomComposer;
      if (typeof THREE.EffectComposer !== 'function' || typeof THREE.UnrealBloomPass !== 'function' || typeof THREE.RenderPass !== 'function') {
        return null;
      }
      const w = window.innerWidth, h = window.innerHeight;
      _bloomComposer = new THREE.EffectComposer(renderer);
      _bloomComposer.setSize(w, h);
      _bloomComposer.addPass(new THREE.RenderPass(scene, camera));
      _bloomPass = new THREE.UnrealBloomPass(
        new THREE.Vector2(w, h),
        1.4,    // strength
        0.5,    // radius
        0.85    // threshold (0.85 以上の輝度のみ bloom 対象)
      );
      _bloomComposer.addPass(_bloomPass);
      log('[paintBloom] composer initialized (strength=1.4, radius=0.5, threshold=0.85)', 'ok');
      return _bloomComposer;
    }

    window.addEventListener('resize', () => {
      applyCanvasLayout();
    });

    // ライト (床は白でフラットに見せるため、環境光を強めに)
    // space3 環境光: master スライダーで動的に intensity を変更可能。
    //   個別 light タグオブジェクトからの寄与とは別途、全体を底上げする AmbientLight。
    const sceneAmbient = new THREE.AmbientLight(0xffffff, 0.87);
    scene.add(sceneAmbient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(100, 20, 0);

    // ===== 効果14 (昼光照明) 用: HemisphereLight を追加、初期 OFF (intensity=0) =====
    //   ・ON 時: sceneAmbient 強度 0 / hemiLight intensity 0.6 / dirLight 色 #fff5e6, 強度 2.5, 位置 (100,200,100)
    //   ・OFF 時: sceneAmbient 元強度復元 / hemiLight intensity 0 / dirLight 元の色/強度/位置復元
    // 案 A: 地面色を実際の床色 (white) に合わせて影面の反射光を強化、柔らかい影に
    const hemiLight = new THREE.HemisphereLight(0xb1d8ff, 0xffffff, 0.0);
    hemiLight.name = 'hemi-daylight';
    scene.add(hemiLight);
    // 効果14 OFF 時に復元するデフォルト値のスナップショット (生成時に捕捉)
    const _effect14DefaultLight = {
      ambientIntensity: sceneAmbient.intensity,
      dirColor: dirLight.color.clone(),
      dirIntensity: dirLight.intensity,
      dirPos: dirLight.position.clone(),
    };
    window.__setEffect14 = function(on) {
      try {
        if (on) {
          // Hemisphere + 昼光 directional に切替
          sceneAmbient.intensity = 0.0;
          hemiLight.intensity = 0.6;
          dirLight.color.setHex(0xfff5e6);
          dirLight.intensity = 1.15;
          dirLight.position.set(100, 200, -100);   // 原点視点から立方体を見た時、左側 (+X, -Z) から照射
          if (typeof log === 'function') log('[effect14] daylight ON (hemi + warm sun from left)', 'ok');
        } else {
          // 元の照明に復元
          sceneAmbient.intensity = _effect14DefaultLight.ambientIntensity;
          hemiLight.intensity = 0.0;
          dirLight.color.copy(_effect14DefaultLight.dirColor);
          dirLight.intensity = _effect14DefaultLight.dirIntensity;
          dirLight.position.copy(_effect14DefaultLight.dirPos);
          if (typeof log === 'function') log('[effect14] daylight OFF (defaults restored)', 'ok');
        }
      } catch (err) {
        if (typeof log === 'function') log('[effect14] err: ' + err.message, 'err');
      }
    };

    // ========== 効果15: Information Space 360 ==========
    //   ・自分視点の正面にランダム位置で平面スプライトをスポーン、寿命 life s で fade-in/out
    //   ・32 種 procedural CanvasTexture + 最大 30 件の live テクスチャキャッシュ
    //   ・7 種の登場パターン (0=瞬間/1=拡大/2=スライド/3=横展開/4=連続複製/5=段階的/mix=0-5 ランダム)
    //   ・設定値はサーバーから info360Config で受信、全クライアント同期
    //   ・ライブ投稿は siteAction 'info360-post' で受信 (payload = {platform, text, ...})
    //   ・効果 15 ON 時のみ active、OFF で全 sprite クリア
    const _info360 = {
      enabled: false,
      config: { rate: 28, size: 150, speed: 100, limit: 500, life: 5, fade: 1, pattern: 'mix', idle: true, ratio: 70 },
      scene: null, geo: null, mats: [], liveMap: new Map(), liveOrder: [],
      objects: [], credit: 0,
      lastYaw: 0, lastPitch: 0, trail: 0,
      palette: ['#0257CF','#286DB8','#438DC5','#76A8CF','#C72F26','#F93B28','#D95745','#DB8272','#087FAD','#219AC4','#48AFCB','#83C4D5','#B52F63','#D74778','#D66A91','#D99CB2','#BC851B','#D9A52B','#E5C33D','#E5D17D','#267C59','#36996D','#60AF83','#91C4A4','#483A91','#6550B0','#8973C1','#B0A0D3'],
    };
    const _info360Rand = (a, b) => a + Math.random() * (b - a);
    const _info360Pick = (a) => a[Math.floor(Math.random() * a.length)];
    function _info360Texture(i) {
      const c = document.createElement('canvas');
      c.width = 384; c.height = 240;
      const g = c.getContext('2d');
      const kind = i % 8;
      g.fillStyle = ['#ddd','#1010a0','#181818','#eee','#eee','#ddd','#eee','#eee'][kind];
      g.fillRect(0, 0, 384, 240);
      g.font = '15px monospace';
      if (kind === 4) {
        const gr = g.createLinearGradient(0, 0, 0, 240);
        gr.addColorStop(0, '#29167a'); gr.addColorStop(.6, '#d35a9c'); gr.addColorStop(1, '#151132');
        g.fillStyle = gr; g.fillRect(0, 0, 384, 240);
        g.fillStyle = '#ffb66c';
        g.beginPath(); g.arc(192, 145, 53, Math.PI, 0); g.fill();
      } else if (kind === 5) {
        g.fillStyle = '#8cb5e9'; g.fillRect(0, 0, 384, 240);
        for (let j = 0; j < 22; j++) { g.fillStyle = '#ffffff66'; g.beginPath(); g.ellipse(_info360Rand(0, 384), _info360Rand(0, 240), _info360Rand(20, 65), _info360Rand(8, 24), 0, 0, 7); g.fill(); }
      } else if (kind === 6) {
        g.fillStyle = '#111'; g.font = 'bold 29px monospace';
        for (let j = 0; j < 6; j++) g.fillText(_info360Pick(['Message','Active','Where are you?','Is it real?']), 12, 35 + j * 34);
      } else {
        g.fillStyle = kind === 1 ? '#eee' : kind === 2 ? '#aaa' : '#222';
        for (let j = 0; j < 9; j++) g.fillText(_info360Pick(['System information','Memory address 0x'+Math.floor(_info360Rand(1000,99999)),'Loading...','File not found','Network / Active','Please wait.','Process completed']), 12, 53 + j * 18);
      }
      if (kind !== 6) {
        g.fillStyle = kind === 2 ? '#333' : '#262d90';
        g.fillRect(3, 3, 378, 25);
        g.fillStyle = 'white'; g.font = 'bold 15px monospace';
        g.fillText(_info360Pick(['Message','System','Explorer','Information','Window']), 9, 21);
        g.fillStyle = '#ddd'; g.fillRect(355, 6, 21, 19);
        g.fillStyle = '#111'; g.fillText('x', 360, 21);
        g.strokeStyle = '#888'; g.strokeRect(1, 1, 382, 238);
      }
      const t = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    }
    // ===== 抽象アートワーク (10 種類) — _info360Social の media 部分 or 独立テクスチャに使用 =====
    //   原作 InformationSpace360-Live.html の art() を移植
    //   g.save / translate / scale で指定矩形にスケール描画 (clip 内)
    function _info360Art(g, x, y, w, h, i) {
      g.save(); g.translate(x, y); g.scale(w / 384, h / 240);
      g.beginPath(); g.rect(0, 0, 384, 240); g.clip();
      const P = _info360.palette;
      const R = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      const C = (x, y, r, c) => { g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
      const Poly = (pts, c) => {
        g.fillStyle = c; g.beginPath();
        pts.forEach(([x, y], j) => j ? g.lineTo(x, y) : g.moveTo(x, y));
        g.closePath(); g.fill();
      };
      switch (i % 10) {
        case 0: {
          const gr = g.createLinearGradient(0, 0, 0, 240);
          gr.addColorStop(0, '#483A91'); gr.addColorStop(1, '#D95745');
          R(0, 0, 384, 240, gr);
          C(245, 151, 48, '#E5C33D');
          R(0, 170, 384, 70, '#483A91');
          for (let j = 0; j < 6; j++) R(215 - j * 12, 180 + j * 10, 60 + j * 24, 2, '#D66A91');
          break;
        }
        case 1: {
          const gr = g.createLinearGradient(0, 0, 0, 240);
          gr.addColorStop(0, '#0257CF'); gr.addColorStop(1, '#76A8CF');
          R(0, 0, 384, 240, gr);
          for (let j = 0; j < 22; j++) {
            g.fillStyle = '#ffffff66'; g.beginPath();
            g.ellipse(_info360Rand(0, 384), _info360Rand(0, 240), _info360Rand(20, 65), _info360Rand(8, 24), 0, 0, 7);
            g.fill();
          }
          break;
        }
        case 2:
          R(0, 0, 384, 240, '#D66A91'); C(292, 58, 32, '#E5C33D');
          Poly([[0, 191], [96, 54], [185, 184], [255, 93], [384, 181], [384, 240], [0, 240]], '#6550B0');
          Poly([[0, 211], [65, 161], [141, 195], [233, 154], [384, 203], [384, 240], [0, 240]], '#0257CF');
          break;
        case 3:
          R(0, 0, 384, 240, '#83C4D5'); R(0, 91, 384, 149, '#0257CF');
          for (let j = 0; j < 9; j++) {
            g.beginPath(); g.moveTo(0, 100 + j * 18);
            g.quadraticCurveTo(95, 78 + j * 18, 192, 100 + j * 18);
            g.quadraticCurveTo(290, 122 + j * 18, 384, 100 + j * 18);
            g.strokeStyle = '#76A8CF'; g.stroke();
          }
          Poly([[0, 210], [90, 184], [172, 204], [280, 190], [384, 180], [384, 240], [0, 240]], '#E5C33D');
          break;
        case 4:
          R(0, 0, 384, 240, '#E5C33D'); C(300, 60, 39, '#F93B28');
          for (let j = 0; j < 12; j++) {
            const y2 = _info360Rand(55, 170);
            R(j * 34, y2, 30, 240 - y2, j % 2 ? '#0257CF' : '#483A91');
            for (let k = y2 + 12; k < 240; k += 20) R(j * 34 + 6, k, 18, 3, '#76A8CF');
          }
          break;
        case 5:
          R(0, 0, 384, 240, '#83C4D5'); R(0, 190, 384, 50, '#438DC5');
          Poly([[83, 52], [228, 18], [310, 64], [162, 102]], '#DB8272');
          Poly([[83, 52], [162, 102], [162, 218], [83, 166]], '#C72F26');
          Poly([[162, 102], [310, 64], [310, 180], [162, 218]], '#F93B28');
          for (let j = 0; j < 4; j++) for (let k = 0; k < 3; k++) R(176 + j * 31, 113 - j * 8 + k * 30, 20, 18, '#286DB8');
          break;
        case 6:
          R(0, 0, 384, 240, '#D9A52B'); R(137, 25, 101, 105, '#F93B28');
          Poly([[149, 130], [251, 130], [278, 153], [170, 153]], '#DB8272');
          R(170, 153, 108, 12, '#C72F26');
          R(170, 165, 8, 48, '#483A91'); R(268, 165, 8, 48, '#483A91');
          break;
        case 7:
          R(0, 0, 384, 240, '#D66A91'); R(102, 42, 180, 151, '#286DB8');
          R(113, 53, 158, 129, '#29303B'); R(125, 66, 134, 101, '#76A8CF');
          C(208, 104, 21, '#E5C33D');
          Poly([[125, 151], [165, 91], [207, 151], [232, 120], [259, 151], [259, 167], [125, 167]], '#6550B0');
          R(179, 193, 26, 17, '#286DB8'); R(152, 210, 80, 8, '#286DB8');
          break;
        case 8:
          R(0, 0, 384, 240, '#438DC5');
          for (let j = 0; j < 5; j++) {
            g.save(); g.translate(192, 150); g.rotate((j - 2) * 0.45);
            g.fillStyle = j % 2 ? '#36996D' : '#60AF83';
            g.beginPath(); g.ellipse(0, -65, 18, 49, 0, 0, 7); g.fill();
            g.restore();
          }
          Poly([[146, 149], [238, 149], [225, 207], [159, 207]], '#F93B28');
          break;
        default:
          R(0, 0, 384, 240, '#483A91'); C(194, 112, 78, '#D74778');
          g.strokeStyle = '#D9A52B'; g.lineWidth = 9;
          g.beginPath(); g.ellipse(194, 115, 143, 25, -0.31, 0, 7); g.stroke();
      }
      g.restore();
    }
    // ===== SNS 投稿風テクスチャ (12 フォーマット × 8 インスタンス = 96 枚) =====
    //   原作 InformationSpace360-Live.html の social() を移植
    //   formats: [platform, type, width, height, mediaFlag] mediaFlag: 0=なし, 1=静止, 2=動画
    const _info360Formats = [
      ['IG', 'PHOTO',    384, 490, 1],
      ['IG', 'CAROUSEL', 384, 500, 1],
      ['IG', 'VIDEO',    384, 490, 2],
      ['YT', 'COMMENT',  512, 112, 0],
      ['YT', 'LONG',     512, 145, 0],
      ['YT', 'VIDEO',    384, 300, 2],
      ['YT', 'POST',     384, 365, 1],
      ['X',  'TEXT',     512, 130, 0],
      ['X',  'PHOTO',    512, 360, 1],
      ['X',  'MULTI',    512, 360, 1],
      ['X',  'VIDEO',    512, 360, 2],
      ['AD', 'BANNER',   384, 190, 1],
    ];
    function _info360Social(f, i) {
      const [p, n, w, h, m] = f;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      const P = _info360.palette;
      const R = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
      const txt = (v, x, y, size, col, bold, maxW) => {
        g.font = (bold ? 'bold ' : '') + (size || 15) + 'px sans-serif';
        g.fillStyle = col || '#18212a';
        g.fillText(v, x, y, maxW != null ? maxW : (w - x - 8));
      };
      const circle = (x, y, r, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
      R(0, 0, w, h, '#fff');
      const x = (p === 'X' || p === 'YT') ? 55 : 10;
      const body = _info360Pick(['ある日の風景。','情報の断片を観測する。','色彩と空間の記録。','この映像の世界観が好き。','A new dimension.']);
      function media(x, y, w, h) {
        _info360Art(g, x, y, w, h, i);
        if (m === 2) {
          circle(x + w / 2, y + h / 2, 22, '#161820bb');
          g.fillStyle = 'white'; g.beginPath();
          g.moveTo(x + w / 2 - 7, y + h / 2 - 11);
          g.lineTo(x + w / 2 + 12, y + h / 2);
          g.lineTo(x + w / 2 - 7, y + h / 2 + 11); g.fill();
          R(x + w - 48, y + h - 25, 43, 20, '#161820');
          txt('0:36', x + w - 43, y + h - 10, 13, 'white');
        }
      }
      if (p === 'AD') {
        media(190, 0, 194, h);
        txt('ADVERTISEMENT', 12, 22, 11);
        txt('DIGITAL', 12, 70, 29, '#0257CF', true);
        txt('WORLD',   12, 104, 29, '#F93B28', true);
        R(12, 130, 150, 32, '#0257CF');
        txt('EXPLORE MORE', 20, 151, 14, 'white');
      } else if (p === 'IG') {
        circle(24, 24, 15, _info360Pick(P));
        txt('archive_' + i, 46, 22, 16, '#18212a', true);
        txt('Digital Space', 46, 39, 12);
        txt('•••', w - 36, 24);
        media(0, 49, w, h - 145);
        if (n === 'CAROUSEL') for (let j = 0; j < 4; j++) circle(w / 2 - 12 + j * 8, h - 88, 3, j ? '#aaa' : '#0257CF');
        txt('♡   ◯   ↗                          ♧', 12, h - 63, 24);
        txt('いいね！ ' + (284 + i) + '件', 12, h - 36, 15, '#18212a', true);
        txt(body, 12, h - 14, 15);
      } else if (p === 'YT' && n === 'VIDEO') {
        media(0, 0, w, 216);
        circle(23, 242, 16, _info360Pick(P));
        txt('Digital Landscape / ' + i, 48, 239, 17, '#18212a', true);
        txt('Visual Laboratory · 12万回視聴', 48, 260, 13, '#536471');
      } else {
        circle(25, 27, 18, _info360Pick(P));
        txt(p === 'X' ? 'Spatial Archive  @archive_' + i : '@observer_' + i, x, 24, 15, '#18212a', true);
        txt('•••', w - 35, 22);
        txt(body, x, 49, 17);
        if (n === 'LONG') txt('何度見ても新しい発見がある。', x, 73, 16);
        if (m) {
          if (n === 'MULTI') {
            const mw = (w - x - 12) / 2, mh = (h - 106) / 2;
            for (let j = 0; j < 4; j++) _info360Art(g, x + j % 2 * (mw + 2), 66 + Math.floor(j / 2) * (mh + 2), mw, mh, i + j);
          } else media(x, 66, w - x - 10, h - 105);
        }
        txt(p === 'X' ? '◯ 12       ⇄ 181       ♡ 842       ▥ 6.5万       ♧' : '♧ 57       ♧       返信', x, h - 13, 16, '#536471');
      }
      const t = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    }
    function _info360LiveTexture(d) {
      // ライブ投稿テクスチャ: platform/text/handle/likes/replies/reposts を反映した投稿風 canvas
      const c = document.createElement('canvas');
      const g = c.getContext('2d');
      c.width = 512;
      const ig = d.platform === 'IG', yt = d.platform === 'YT';
      const has = d.media && d.media !== 'none';
      const x = ig ? 16 : 70;
      const w = 512 - x - 16;
      g.font = '20px sans-serif';
      // text wrap
      const lines = [];
      let line = '';
      const txtStr = String(d.text || '');
      for (const ch of Array.from(txtStr)) {
        if (ch === '\n') { lines.push(line); line = ''; continue; }
        if (g.measureText(line + ch).width > w && line) { lines.push(line); line = ch; }
        else line += ch;
      }
      if (line || !lines.length) lines.push(line);
      const maxL = 12;
      if (lines.length > maxL) { lines.length = maxL; lines[maxL - 1] = Array.from(lines[maxL - 1]).slice(0, -2).join('') + '…'; }
      const mediaH = has ? (ig ? 300 : 220) : 0;
      const bodyH = lines.length * 27;
      c.height = 90 + bodyH + mediaH + (has ? 12 : 0) + 42;
      g.fillStyle = '#fff'; g.fillRect(0, 0, 512, c.height);
      g.fillStyle = _info360Pick(_info360.palette);
      g.beginPath(); g.arc(34, 34, 22, 0, Math.PI * 2); g.fill();
      g.font = 'bold 20px sans-serif'; g.fillStyle = '#18212a'; g.fillText(String(d.name || 'Observer'), 70, 29, 390);
      g.font = '15px sans-serif'; g.fillStyle = '#536471';
      g.fillText(String(d.handle || (yt ? 'YouTube · 今' : ig ? 'Instagram · 今' : 'X · 今')), 70, 51, 390);
      g.font = '16px sans-serif'; g.fillStyle = '#18212a'; g.fillText('•••', 475, 28);
      let y = 79;
      if (ig && has) {
        g.fillStyle = _info360Pick(_info360.palette); g.fillRect(0, y, 512, mediaH);
        y += mediaH + 12;
      }
      g.font = '20px sans-serif'; g.fillStyle = '#18212a';
      for (const l of lines) { g.fillText(l, x, y + 20, 512 - x - 12); y += 27; }
      if (!ig && has) {
        g.fillStyle = _info360Pick(_info360.palette); g.fillRect(x, y, w, mediaH);
        y += mediaH + 12;
      }
      g.font = '18px sans-serif'; g.fillStyle = '#536471';
      const footer = ig ? ('♡ ' + d.likes + '     ◯ ' + d.replies + '     ↗      ♧')
                    : yt ? ('♡ ' + d.likes + '      返信 ' + d.replies)
                    : ('◯ ' + d.replies + '      ⇄ ' + d.reposts + '      ♡ ' + d.likes + '      ♧');
      g.fillText(footer, x, y + 26);
      const t = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    }
    function _info360Init() {
      if (_info360.scene) return;
      _info360.scene = new THREE.Group();
      _info360.scene.name = 'info360-root';
      _info360.scene.visible = false;
      scene.add(_info360.scene);
      _info360.geo = new THREE.PlaneGeometry(1, 1);
      // 基本テクスチャ (システムメッセージ風) × 32 枚
      for (let i = 0; i < 32; i++) {
        const t = _info360Texture(i);
        _info360.mats.push(new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, transparent: true, depthWrite: false }));
      }
      // SNS 投稿風テクスチャ 12 フォーマット × 8 インスタンス = 96 枚
      for (let j = 0; j < _info360Formats.length; j++) {
        for (let i = 0; i < 8; i++) {
          const t = _info360Social(_info360Formats[j], j * 8 + i);
          _info360.mats.push(new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, transparent: true, depthWrite: false }));
        }
      }
      if (typeof log === 'function') log('[info360] initialized (' + _info360.mats.length + ' textures: 32 basic + 96 social)', 'ok');
    }
    function _info360Spawn(now, forcedMat) {
      if (!_info360.enabled) return;
      const cfg = _info360.config;
      // カメラ正面の frustum 内ランダム位置に平面を作成 (depth 7〜75m)
      const aspect = camera.aspect || (window.innerWidth / window.innerHeight);
      const halfY = THREE.MathUtils.degToRad((camera.fov || 75) / 2);
      const halfX = Math.atan(Math.tan(halfY) * aspect);
      const dir = new THREE.Vector3(
        _info360Rand(-1, 1) * Math.tan(halfX) * 0.96,
        _info360Rand(-1, 1) * Math.tan(halfY) * 0.96,
        -1
      ).normalize().applyQuaternion(camera.quaternion);
      const depth = _info360Rand(7, 75);
      const target = dir.multiplyScalar(depth).add(camera.position);
      const s = _info360Rand(0.55, 3.4) * depth / 25 * (cfg.size / 100);
      const mode = (cfg.pattern === 'mix') ? Math.floor(_info360Rand(0, 6)) : (+cfg.pattern);
      const count = forcedMat ? 1 : (mode === 4 ? 4 : 1);
      for (let j = 0; j < count; j++) {
        let mat;
        if (forcedMat) {
          mat = forcedMat.clone();
        } else if (_info360.liveMap.size > 0 && Math.random() < (cfg.ratio / 100)) {
          const keys = Array.from(_info360.liveMap.keys());
          const rndKey = keys[Math.floor(Math.random() * keys.length)];
          mat = _info360.liveMap.get(rndKey).mat.clone();
        } else {
          mat = _info360Pick(_info360.mats).clone();
        }
        const mesh = new THREE.Mesh(_info360.geo, mat);
        const end = target.clone().add(new THREE.Vector3(j * s * 0.18, -j * s * 0.13, j * 0.08));
        mesh.position.copy(end);
        mesh.lookAt(camera.position);
        const offset = new THREE.Vector3(_info360Rand(-4, 4), _info360Rand(-3, 3), _info360Rand(-2, 2));
        mesh.visible = false;
        _info360.scene.add(mesh);
        _info360.objects.push({ mesh, end, offset, s, mode, born: now + j * 0.11, duration: _info360Rand(0.35, 1.1) });
      }
    }
    function _info360Remove(o) {
      try { _info360.scene.remove(o.mesh); o.mesh.material.dispose(); } catch (_) {}
    }
    function _info360Trim() {
      while (_info360.objects.length > _info360.config.limit) { _info360Remove(_info360.objects.shift()); }
    }
    function _info360ClearAll() {
      for (const o of _info360.objects) _info360Remove(o);
      _info360.objects = [];
      _info360.credit = 0; _info360.trail = 0;
    }
    function _info360Tick(dt) {
      if (!_info360.enabled) return;
      const now = performance.now() / 1000;
      const cfg = _info360.config;
      // カメラの yaw/pitch から trail (直前の回転量) を算出
      const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
      const motion = Math.hypot(euler.y - _info360.lastYaw, euler.x - _info360.lastPitch);
      _info360.lastYaw = euler.y; _info360.lastPitch = euler.x;
      if (motion > 0.0001) _info360.trail = 0.23;
      else _info360.trail = Math.max(0, _info360.trail - dt);
      // Spawn (trail > 0 または idle モード)
      if (_info360.trail > 0 || cfg.idle) {
        _info360.credit += dt * cfg.rate;
        while (_info360.credit >= 1) { _info360Spawn(now); _info360.credit--; }
      }
      _info360Trim();
      // 寿命到来で削除
      const life = Math.max(1, Math.min(60, cfg.life));
      const fade = Math.min(life, Math.max(0.1, cfg.fade));
      for (let i = _info360.objects.length - 1; i >= 0; i--) {
        const o = _info360.objects[i];
        if (now - o.born >= life) { _info360Remove(o); _info360.objects.splice(i, 1); }
      }
      // 各オブジェクトのアニメ + fade 更新
      for (const o of _info360.objects) {
        o.mesh.material.opacity = THREE.MathUtils.clamp((life - (now - o.born)) / fade, 0, 1);
        let p = (now - o.born) / o.duration * (cfg.speed / 100);
        o.mesh.visible = p >= 0;
        if (p < 0) continue;
        p = Math.min(1, p);
        const easeOut = 1 - Math.pow(1 - p, 3);
        let sx = 1, sy = 1;
        o.mesh.position.copy(o.end);
        if (o.mode === 1) sx = sy = 0.04 + 0.96 * easeOut;
        if (o.mode === 2) o.mesh.position.addScaledVector(o.offset, 1 - easeOut);
        if (o.mode === 3) { sx = 0.02 + 0.98 * easeOut; sy = 0.25 + 0.75 * Math.min(1, p * 2); }
        if (o.mode === 4) sx = sy = 0.2 + 0.8 * easeOut;
        if (o.mode === 5) sx = sy = p < 0.3 ? 0.18 : p < 0.6 ? 0.55 : 1;
        const img = o.mesh.material.map && o.mesh.material.map.image;
        const aspect = img ? (img.height / img.width) : 1;
        o.mesh.scale.set(o.s * sx, o.s * aspect * sy, 1);
      }
    }
    function _info360SetEngaged(on) {
      _info360.enabled = !!on;
      if (_info360.enabled) {
        _info360Init();
        _info360.scene.visible = true;
        if (typeof log === 'function') log('[info360] engaged ON (objects=' + _info360.objects.length + ')', 'ok');
      } else {
        if (_info360.scene) _info360.scene.visible = false;
        _info360ClearAll();
        if (typeof log === 'function') log('[info360] engaged OFF, cleared', 'ok');
      }
    }
    function _info360OnConfig(cfg) {
      if (!cfg || typeof cfg !== 'object') return;
      for (const k of ['rate','size','speed','limit','life','fade','ratio']) {
        if (typeof cfg[k] === 'number') _info360.config[k] = cfg[k];
      }
      if (typeof cfg.pattern === 'string') _info360.config.pattern = cfg.pattern;
      if (typeof cfg.idle === 'boolean') _info360.config.idle = cfg.idle;
    }
    function _info360OnPost(payload) {
      // payload = {platform, id, text, media, name, handle, likes, replies, reposts}
      if (!payload || typeof payload !== 'object') return;
      if (!_info360.enabled) return;
      const platform = String(payload.platform || '').toUpperCase().slice(0, 3);
      const id = String(payload.id || payload.postId || (Date.now() + '-' + Math.random())).slice(0, 128);
      const key = platform + ':' + id;
      if (_info360.liveMap.has(key)) return;   // dedup
      const normalized = {
        platform: ['X','YT','IG'].includes(platform) ? platform : 'X',
        text: String(payload.text || '').slice(0, 10000),
        media: String(payload.media || 'none'),
        name: String(payload.name || payload.author || 'Observer').slice(0, 60),
        handle: String(payload.handle || '').slice(0, 60),
        likes: String(payload.likes || 0).slice(0, 12),
        replies: String(payload.replies || 0).slice(0, 12),
        reposts: String(payload.reposts || 0).slice(0, 12),
      };
      const mat = new THREE.MeshBasicMaterial({
        map: _info360LiveTexture(normalized),
        side: THREE.DoubleSide, transparent: true, depthWrite: false
      });
      _info360.liveMap.set(key, { mat });
      _info360.liveOrder.push(key);
      // 30 件超で古いから削除
      while (_info360.liveOrder.length > 30) {
        const oldKey = _info360.liveOrder.shift();
        const old = _info360.liveMap.get(oldKey);
        if (old && old.mat) { try { old.mat.map.dispose(); old.mat.dispose(); } catch (_) {} }
        _info360.liveMap.delete(oldKey);
      }
      // 即時 spawn (強制的に新規マテリアルで表示)
      _info360Spawn(performance.now() / 1000, mat);
      if (typeof log === 'function') log('[info360] live post ' + key + ' (cache=' + _info360.liveMap.size + ')', 'ok');
    }
    window.__setEffect15 = _info360SetEngaged;
    window.__info360OnConfig = _info360OnConfig;
    window.__info360OnPost = _info360OnPost;
    window.__info360Tick = _info360Tick;

    // ===== 原点中心 ポイントライト =====
    //   位置 (0, 2, 0) から全方向に放射、距離減衰で半径 10m 程度の光斑に
    const POINT_POS = new THREE.Vector3(0, 2, 0);
    const point = new THREE.PointLight(0xffffee, 0.0, 20, 1.0);
    point.position.copy(POINT_POS);
    point.castShadow = false;
    scene.add(point);

    // ===== グリッド用照明応答 ShaderMaterial 共有 uniform =====
    //   LineBasicMaterial は非応答のため、ambient / dir / spot 強度に合わせて暗化しない。
    //   独自 shader で local normal + spot cone 計算を行う。
    const _gridLightUni = {
      uAmbient:         { value: 0 },
      uDirIntensity:    { value: 0.34 },
      uDirDir:          { value: new THREE.Vector3(1, 0, 0) },
      uPointPos:        { value: new THREE.Vector3().copy(POINT_POS) },
      uPointIntensity:  { value: 0.43 },
      uPointRange:      { value: 20.0 },
      uPointColor:      { value: new THREE.Color(0xffffee) },
      // 床ペイント RT 参照: 床グリッドだけがこれを使って塗装部分を透過させる (= グリッドが塗りの下)
      uFloorPaint:      { value: null },
      uFieldHalf:       { value: 100.0 },   // = FIELD_HALF、_makePaintable(floor) 後に更新
    };
    _gridLightUni.uDirDir.value.copy(dirLight.position).normalize();
    // 線の色 + 面の local normal を受け取り、照明応答 shader を返す
    function _makeGridLightMaterial(colorHex, normalLocal, useFloorPaintMask, fadeMode) {
      // fadeMode: 'camera' (default) - カメラ XZ 距離ベース (歩くと視界が追従)
      //           'origin'           - world 原点 (0,0,0) からの XZ 距離ベース (原点→床端で緩やかにフェード)
      const defines = useFloorPaintMask ? { USE_FLOOR_PAINT_MASK: 1 } : {};
      if (fadeMode === 'origin') defines.FADE_MODE_ORIGIN = 1;
      const uniforms = {
        uAmbient:        _gridLightUni.uAmbient,
        uDirIntensity:   _gridLightUni.uDirIntensity,
        uDirDir:         _gridLightUni.uDirDir,
        uPointPos:       _gridLightUni.uPointPos,
        uPointIntensity: _gridLightUni.uPointIntensity,
        uPointRange:     _gridLightUni.uPointRange,
        uPointColor:     _gridLightUni.uPointColor,
        uColor:          { value: new THREE.Color(colorHex) },
        uNormalLocal:    { value: new THREE.Vector3().copy(normalLocal) },
      };
      if (useFloorPaintMask) {
        uniforms.uFloorPaint = _gridLightUni.uFloorPaint;
        uniforms.uFieldHalf  = _gridLightUni.uFieldHalf;
      }
      // カメラ XZ 距離ベースのフェード (案 F-2)
      //   FADE_START (m) から減衰開始、FADE_END (m) で完全透明
      //   cameraPosition は Three.js の ShaderMaterial が自動供給
      uniforms.uFadeStart = { value: 10.0 };
      uniforms.uFadeEnd   = { value: 60.0 };
      return new THREE.ShaderMaterial({
        defines,
        uniforms,
        // fade で透明化するので常に blending 有効化
        transparent: true,
        vertexShader: `
          uniform vec3 uNormalLocal;
          varying vec3 vNormalWorld;
          varying vec3 vWorldPos;
          void main() {
            vNormalWorld = normalize((modelMatrix * vec4(uNormalLocal, 0.0)).xyz);
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          precision mediump float;
          uniform float uAmbient;
          uniform float uDirIntensity;
          uniform vec3  uDirDir;
          uniform vec3  uPointPos;
          uniform float uPointIntensity;
          uniform float uPointRange;
          uniform vec3  uPointColor;
          uniform vec3  uColor;
          uniform float uFadeStart;
          uniform float uFadeEnd;
          #ifdef USE_FLOOR_PAINT_MASK
            uniform sampler2D uFloorPaint;
            uniform float     uFieldHalf;
          #endif
          varying vec3  vNormalWorld;
          varying vec3  vWorldPos;
          void main() {
            float diffDir = max(0.0, dot(vNormalWorld, uDirDir));
            vec3 col = uColor * clamp(uAmbient + diffDir * uDirIntensity, 0.0, 2.0);
            vec3 toLight = uPointPos - vWorldPos;
            float dist = length(toLight);
            vec3 toLightN = toLight / max(dist, 1e-4);
            float diffPt = max(0.0, dot(vNormalWorld, toLightN));
            float falloff = max(0.0, 1.0 - dist / uPointRange);
            float ptContrib = diffPt * falloff * uPointIntensity;
            col += uPointColor * ptContrib;
            float alpha = 1.0;
            // フェード: 'camera' (カメラ XZ 距離) または 'origin' (world 原点 XZ 距離)
            #ifdef FADE_MODE_ORIGIN
              float rRef = length(vWorldPos.xz);
              // 線形補間: 原点から床端まで alpha を等速で減少
              float fade = 1.0 - clamp((rRef - uFadeStart) / max(uFadeEnd - uFadeStart, 1e-4), 0.0, 1.0);
            #else
              float rRef = length(vWorldPos.xz - cameraPosition.xz);
              // カメラモードは従来の smoothstep (壁/天井 grid が自然に見えるよう維持)
              float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, rRef);
            #endif
            alpha *= fade;
            #ifdef USE_FLOOR_PAINT_MASK
              vec2 fuv = (vWorldPos.xz + vec2(uFieldHalf)) / (uFieldHalf * 2.0);
              float pA = texture2D(uFloorPaint, fuv).a;
              // 塗装された所ではグリッドの alpha を 0 に (= 下層扱い、塗りが上に見える)
              alpha *= (1.0 - pA);
            #endif
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });
    }
    // シャドウ初期は無効化。master 検証タブ 効果3 のトグルで ON/OFF 切替。
    dirLight.castShadow = false;
    scene.add(dirLight);
    renderer.shadowMap.enabled = false;

    // ========== 床: 60m × 60m at origin (白) ==========
    // 一時的に 200m × 200m 化 (壁・天井も合わせて拡張)
    const FIELD_SIZE = 200;
    const FIELD_HALF = FIELD_SIZE / 2;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(FIELD_SIZE, FIELD_SIZE),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,      // 床: white
        roughness: 1.0,
        metalness: 0.0,
        side: THREE.DoubleSide,
        transparent: true,    // STYLE タブ opacity 制御用
        opacity: 1.0,
        // fog: true はデフォルト有効 — 遠方は scene.fog の白に自動フェード
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, 0);
    floor.name = 'floor';
    floor.receiveShadow = true;   // effect4 shadow 対応
    scene.add(floor);
    // STYLE タブ (snap-panel) から送られる styleConfig を反映
    window.__setFloorOpacity = function(v) {
      const opacity = Math.max(0, Math.min(1, Number(v)));
      floor.material.opacity = opacity;
      floor.material.depthWrite = (opacity >= 0.999);  // 不透明時のみ depthWrite
      floor.material.needsUpdate = true;
      if (typeof log === 'function') log('[style] floor opacity = ' + opacity.toFixed(2), 'ok');
    };

    // ===== 床面グリッド (Plan B: scene.fog ベースのカメラ距離フェード) =====
    //   ・scene.fog (linear Fog, near=20, far=150) で遠方が fog 色に溶け込む
    //   ・opacity 0.25 で柔らかい見た目、depthWrite=false で alpha ブレンド優先
    //   ・細線 (1m / 10cm) は GridHelper + LineBasicMaterial (fog: true デフォルト)
    //   ・太線 (10m / 原点クロス) は PlaneGeometry + MeshBasicMaterial (fog: true デフォルト)
    //   ・4 層とも同一の fog でフェード → 一貫した遠近感
    //   ・Y 位置は層ごとに微妙にずらして Z-fighting 回避

    // 層 1: 10cm サブグリッド (薄灰 0.5px 相当、2000 分割)
    const subGrid = new THREE.GridHelper(FIELD_SIZE, FIELD_SIZE * 10, 0xdddddd, 0xdddddd);
    subGrid.material.transparent = true;
    subGrid.material.opacity = 0.5;
    subGrid.material.depthWrite = false;
    subGrid.position.set(0, 0.012, 0);
    scene.add(subGrid);

    // 層 2: 1m グリッド (中灰、1px)
    const grid = new THREE.GridHelper(FIELD_SIZE, FIELD_SIZE, 0x999999, 0x999999);
    grid.material.transparent = true;
    grid.material.opacity = 0.5;
    grid.material.depthWrite = false;
    grid.position.set(0, 0.015, 0);
    scene.add(grid);

    // 層 3: 10m グリッド (濃灰 3px 相当 = 1cm 幅の帯、MeshBasicMaterial で fog 対応)
    //   原点を通る線 (x=0, z=0) は層 4 の原点クロスに任せるため除外
    const majorGrid = new THREE.Group();
    majorGrid.name = 'floor-grid-10m';
    const THICK10 = 0.01;
    const majorMat = new THREE.MeshBasicMaterial({
      color: 0x555555,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    for (let i = 10; i <= FIELD_HALF; i += 10) {
      for (const sign of [1, -1]) {
        const zBand = new THREE.Mesh(new THREE.PlaneGeometry(FIELD_SIZE, THICK10), majorMat);
        zBand.rotation.x = -Math.PI / 2;
        zBand.position.set(0, 0.016, sign * i);
        majorGrid.add(zBand);
        const xBand = new THREE.Mesh(new THREE.PlaneGeometry(THICK10, FIELD_SIZE), majorMat);
        xBand.rotation.x = -Math.PI / 2;
        xBand.position.set(sign * i, 0.016, 0);
        majorGrid.add(xBand);
      }
    }
    scene.add(majorGrid);

    // 層 4: 原点クロス (黒 5px 相当 = 1.5cm 幅の帯、X 軸 + Z 軸、MeshBasicMaterial で fog 対応)
    const originCross = new THREE.Group();
    originCross.name = 'floor-origin-cross';
    const THICK_ORIGIN = 0.015;
    const originMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    const xAxisBand = new THREE.Mesh(new THREE.PlaneGeometry(FIELD_SIZE, THICK_ORIGIN), originMat);
    xAxisBand.rotation.x = -Math.PI / 2;
    xAxisBand.position.set(0, 0.018, 0);
    originCross.add(xAxisBand);
    const zAxisBand = new THREE.Mesh(new THREE.PlaneGeometry(THICK_ORIGIN, FIELD_SIZE), originMat);
    zAxisBand.rotation.x = -Math.PI / 2;
    zAxisBand.position.set(0, 0.018, 0);
    originCross.add(zAxisBand);
    scene.add(originCross);
    const monoGrid = grid;             // 参照互換 (dummy)
    const monoMajorGrid = majorGrid;   // 参照互換 (dummy)

    // ===== 固定立方体 (XZ 3m × 3m、高さアニメ 1m↔6m、中心 XZ = (6.5, 5.5)、床面接地) =====
    //   ・XZ 一辺は固定 3m、高さ h は 1m〜6m を sin イージングで周期 4s (拡大 2s / 縮小 2s)
    //   ・cubeMesh: BoxGeometry(3,3,3) を scale.y で伸縮 (外周エッジも child として自動追従)
    //   ・内部 1m グリッド線は毎フレーム world 座標で再生成 (高さが変わっても正しい 1m 間隔を維持)
    //   ・常時表示 (themeRestrict なし、効果に関係なく表示)
    const CUBE_SIZE = 3;        // XZ 一辺 + 高さの base (m)
    const CUBE_CX = 6.5;
    const CUBE_CZ = 5.5;
    const CUBE_H_MIN = 1;
    const CUBE_H_MAX = 6;
    const CUBE_HALF_PERIOD = 2;   // 拡大 2s + 縮小 2s = 全周期 4s
    let _fixedCubeMesh = null;
    (function _buildFixedCube() {
      const cubeGeom = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
      const cubeMat  = new THREE.MeshStandardMaterial({
        color: 0xffffff, roughness: 0.6, metalness: 0.0,
      });
      const cubeMesh = new THREE.Mesh(cubeGeom, cubeMat);
      cubeMesh.name = 'fixed-cube-6.5-5.5';
      cubeMesh.position.set(CUBE_CX, CUBE_SIZE / 2, CUBE_CZ);
      cubeMesh.receiveShadow = true;
      cubeMesh.castShadow = true;
      scene.add(cubeMesh);
      _fixedCubeMesh = cubeMesh;
      cubeMesh.visible = false;   // 効果16 で表示 (default は非表示)
      // 外周 border のみ: yellow 1px、EdgesGeometry (12 本、scale.y で自動伸縮)
      //   以前の内部 1m グリッドは廃止 (ユーザー指定: border のみ)
      const cubeEdges = new THREE.EdgesGeometry(cubeGeom, 1);
      const cubeEdgeLines = new THREE.LineSegments(
        cubeEdges,
        new THREE.LineBasicMaterial({ color: 0xffff00 })   // yellow 1px
      );
      cubeEdgeLines.name = 'fixed-cube-border';
      cubeMesh.add(cubeEdgeLines);
      if (typeof log === 'function') {
        log('[fixed-cube] 3x3 base @(' + CUBE_CX + ',0,' + CUBE_CZ + '), h anim 1-6m / 4s, yellow border', 'ok');
      }
    })();
    // ===== BandWave (Claude参照/BandWave) インライン化 =====
    //   立方体の 4 側面に沿って「波打つドット列」を周回させる装飾シェーダ
    //   ・BufferGeometry + カスタム attribute waveCoord(vec4) + ShaderMaterial
    //   ・height は生成時固定、scale.y で立方体の高さアニメに追従させる
    //   ・Three.js r150 互換: `#include <colorspace_fragment>` → `<encodings_fragment>` に差替え
    function _createBandWave(opts) {
      const o = opts || {};
      const width = (typeof o.width === 'number') ? o.width : 180;
      const height = (typeof o.height === 'number') ? o.height : 278;
      const depth = (typeof o.depth === 'number') ? o.depth : 146;
      const color = (typeof o.color === 'number') ? o.color : 0x9c9c16;
      const group = new THREE.Group();
      const perimeter = 2 * (width + depth), rows = 17;
      const corners = [[-width/2, depth/2], [width/2, depth/2], [width/2, -depth/2], [-width/2, -depth/2]];
      const lengths = [width, depth, width, depth];
      const geometry = new THREE.BufferGeometry();
      const positions = [], coords = [], indices = [];
      let offset = 0;
      for (let f = 0; f < 4; f++) {
        const a = corners[f], b = corners[(f + 1) % 4], len = lengths[f];
        const cols = Math.max(6, Math.round(rows * len / height));
        const nx = (b[1] - a[1]) / len, nz = (a[0] - b[0]) / len;
        // 案 A: Z-fighting 対策でオフセット量を増加 (0.3mm → 5mm)
        const e = 0.005;
        const start = positions.length / 3;
        for (const uv of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          const u = uv[0], v = uv[1];
          positions.push(a[0] + (b[0] - a[0]) * u - nx * e, v * height, a[1] + (b[1] - a[1]) * u - nz * e);
          coords.push(u * cols, v * rows, (offset + u * len) / perimeter, len / cols / perimeter);
        }
        indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
        offset += len;
      }
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('waveCoord', new THREE.Float32BufferAttribute(coords, 4));
      geometry.setIndex(indices);
      const material = new THREE.ShaderMaterial({
        // 案 B: depthTest: false で深度競合そのものを回避。renderOrder=10 で描画順を保証
        // 案 X: DoubleSide → FrontSide に変更 (奥面の二重描画を排除、立方体の白面が透過しない)
        transparent: true, depthWrite: false, depthTest: false, side: THREE.FrontSide,
        uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(color) }, uEnabled: { value: 1 } },
        vertexShader: 'attribute vec4 waveCoord; varying vec4 vWave; void main(){vWave=waveCoord;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
        fragmentShader:
          'uniform float uTime; uniform vec3 uColor; uniform float uEnabled; varying vec4 vWave;\n' +
          'void main(){\n' +
          '  vec2 cell=fract(vWave.xy)-0.5;\n' +
          '  float s=vWave.z-cell.x*vWave.w;\n' +
          '  float v=(floor(vWave.y)+0.5)/17.0;\n' +
          '  float phase=6.28318530718*(s*4.0-uTime*0.35);\n' +
          '  float k=exp(-pow(abs((v-0.5-0.65*0.43*0.7*sin(phase))/((0.015+0.21)*1.8)),6.0));\n' +
          '  float activity=0.2+0.8*k;\n' +
          '  float pulse=0.5+0.5*sin(phase+v*8.0+uTime*2.0);\n' +
          '  float scale=clamp(0.9-0.2*0.6+0.2*0.75*pulse,0.0,1.0)*(0.45+0.55*activity);\n' +
          '  vec2 aa=max(fwidth(vWave.xy),vec2(0.0001));\n' +
          '  vec2 mask=1.0-smoothstep(vec2(scale*0.5)-aa*0.5,vec2(scale*0.5)+aa*0.5,abs(cell));\n' +
          '  gl_FragColor=vec4(uColor,mask.x*mask.y*activity*0.95*uEnabled);\n' +
          '  #include <encodings_fragment>\n' +
          '}',
      });
      const mesh = new THREE.Mesh(geometry, material);
      group.add(mesh);
      let playing = true;
      return {
        group: group, material: material, mesh: mesh,
        update: function(dt) {
          if (playing && Number.isFinite(dt) && dt >= 0) material.uniforms.uTime.value += dt * 2.8;
        },
        play:  function() { playing = true;  material.uniforms.uEnabled.value = 1; },
        pause: function() { playing = false; },
        stop:  function() { playing = false; material.uniforms.uTime.value = 0; material.uniforms.uEnabled.value = 0; },
      };
    }

    // ===== 立方体中心 波紋 (Ripple Ring) =====
    //   床面に水平な 30m 四方 PlaneGeometry + ShaderMaterial
    //   セル状 (floor(vLocal) + 0.5) で 2 秒ごとに新しい波紋が自動発生、最大 4 本同時進行
    //   色は BandWave の uColor から毎フレーム同期 (独立 uColor uniform 保持)
    //   仕様: Q1=a(15m), Q2=a(5m/s, 0.5m), Q3=c(セル), Q4=a(BandWave 同期), Q5=a(2s)
    function _createRippleRing(opts) {
      const o = opts || {};
      const maxRadius = (typeof o.maxRadius === 'number') ? o.maxRadius : 15.0;
      const speed     = (typeof o.speed === 'number')     ? o.speed     : 5.0;
      const width     = (typeof o.width === 'number')     ? o.width     : 0.5;
      const interval  = (typeof o.interval === 'number')  ? o.interval  : 2.0;
      const bandMat   = o.bandMat || null;    // BandWave 材質 (色同期用、省略時は固定色)
      const defColor  = (typeof o.color === 'number') ? o.color : 0x9c9c16;
      const sphereR   = (typeof o.sphereR === 'number') ? o.sphereR : 0;    // > 0 なら球面投影モード (グリッド解除 + 球面に沿う輪)
      const useSphere = sphereR > 0;
      const size = maxRadius * 2 + 2;
      // 球面投影モード時は 32×32 subdivision (湾曲表現のため高密度 vertex)
      const seg = useSphere ? 32 : 1;
      const geom = new THREE.PlaneGeometry(size, size, seg, seg);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime:      { value: 0 },
          uColor:     { value: new THREE.Color(defColor) },
          uSpeed:     { value: speed },
          uWidth:     { value: width },
          uInterval:  { value: interval },
          uMaxRadius: { value: maxRadius },
          uSphereR:   { value: sphereR },
          uUseSphere: { value: useSphere ? 1.0 : 0.0 },
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,           // 案 B: 地形の depth と比較しつつ、polygonOffset で手前に押し出して Z-fighting を回避
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
        vertexShader: [
          'varying vec2 vLocal;',
          'uniform float uSphereR;',
          'uniform float uUseSphere;',
          'void main() {',
          '  vLocal = position.xy;',
          '  if (uUseSphere > 0.5) {',
          // 球面投影: world 座標を原点から球面 (R + 0.02) に射影
          '    vec4 wp = modelMatrix * vec4(position, 1.0);',
          '    vec3 dir = normalize(wp.xyz);',
          '    vec3 proj = dir * (uSphereR + 0.02);',
          '    gl_Position = projectionMatrix * viewMatrix * vec4(proj, 1.0);',
          '  } else {',
          '    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
          '  }',
          '}',
        ].join('\n'),
        fragmentShader: [
          'uniform float uTime;',
          'uniform vec3  uColor;',
          'uniform float uSpeed;',
          'uniform float uWidth;',
          'uniform float uInterval;',
          'uniform float uMaxRadius;',
          'uniform float uUseSphere;',
          'varying vec2 vLocal;',
          'void main() {',
          // 球面モード: 連続距離 (グリッド解除で滑らかな輪)
          // 平面モード: 既存のセル量子化 (1m グリッド)
          '  vec2 ref;',
          '  if (uUseSphere > 0.5) {',
          '    ref = vLocal;',
          '  } else {',
          '    ref = floor(vLocal) + vec2(0.5);',
          '  }',
          '  float dist = length(ref);',
          '  float best = 0.0;',
          '  float now = uTime;',
          '  for (int i = 0; i < 4; i++) {',
          '    float birth = floor(now / uInterval) * uInterval - float(i) * uInterval;',
          '    float age = now - birth;',
          '    if (age < 0.0) continue;',
          '    float r = age * uSpeed;',
          '    if (r > uMaxRadius) continue;',
          '    float ring = smoothstep(uWidth, 0.0, abs(dist - r));',
          '    float fade = 1.0 - r / uMaxRadius;',
          '    best = max(best, ring * fade);',
          '  }',
          '  if (best < 0.03) discard;',
          '  gl_FragColor = vec4(uColor, best);',
          '}',
        ].join('\n'),
      });
      const mesh = new THREE.Mesh(geom, mat);
      // 球面モード時は rotation.x は不要 (sphere projection が vertex 位置を決める)
      //   逆に rotation を 0 にすると plane は XY に残るが、uUseSphere=1 の vertex shader が正しく補正する
      if (!useSphere) mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 100;   // Q1 案 B: ripple を他オブジェクトより後に描画 (常に最上層)
      mesh.name = 'ripple-ring';
      function update(dt) {
        mat.uniforms.uTime.value += dt;
        if (bandMat && bandMat.uniforms && bandMat.uniforms.uColor) {
          mat.uniforms.uColor.value.copy(bandMat.uniforms.uColor.value);
        }
      }
      return { mesh: mesh, material: mat, update: update };
    }

    // 固定立方体 (3×3×3 base) に BandWave を貼る
    //   ・width=3, depth=3, height=3 (m 単位) で生成 → 立方体と同サイズ
    //   ・scene 直下に配置、tick で scale.y + position を立方体に合わせる
    //   ・renderOrder を立方体より大きく (透明合成で後描画)
    const _cubeWave = _createBandWave({ width: CUBE_SIZE, height: CUBE_SIZE, depth: CUBE_SIZE, color: 0x9c9c16 });
    _cubeWave.group.name = 'fixed-cube-bandwave';
    _cubeWave.group.position.set(CUBE_CX, 0, CUBE_CZ);   // 床面接地、tick で scale.y 更新
    _cubeWave.mesh.renderOrder = 10;                      // 立方体 mesh より後に描画
    _cubeWave.group.visible = false;                      // 効果16 で表示 (default は非表示)
    scene.add(_cubeWave.group);
    // 固定立方体中心の波紋 (ripple) — BandWave と同色、2 秒ごとに新規発生、15m 最大
    const _cubeRipple = _createRippleRing({ bandMat: _cubeWave.material, color: 0x9c9c16 });
    _cubeRipple.mesh.position.set(CUBE_CX, 0.02, CUBE_CZ);  // 床面やや上
    _cubeRipple.mesh.visible = false;                        // 効果16 ON 時のみ表示
    scene.add(_cubeRipple.mesh);
    // 効果16 トグル: 固定立方体 + BandWave + 波紋 の表示切替
    window.__setEffect16 = function(on) {
      if (_fixedCubeMesh) _fixedCubeMesh.visible = !!on;
      if (_cubeWave && _cubeWave.group) _cubeWave.group.visible = !!on;
      if (_cubeRipple && _cubeRipple.mesh) _cubeRipple.mesh.visible = !!on;
      if (typeof log === 'function') log('[effect16] fixed-cube ' + (on ? 'ON' : 'OFF'), 'ok');
    };
    // 波紋アニメ更新 (updater 登録)
    window.__cubeRippleUpdate = function(dt) {
      if (_cubeRipple.mesh.visible) _cubeRipple.update(dt);
    };
    if (typeof log === 'function') log('[bandwave] attached to fixed-cube @(' + CUBE_CX + ',0,' + CUBE_CZ + ') base=3m', 'ok');

    // 毎フレーム tick (updaters に後で push): scale.y + position.y + BandWave 連動
    //   _fixedCubePaused=true の時は現在の scale/position を保持して高さアニメ停止
    let _fixedCubePaused = false;
    function _fixedCubeTick() {
      if (!_fixedCubeMesh) return;
      if (_fixedCubePaused) return;
      const t = (performance.now() / 1000) % (CUBE_HALF_PERIOD * 2);  // 0..4s
      const phase = t < CUBE_HALF_PERIOD
        ? (t / CUBE_HALF_PERIOD)                     // 拡大 phase 0..1
        : (2 - t / CUBE_HALF_PERIOD);                // 縮小 phase 1..0
      const eased = 0.5 - 0.5 * Math.cos(phase * Math.PI);   // sin ベース ease-in-out
      const h = CUBE_H_MIN + (CUBE_H_MAX - CUBE_H_MIN) * eased;
      _fixedCubeMesh.scale.y = h / CUBE_SIZE;
      _fixedCubeMesh.position.y = h / 2;
      // BandWave: 立方体と同じ XZ 位置、床面から現在高さ h まで伸縮 (local y=0..3 → world y=0..h)
      _cubeWave.group.scale.y = h / CUBE_SIZE;
    }
    window.__fixedCubeTick = _fixedCubeTick;
    // STYLE タブから操作: 固定立方体の高さアニメを停止/再開
    window.__setFixedCubePaused = function(on) {
      _fixedCubePaused = !!on;
      if (typeof log === 'function') log('[style] fixed-cube anim ' + (on ? 'PAUSED' : 'RUNNING'), 'ok');
    };
    // BandWave の時刻進行を updater に別途登録 (updaters 側で clock.getDelta() が使える)
    window.__cubeWaveUpdate = function(dt) { _cubeWave.update(dt); };

    // ===== 動画連動立方体プール =====
    //   ・/space2/youtube が動画を開くたびに cube-spawn siteAction を受信
    //   ・プール内の空いた cube を割当、ランダム位置 (三角形エリア内) に出現 + fade-in
    //   ・動画の再生/速度変化で cube-speed → BandWave 速度更新 (0=停止)
    //   ・動画を閉じる or 別動画遷移時に cube-despawn → fade-out して解放
    //   ・固定立方体 (6.5, 0, 5.5) とは独立
    const VIDEO_CUBE_POOL_SIZE = 5;
    const VC_SIZE = 3;
    const VC_H_MIN = 1, VC_H_MAX = 6;
    const VC_HALF_PERIOD = 2;      // 高さアニメ 4s 周期
    const VC_FADE_IN_SEC = 1.0;    // fade-in 1s
    const VC_FADE_OUT_SEC = 1.5;   // fade-out 1.5s
    const _videoCubes = [];
    (function _buildVideoCubePool() {
      for (let i = 0; i < VIDEO_CUBE_POOL_SIZE; i++) {
        const geom = new THREE.BoxGeometry(VC_SIZE, VC_SIZE, VC_SIZE);
        const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.0 });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.name = 'video-cube-' + i;
        mesh.visible = false;
        mesh.receiveShadow = true; mesh.castShadow = true;
        scene.add(mesh);
        const edges = new THREE.EdgesGeometry(geom, 1);
        const edgeLines = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xffff00 }));
        mesh.add(edgeLines);
        const wave = _createBandWave({ width: VC_SIZE, height: VC_SIZE, depth: VC_SIZE, color: 0x9c9c16 });
        wave.group.name = 'video-cube-wave-' + i;
        wave.group.visible = false;
        wave.mesh.renderOrder = 10;
        scene.add(wave.group);
        // 動画立方体中心の波紋 (ripple) — spawn 時に visible=true、despawn 時 false
        const ripple = _createRippleRing({ bandMat: wave.material, color: 0x9c9c16 });
        ripple.mesh.name = 'video-cube-ripple-' + i;
        ripple.mesh.visible = false;
        scene.add(ripple.mesh);
        _videoCubes.push({
          mesh: mesh, wave: wave, ripple: ripple,
          videoId: null,            // 割当中の videoId、null=free
          state: 'free',            // 'free' | 'fade-in' | 'active' | 'fade-out'
          posX: 0, posZ: 0,
          fadeScale: 0,             // 0..1 倍率 (高さにかかる)
          speed: 1.0,
          birthT: 0,
          fadeStartT: 0,
        });
      }
      if (typeof log === 'function') log('[video-cube-pool] initialized N=' + VIDEO_CUBE_POOL_SIZE, 'ok');
    })();

    // ===== 動画立方体リンク (太線) =====
    //   prev 立方体の上面中央 → target 立方体の上面中央 を結ぶ黄色太線 (0.1m 幅の PlaneGeometry 帯)
    //   仕様: Q1-a (上面 → 上面)、Q2-a (直線)、Q3-b (PlaneGeometry)、Q4-a (target 誕生 + 2s で apex 検出)
    //         Q5-a (0.3s で縮小)、Q6-b (prev の fade-out も 0.3s に短縮)、Q7 (yellow 固定)
    //         Q8-c (連続選択で旧線を即時削除、新線に置換)、Q9 (prev 不在時は線無し)、Q10-c (プール内最古 active)
    const VC_LINK_WIDTH = 0.1;          // 10cm 幅の帯
    const VC_LINK_APEX_SEC = 2.0;       // target 誕生から 2s で apex 到達 (同時に成長アニメの時間)
    const VC_LINK_SHRINK_SEC = 1.0;     // 線縮小 + prev fade-out の時間 (案 A 修正: 0.3 → 1.0)
    let _videoCubeLink = null;          // { prev, target, state ('linking'|'shrinking'), shrinkStartT }
    const _linkMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, VC_LINK_WIDTH),   // 長さ 1m × 幅 0.1m (scale.x で length 制御)
      new THREE.MeshBasicMaterial({ color: 0xffff00, side: THREE.DoubleSide })
    );
    _linkMesh.name = 'video-cube-link';
    _linkMesh.visible = false;
    _linkMesh.frustumCulled = false;
    scene.add(_linkMesh);
    // 一時 Vector3 (GC 回避)
    const _linkTmpDir = new THREE.Vector3();
    const _linkXAxis = new THREE.Vector3(1, 0, 0);

    // 効果17: 動画立方体 ON/OFF — ON 時はスポーンをスキップ + 全 active を fade-out 開始 + リンク非表示
    window.__setEffect17 = function(on) {
      if (!on) {
        if (typeof log === 'function') log('[effect17] video-cube ON (visible)', 'ok');
        return;
      }
      // ON: 全 active cube を即時 fade-out、リンク非表示
      const now = performance.now() / 1000;
      let cnt = 0;
      for (const c of _videoCubes) {
        if (c.state === 'fade-in' || c.state === 'active') {
          c.state = 'fade-out';
          c.fadeStartT = now;
          c.linkedFadeOutDur = null;   // 通常の VC_FADE_OUT_SEC 使用
          cnt++;
        }
      }
      if (_videoCubeLink) {
        _linkMesh.visible = false;
        _videoCubeLink = null;
      }
      if (typeof log === 'function') log('[effect17] video-cube OFF (fade-out ' + cnt + ' cubes, link cleared)', 'ok');
    };

    window.__videoCubeSpawn = function(data, colorHex) {
      if (!data || typeof data.target !== 'string') return;
      // 球体モード時は動画立方体を生成しない (平面世界用オブジェクト)
      if (window.__sceneMode === 'sphere') {
        if (typeof log === 'function') log('[video-cube] spawn skipped (sphere mode) vid=' + data.target.slice(0,8), 'warn');
        return;
      }
      // 効果17 ON 中はスポーンをスキップ (Q1=b)
      if (window.__effect && window.__effect[17]) {
        if (typeof log === 'function') log('[video-cube] spawn skipped (effect17 ON) vid=' + data.target.slice(0,8), 'warn');
        return;
      }
      const vid = data.target;
      const posX = (typeof data.posX === 'number') ? data.posX : 0;
      const posZ = (typeof data.posZ === 'number') ? data.posZ : 0;
      const speed = (typeof data.speed === 'number') ? data.speed : 1.0;
      const now = performance.now() / 1000;
      // 同 videoId が既に active なら更新 (再送対策)
      let cube = _videoCubes.find(c => c.videoId === vid);
      if (!cube) {
        // 空き or 最も古い active を再利用
        cube = _videoCubes.find(c => c.state === 'free');
        if (!cube) {
          cube = _videoCubes.reduce((o, c) => (o.birthT < c.birthT) ? o : c);
          if (typeof log === 'function') log('[video-cube] pool full, evict ' + cube.videoId, 'warn');
        }
      }
      cube.videoId = vid;
      cube.posX = posX; cube.posZ = posZ;
      cube.speed = speed;
      cube.state = 'fade-in';
      cube.fadeStartT = now;
      cube.birthT = now;
      cube.fadeScale = 0;
      cube.mesh.visible = true;
      cube.wave.group.visible = true;
      cube.mesh.position.set(posX, 0, posZ);
      cube.wave.group.position.set(posX, 0, posZ);
      if (cube.ripple && cube.ripple.mesh) {
        cube.ripple.mesh.position.set(posX, 0.02, posZ);
        cube.ripple.mesh.visible = true;
      }
      // BandWave 色を radial wave と共通化 (引数 colorHex で指定、省略時はデフォルト黄緑維持)
      if (typeof colorHex === 'number' && cube.wave && cube.wave.material && cube.wave.material.uniforms.uColor) {
        cube.wave.material.uniforms.uColor.value.setHex(colorHex);
      }
      if (typeof log === 'function') {
        const colorStr = (typeof colorHex === 'number') ? '#' + colorHex.toString(16).padStart(6, '0') : 'default';
        log('[video-cube] spawn vid=' + vid.slice(0,8) + ' @(' + posX.toFixed(1) + ',' + posZ.toFixed(1) + ') speed=' + speed + ' color=' + colorStr, 'ok');
      }

      // ===== 動画リンク (太線) 生成 =====
      //   Q10-c: プール内最古 active (自分以外) を prev として選択
      //   Q8-c: 既存リンクがあれば即時削除して置換
      //   Q9: prev 不在時は線を生成しない
      const activeCubes = _videoCubes.filter(c => c.state !== 'free' && c.videoId !== vid);
      const prev = activeCubes.length > 0
        ? activeCubes.reduce((o, c) => (o.birthT < c.birthT) ? o : c)
        : null;
      if (prev) {
        // 既存 link 解除: 以前 prev として指定されていた cube の pending フラグをクリア
        if (_videoCubeLink && _videoCubeLink.prev && _videoCubeLink.prev !== prev) {
          _videoCubeLink.prev.linkedDespawnPending = false;
        }
        _videoCubeLink = {
          prev: prev,
          target: cube,
          state: 'linking',       // 'linking' (target 伸長中) | 'shrinking' (縮小中)
          shrinkStartT: 0,
        };
        prev.linkedDespawnPending = true;   // サーバーからの cube-despawn を無視するフラグ
        if (typeof log === 'function') {
          log('[video-cube-link] create prev=' + prev.videoId.slice(0,8) + ' → target=' + vid.slice(0,8), 'ok');
        }
      } else {
        // 初回動画選択 (prev 無し) — 線は出さない
        _videoCubeLink = null;
        _linkMesh.visible = false;
      }
    };

    window.__videoCubeSpeed = function(data) {
      if (!data || typeof data.target !== 'string') return;
      const cube = _videoCubes.find(c => c.videoId === data.target);
      if (!cube) return;
      cube.speed = (typeof data.speed === 'number') ? data.speed : 1.0;
      if (typeof log === 'function') log('[video-cube] speed vid=' + data.target.slice(0,8) + ' → ' + cube.speed, 'ok');
    };

    window.__videoCubeDespawn = function(data) {
      if (!data || typeof data.target !== 'string') return;
      const cube = _videoCubes.find(c => c.videoId === data.target);
      if (!cube || cube.state === 'free') return;
      // リンク対象として管理中 → 線の apex 検出で fade-out するため ここでは無視
      if (cube.linkedDespawnPending) {
        if (typeof log === 'function') log('[video-cube] despawn deferred (link pending) ' + data.target.slice(0,8), 'ok');
        return;
      }
      cube.state = 'fade-out';
      cube.fadeStartT = performance.now() / 1000;
      cube.linkedFadeOutDur = null;   // 通常の VC_FADE_OUT_SEC を使用
      if (typeof log === 'function') log('[video-cube] despawn vid=' + data.target.slice(0,8), 'ok');
    };

    // 毎フレーム tick: 高さアニメ (cube ごとの出現時刻基準で独立) + fadeScale + BandWave 速度連動
    function _videoCubeTick(dt) {
      const now = performance.now() / 1000;
      for (const c of _videoCubes) {
        if (c.state === 'free') continue;
        // ★ 立方体ごとの出現時刻 (c.birthT) を基準に経過時間を計算 → 各 cube が独立に伸縮
        //   出現時点で h=1m (最小) から始まり、2s で頂点 6m、4s で 1 周期完了を繰り返す
        const elapsed = now - c.birthT;
        const animT = elapsed % (VC_HALF_PERIOD * 2);
        const phase = animT < VC_HALF_PERIOD ? (animT / VC_HALF_PERIOD) : (2 - animT / VC_HALF_PERIOD);
        const eased = 0.5 - 0.5 * Math.cos(phase * Math.PI);
        const h = VC_H_MIN + (VC_H_MAX - VC_H_MIN) * eased;
        // fade 計算
        if (c.state === 'fade-in') {
          c.fadeScale = Math.min(1, (now - c.fadeStartT) / VC_FADE_IN_SEC);
          if (c.fadeScale >= 1) c.state = 'active';
        } else if (c.state === 'fade-out') {
          // link 経由の fade-out は linkedFadeOutDur (0.3s) を使用、通常は VC_FADE_OUT_SEC (1.5s)
          const fadeDur = (typeof c.linkedFadeOutDur === 'number') ? c.linkedFadeOutDur : VC_FADE_OUT_SEC;
          c.fadeScale = Math.max(0, 1 - (now - c.fadeStartT) / fadeDur);
          if (c.fadeScale <= 0) {
            c.state = 'free';
            c.videoId = null;
            c.mesh.visible = false;
            c.wave.group.visible = false;
            if (c.ripple && c.ripple.mesh) c.ripple.mesh.visible = false;
            c.linkedFadeOutDur = null;
            c.linkedDespawnPending = false;
            continue;
          }
        }
        const effH = h * c.fadeScale;
        c.mesh.scale.y = effH / VC_SIZE;
        c.mesh.position.y = effH / 2;
        c.wave.group.scale.y = effH / VC_SIZE;
        // BandWave 速度: dt * speed (元々 wave.update 内で dt*2.8)
        c.wave.update(dt * c.speed);
      }
      // ===== リンク太線更新 =====
      if (_videoCubeLink) {
        const link = _videoCubeLink;
        // target or prev が free になったらリンクキャンセル
        if (link.target.state === 'free' || link.prev.state === 'free') {
          _linkMesh.visible = false;
          if (link.prev && link.prev.state !== 'free') link.prev.linkedDespawnPending = false;
          _videoCubeLink = null;
        } else {
          // 両立方体の上面中央 world 位置 (base position + scale.y で top を算出)
          // mesh.scale.y 倍された BoxGeometry 3m の top = position.y + (3/2) * scale.y = position.y + 1.5 * (effH/3) = position.y + effH/2 = effH (接地してるので top=effH)
          const prevTopY = link.prev.mesh.position.y + VC_SIZE * 0.5 * link.prev.mesh.scale.y;
          const tgtTopY  = link.target.mesh.position.y + VC_SIZE * 0.5 * link.target.mesh.scale.y;
          const ax = link.prev.posX,   ay = prevTopY, az = link.prev.posZ;
          const bx = link.target.posX, by = tgtTopY,  bz = link.target.posZ;
          // state 遷移: linking → shrinking (target apex 到達)
          const elapsedTarget = now - link.target.birthT;
          if (link.state === 'linking' && elapsedTarget >= VC_LINK_APEX_SEC) {
            link.state = 'shrinking';
            link.shrinkStartT = now;
            // prev の fade-out を短縮版 (VC_LINK_SHRINK_SEC = 1.0s) で開始
            link.prev.state = 'fade-out';
            link.prev.fadeStartT = now;
            link.prev.linkedFadeOutDur = VC_LINK_SHRINK_SEC;
            link.prev.linkedDespawnPending = false;
            if (typeof log === 'function') log('[video-cube-link] apex → shrink + prev fade-out (' + VC_LINK_SHRINK_SEC + 's)', 'ok');
          }
          // 両端点の進行度計算:
          //   growthT: linking 中、0→1 で B 側端点が A から B へ徐々に伸びる (成長)
          //   shrinkT: shrinking 中、0→1 で A 側端点が A から B へ縮む (消滅)
          let growthT = 1;
          let shrinkT = 0;
          if (link.state === 'linking') {
            growthT = Math.min(1, elapsedTarget / VC_LINK_APEX_SEC);
          } else if (link.state === 'shrinking') {
            shrinkT = Math.min(1, (now - link.shrinkStartT) / VC_LINK_SHRINK_SEC);
            if (shrinkT >= 1) {
              _linkMesh.visible = false;
              _videoCubeLink = null;
            }
          }
          if (_videoCubeLink) {
            // 有効 A 点 = A + (B - A) * shrinkT  (= A が B へ寄っていく)
            // 有効 B 点 = A + (B - A) * growthT (= B 端が A から徐々に B へ伸びる)
            const effAX = ax + (bx - ax) * shrinkT;
            const effAY = ay + (by - ay) * shrinkT;
            const effAZ = az + (bz - az) * shrinkT;
            const effBX = ax + (bx - ax) * growthT;
            const effBY = ay + (by - ay) * growthT;
            const effBZ = az + (bz - az) * growthT;
            const dx = effBX - effAX, dy = effBY - effAY, dz = effBZ - effAZ;
            const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (length > 0.01) {
              _linkMesh.visible = true;
              _linkMesh.position.set((effAX + effBX) * 0.5, (effAY + effBY) * 0.5, (effAZ + effBZ) * 0.5);
              _linkMesh.scale.set(length, 1, 1);
              _linkTmpDir.set(dx, dy, dz).normalize();
              _linkMesh.quaternion.setFromUnitVectors(_linkXAxis, _linkTmpDir);
            } else {
              _linkMesh.visible = false;
            }
          }
        }
      }
    }
    window.__videoCubeTick = _videoCubeTick;
    // 動画立方体 ripple updater — visible な波紋のみ毎フレーム時刻 + 色同期
    window.__videoCubeRippleUpdate = function(dt) {
      for (const c of _videoCubes) {
        if (c.ripple && c.ripple.mesh.visible) c.ripple.update(dt);
      }
    };

    // ===== 効果18: 球体ワールド (SphericalWorldTest 移植) =====
    //   基盤: Claude参照/SphericalWorldTest.html (R=20 default, 160 ビル版)
    //   本実装: R=50 default (STYLE可変 8-80), ビル=30 (Q6=d), FOV=90 default (STYLE可変 50-150)
    //   仕様: Q1=a 全移植 / Q2=a 排他 / Q3=a 既存 pose 自動変換 / Q4=b 2モード
    //         Q5=slider 50m / Q6=30 / Q7=slider 90° / Q8=a grid / Q9=a dark + 専用光源 / Q10=a 北極
    const _sphWorld = {
      active: false, mode: 0, blend: 0,     // mode: 0=first-person, 1=overview
      R: 10, fov: 90,
      growth: 100, branching: 55,           // TreeVoxel パラメータ (STYLE 連動、100%基準で 0〜200)
      TREE_SCALE: 0.3,                      // Q5=b: 木全体を 30% スケール
      normal: new THREE.Vector3(0, 1, 0),
      forward: new THREE.Vector3(0, 0, -1),
      pitch: 0,
      pivot: null, planet: null, grid: null, buildings: [],   // buildings = [{ handle, n }]
      hemi: null, sun: null,
      // 退避 (OFF 復元用)
      priorBg: null, priorFov: null, priorFog: null,
      priorAmbIntensity: null, priorDirIntensity: null,
      priorCameraUp: new THREE.Vector3(0, 1, 0),
    };
    const _sphKeys = new Set();

    // ===== PulseWave (inline 移植、Claude参照/TreeVoxelPulse/PulseWave.js) =====
    //   TreeVoxel branch material に onBeforeCompile で shader 注入
    //   abs(normal.y)<0.5 の面 (= 幹/枝の垂直面) にパルス光を流す
    const PULSE_DEFAULTS = { speed: 2.6, width: 60, density: 11, frequency: 2, size: 80, gradient: 40, color: 0xa8d8ff };
    function _attachPulseWave(material, opts) {
      const cfg = Object.assign({}, PULSE_DEFAULTS, opts || {});
      const u = {
        pwTime: { value: 0 }, pwHeight: { value: 1 },
        pwWidth: { value: 0.132 }, pwDensity: { value: 11 }, pwFrequency: { value: 2 },
        pwSize: { value: 0.8 }, pwGradient: { value: 0.4 },
        pwColor: { value: new THREE.Color(0xa8d8ff) }, pwEnabled: { value: 0 },
        pwBoost: { value: 3.0 },   // 案D: 下地 (枝 diffuse) 輝度の増幅係数。styleConfig.treePulseBoost で上書き
      };
      let playing = false, disposed = false;
      const oldCompile = material.onBeforeCompile;
      const oldKey = material.customProgramCacheKey;
      function setOptions(next) {
        if (disposed) return;
        const n = next || {};
        const ranges = { speed: [0,10], width:[1,100], density:[1,120], frequency:[1,20], size:[1,100], gradient:[0,100] };
        for (const k in ranges) if (k in n && Number.isFinite(n[k])) cfg[k] = Math.max(ranges[k][0], Math.min(ranges[k][1], n[k]));
        if ('color' in n) cfg.color = n.color;
        u.pwWidth.value = cfg.width / 100 * 0.22;
        u.pwDensity.value = cfg.density;
        u.pwFrequency.value = cfg.frequency;
        u.pwSize.value = cfg.size / 100;
        u.pwGradient.value = cfg.gradient / 100;
        u.pwColor.value.set(cfg.color);
      }
      setOptions(opts);
      material.onBeforeCompile = function(shader, renderer) {
        if (oldCompile) oldCompile.call(this, shader, renderer);
        Object.assign(shader.uniforms, u);
        shader.vertexShader = 'varying vec3 pwPosition; varying vec3 pwNormal; varying vec2 pwUV; varying vec2 pwDimensions;\n' + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\n' +
          '  vec4 pwP=vec4(position,1.0);\n' +
          '  pwDimensions=vec2(1.0);\n' +
          '  #ifdef USE_INSTANCING\n' +
          '    pwP=instanceMatrix*pwP;\n' +
          '    pwDimensions=vec2(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz));\n' +
          '  #endif\n' +
          '  pwPosition=pwP.xyz; pwNormal=normal; pwUV=uv;\n'
        );
        shader.fragmentShader =
          'varying vec3 pwPosition; varying vec3 pwNormal; varying vec2 pwUV; varying vec2 pwDimensions;\n' +
          'uniform float pwTime,pwHeight,pwWidth,pwDensity,pwFrequency,pwSize,pwGradient,pwEnabled,pwBoost;\n' +
          'uniform vec3 pwColor;\n' +
          shader.fragmentShader;
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>',
          '#include <color_fragment>\n' +
          '  if(pwEnabled>0.5 && abs(pwNormal.y)<0.5){\n' +
          '    vec2 grid=max(vec2(1.0),floor(pwDensity*pwDimensions/pwHeight*2.5+0.5));\n' +
          '    if(pwDimensions.x>pwHeight*0.035) grid=max(grid,vec2(3.0,2.0));\n' +
          '    vec2 cell=fract(pwUV*grid)-0.5;\n' +
          '    float y=(pwPosition.y-cell.y*pwDimensions.y/grid.y)/pwHeight;\n' +
          '    float d=abs(fract(y*pwFrequency-pwTime*0.3375)-0.5);\n' +
          '    float g=clamp(1.0-d/pwWidth,0.0,1.0);\n' +
          '    vec2 aa=max(fwidth(pwUV*grid),vec2(0.0001));\n' +
          '    vec2 mask=1.0-smoothstep(vec2(pwSize*0.5)-aa*0.5,vec2(pwSize*0.5)+aa*0.5,abs(cell));\n' +
          '    float m=step(d,pwWidth)*mask.x*mask.y;\n' +
          // 案D: 下地 (枝 diffuse) の輝度を取り出し、色相は pwColor へ置換。gradient は輝度の形状として維持
          '    float pwLum=dot(diffuseColor.rgb,vec3(0.299,0.587,0.114));\n' +
          '    vec3  pwTinted=pwColor*clamp(pwLum*pwBoost*(1.0-(1.0-g)*pwGradient),0.0,1.0);\n' +
          '    diffuseColor.rgb=mix(diffuseColor.rgb,pwTinted,m);\n' +
          '  }\n'
        );
      };
      material.customProgramCacheKey = function() { return (oldKey ? oldKey.call(this) : '') + '|tree-pulse-d'; };
      material.needsUpdate = true;
      return {
        setOptions,
        getOptions: () => Object.assign({}, cfg),
        setHeight(h) { u.pwHeight.value = Math.max(0.001, h); },
        setBoost(b) { if (Number.isFinite(b)) u.pwBoost.value = Math.max(0, Math.min(10, b)); },   // 案D
        update(dt) { if (!disposed && playing && Number.isFinite(dt) && dt >= 0) u.pwTime.value += dt * cfg.speed; },
        play() { if (!disposed) { playing = true; u.pwEnabled.value = 1; } },
        pause() { playing = false; },
        stop() { playing = false; u.pwTime.value = 0; u.pwEnabled.value = 0; },
        dispose() { if (disposed) return; disposed = true; playing = false; },
      };
    }

    // ===== VerticalPop (inline 移植、Claude参照/vertical-pop/VerticalPop.js) =====
    //   Y 軸のみ 3 次オーバーシュート ease で縦方向に伸び上がる spawn アニメ
    //   duration=900ms / overshoot=2.6 既定、底 (bounds.min.y) を 0 に補正
    function _verticalPopEase(t, overshoot) {
      overshoot = (typeof overshoot === 'number') ? overshoot : 2.6;
      t = Math.max(0, Math.min(1, t));
      return 1 + (overshoot + 1) * Math.pow(t - 1, 3) + overshoot * Math.pow(t - 1, 2);
    }
    function _createVerticalPop(THREE, object, opts) {
      opts = opts || {};
      // duration / overshoot は let 化 → setParams() でランタイム更新可 (コメント受信時の再発火等)
      let duration = (typeof opts.duration === 'number' && opts.duration > 0) ? opts.duration : 900;
      let overshoot = (typeof opts.overshoot === 'number' && opts.overshoot >= 0) ? opts.overshoot : 2.6;
      // anchor:
      //   'bottom' (既定, 原仕様): bounds.min.y を測って object.position.y を補正 → bottom = pivot
      //   'pivot' : 補正しない → object の local y=0 がそのまま pivot (呼出側で既に接地点合わせ済みの場合に使用)
      const anchor = (opts.anchor === 'pivot') ? 'pivot' : 'bottom';
      if (object.parent) throw new Error('VerticalPop: pass an unparented object.');
      const group = new THREE.Group();
      group.add(object);
      if (anchor === 'bottom') {
        object.updateWorldMatrix(true, true);
        object.traverse((o) => { if (o.isInstancedMesh && typeof o.computeBoundingBox === 'function') o.computeBoundingBox(); });
        const bounds = new THREE.Box3().setFromObject(object);
        if (!bounds.isEmpty()) {
          object.position.y -= bounds.min.y;
        }
      }
      let start = null;
      function seek(t) {
        t = Math.max(0, Math.min(1, t));
        const ey = Math.max(0.00001, _verticalPopEase(t, overshoot));
        group.scale.set(1, ey, 1);
        group.visible = t > 0;
      }
      function play(now) {
        start = (typeof now === 'number') ? now : performance.now();
        seek(0);
      }
      function update(now) {
        if (start === null) return false;
        const n = (typeof now === 'number') ? now : performance.now();
        const t = Math.max(0, Math.min(1, (n - start) / duration));
        seek(t);
        if (t === 1) start = null;
        return start !== null;
      }
      function reset() { start = null; seek(0); }
      function finish() { start = null; seek(1); }
      reset();
      // ランタイムで duration / overshoot を差替える API
      function setParams(next) {
        if (!next) return;
        if (typeof next.duration === 'number' && next.duration > 0) duration = next.duration;
        if (typeof next.overshoot === 'number' && next.overshoot >= 0) overshoot = next.overshoot;
      }
      return {
        group, play, update, reset, finish, setParams,
        get playing() { return start !== null; },
      };
    }

    // ===== TreeVoxel (inline 移植、Claude参照/TreeVoxel.js) =====
    // ============================================================
    // Dim 効果 (全体照明低下 + TreeVoxel のみ emissive で明るさ保持)
    //   ・enabled: true の時、_sphWorld.hemi.intensity / sun.intensity に dimLevel を乗じる
    //   ・TreeVoxel (全 branch + leaf material) は emissive = 自色 / emissiveIntensity = 1.0 で自発光
    //   ・enabled: false で全復元 (hemi/sun 原値 2.0、emissive = black)
    //   ・新規生成される TreeVoxel にも active 状態を即時適用 (_createTree 内で applyToMaterial 呼出)
    // ============================================================
    const _dimRegistry = {
      active: false,
      level: 0.7,
      materials: new Set(),
      exempted: new Set(),       // DIM 対象外 material (保持、必要時のみ使用)
      // Landscape Ripple 統合: Tree kind 別 emissive 強度 + 照明倍率 (gain)
      //   仕様: em 固定=.50 / 動画=.35 / random=.50
      //         gain 固定=.80 / 動画=1.05 / random=.80
      //   gain は material.userData.treeGain.value に反映 → shader hook (_attachTreeGainHook) が最終出力を乗算
      _kindEm: new WeakMap(),    // material → kind 文字列 ('fixed'|'yt'|'random')
      _emByKind:   { fixed: 0.50, yt: 0.35, random: 0.50 },
      _gainByKind: { fixed: 0.80, yt: 1.05, random: 0.80 },
      _origHemi: 2.0,
      _origSun:  2.0,
      add(mat) { if (mat) this.materials.add(mat); },
      // Tree 種別を material に紐付け: spawn 時 / kind 切替時に呼ぶ
      setKind(mat, kind) {
        if (!mat) return;
        this._kindEm.set(mat, kind);
        this.applyToMaterial(mat);
      },
      setExempt(mat, on) {
        if (!mat) return;
        if (on) this.exempted.add(mat);
        else    this.exempted.delete(mat);
        this.applyToMaterial(mat);
      },
      applyToMaterial(mat) {
        if (!mat) return;
        const isExempt = this.exempted.has(mat);
        const kind = this._kindEm.get(mat) || 'fixed';
        if (this.active && !isExempt) {
          mat.emissive = mat.emissive || new THREE.Color(0);
          mat.emissive.copy(mat.color);
          mat.emissiveIntensity = (this._emByKind[kind] != null) ? this._emByKind[kind] : 0.50;
        } else {
          if (mat.emissive) mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 1.0;
        }
        // 照明倍率 (gain): DIM ON 時のみ kind 別適用、OFF 時は 1.0
        if (mat.userData && mat.userData.treeGain) {
          mat.userData.treeGain.value = (this.active && !isExempt)
            ? (this._gainByKind[kind] != null ? this._gainByKind[kind] : 1.0)
            : 1.0;
        }
        mat.needsUpdate = true;
      },
      _applyLighting() {
        if (!_sphWorld || !_sphWorld.hemi || !_sphWorld.sun) return;
        const k = this.active ? this.level : 1.0;
        _sphWorld.hemi.intensity = this._origHemi * k;
        _sphWorld.sun.intensity  = this._origSun  * k;
      },
      setLevel(lv) {
        this.level = Math.max(0.0, Math.min(1.0, +lv || 0.7));
        if (this.active) this._applyLighting();
      },
      setActive(on) {
        this.active = !!on;
        this._applyLighting();
        for (const mat of this.materials) this.applyToMaterial(mat);
      },
    };
    window.__setSphDim = function(opts) {
      opts = opts || {};
      if (typeof opts.level === 'number') _dimRegistry.setLevel(opts.level);
      if (typeof opts.enabled === 'boolean') _dimRegistry.setActive(opts.enabled);
    };

    // ============================================================
    // BGM (background-sound.mp3 loop 再生 + obs-bgm-toggle)
    //   ・HTMLAudioElement を 1 本保持、loop=true
    //   ・リロード時は常に OFF から開始 (localStorage 永続化なし、サーバ同期なし)
    //   ・音量は styleConfig.bgmVolume (デフォルト 0.3) から取得、STYLE スライダーで変更
    //   ・autoplay ポリシー対策: ユーザジェスチャで初回 play() を呼ぶ必要あり
    //   ・URL プリセット (snapFace+overview+fullscreen 共通起動) 時は自動 ON、Enter 押下時に play
    // ============================================================
    const _bgm = {
      audio: null,
      enabled: false,
      volume: 0.3,
      pendingAutoStart: false,   // URL プリセット時に true、Enter/クリック後に play
      _init() {
        if (this.audio) return;
        const a = new Audio('/sounds/background-sound.mp3');
        a.loop = true;
        a.volume = this.volume;
        a.preload = 'auto';
        this.audio = a;
      },
      setVolume(v) {
        this.volume = Math.max(0, Math.min(1, +v || 0));
        if (this.audio) this.audio.volume = this.volume;
      },
      setEnabled(on) {
        this.enabled = !!on;
        this._init();
        if (this.enabled) {
          this.audio.volume = this.volume;
          const pr = this.audio.play();
          if (pr && pr.catch) pr.catch(() => {
            // autoplay 拒否 → pendingAutoStart にして次のユーザジェスチャで再試行
            this.pendingAutoStart = true;
          });
        } else {
          try { this.audio.pause(); } catch (_) {}
        }
        // ボタン UI 更新
        try {
          const btn = document.getElementById('obs-bgm-toggle');
          if (btn) {
            btn.textContent = this.enabled ? 'BGM ON' : 'BGM OFF';
            btn.style.background = this.enabled ? '#06b6d4' : '#475569';
            btn.style.color      = this.enabled ? '#083344' : 'white';
          }
        } catch (_) {}
      },
      tryResume() {
        // ユーザジェスチャハンドラから呼び出し: enabled でまだ play してない場合に再試行
        if (this.enabled && this.audio && this.audio.paused) {
          const pr = this.audio.play();
          if (pr && pr.catch) pr.catch(() => {});
          this.pendingAutoStart = false;
        }
      },
    };
    window.__bgm = _bgm;
    // ユーザジェスチャで pendingAutoStart を解放 (window レベルで 1 回 attach)
    try {
      const _resumeHandler = () => _bgm.tryResume();
      window.addEventListener('pointerdown', _resumeHandler, { capture: true });
      window.addEventListener('keydown', _resumeHandler, { capture: true });
    } catch (_) {}

    //   export を外し、createTree をローカル関数として埋込
    //   Procedural voxel tree: InstancedMesh で枝 + 葉を描画 (1 本 = 2 drawcall)
    //   options.wave 指定時は PulseWave を branch material に attach
    function _createTree(THREE, options) {
      options = options || {};
      const group = new THREE.Group();
      const cfg = Object.assign({
        growth: 65, branching: 55, angle: 42, leaves: true,
        color: 0x438dc5, leafColor: 0x65c9e9,
      }, options);
      const material = new THREE.MeshStandardMaterial({ color: cfg.color, roughness: 0.8 });
      const leafMaterial = new THREE.MeshStandardMaterial({ color: cfg.leafColor });
      const geometry = new THREE.BoxGeometry(1, 1, 1);
      const leafGeometry = new THREE.BoxGeometry(1, 1, 1);
      // Landscape Ripple 統合: Tree kind 別「照明倍率 (gain)」shader hook
      //   uTreeGain uniform で最終 gl_FragColor.rgb を乗算 (lit output 全体をスケール)
      //   既存 PulseWave の onBeforeCompile と連結 (破壊せず、後段で適用)
      function _attachTreeGainHook(mat) {
        const prevOnBeforeCompile = mat.onBeforeCompile;
        const prevKey = mat.customProgramCacheKey;
        mat.userData.treeGain = { value: 1.0 };
        mat.onBeforeCompile = function(shader, renderer) {
          if (prevOnBeforeCompile) prevOnBeforeCompile.call(this, shader, renderer);
          shader.uniforms.uTreeGain = mat.userData.treeGain;
          shader.fragmentShader = 'uniform float uTreeGain;\n' + shader.fragmentShader;
          const chunk = shader.fragmentShader.includes('#include <opaque_fragment>')
            ? '#include <opaque_fragment>' : '#include <output_fragment>';
          shader.fragmentShader = shader.fragmentShader.replace(chunk, chunk + '\ngl_FragColor.rgb *= uTreeGain;');
        };
        mat.customProgramCacheKey = function() {
          return (prevKey ? prevKey.call(this) : '') + '|tree-gain-v1';
        };
        mat.needsUpdate = true;
      }
      _attachTreeGainHook(material);
      _attachTreeGainHook(leafMaterial);
      // 明るさ保持対象として登録 (dim 効果の時 emissive = 自色で発光)
      if (typeof _dimRegistry !== 'undefined' && _dimRegistry) {
        _dimRegistry.add(material);
        _dimRegistry.add(leafMaterial);
        if (_dimRegistry.active) {
          _dimRegistry.applyToMaterial(material);
          _dimRegistry.applyToMaterial(leafMaterial);
        }
      }
      const dummy = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0);
      const clamp = (v, mn, mx) => Math.max(mn, Math.min(mx, v));
      const rand = (n) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
      let meshes = [], disposed = false;
      // options.wave が指定されていれば PulseWave を branch material に attach
      const pulse = options.wave ? _attachPulseWave(material, options.wave) : null;
      // Q2: comments/replies 構造 (/youtube 連動用、コメント = 初期枝、返信 = 枝先分岐)
      const treeData = { comments: [], replies: new Map() };   // comments: [{id, seed}], replies: Map<parentId, [{id, seed}]>
      const MAX_COMMENTS = 50, MAX_REPLIES_PER_COMMENT = 20;
      function _strHash(s) {
        s = String(s || '');
        let h = 2166136261 >>> 0;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
        return h;
      }
      // reveal (段階表示) モードの状態 — yt tree の「事前フル構築 + count で成長」用
      //   revealMode = true の時、rebuild は最大 branching で 1 回だけ voxel 群を構築し、
      //   InstancedMesh の count を setVisibleRatio(ratio) で操作することで段階的に表示
      //   leafRevealThresholds[i] = 葉 i が「親枝 segment の最後の voxel の branch index」
      //     setVisibleRatio 時に branchMesh.count 以下の threshold を持つ葉だけ表示 → 枝と葉が同期
      let revealMode = false;
      let revealTotalBranch = 0, revealTotalLeaf = 0;
      let branchMesh = null, leafMesh = null;
      let leafRevealThresholds = [];   // 昇順にソートされる
      function rebuild() {
        if (disposed) return;
        for (const m of meshes) { group.remove(m); m.dispose(); } meshes = [];
        branchMesh = null; leafMesh = null;
        const A = clamp(cfg.growth, 0, 200) / 100, B = clamp(cfg.branching, 0, 200) / 100;
        const h = 0.45 + 5.8 * A, r = 0.045 + 0.48 * A, angle = clamp(cfg.angle, 0, 89) * Math.PI / 180;
        if (pulse) pulse.setHeight(h);
        const segments = [], tips = [];   // segments: {a, b, r, depth, segOrder} / tips: {p, depth}
        let segOrder = 0;
        const vec = (x, y, z) => new THREE.Vector3(x, y, z);
        // Trunk (depth 0)
        segments.push({ a: vec(0, 0, 0), b: vec(0, h, 0), r, depth: 0, segOrder: segOrder++ });
        // Q2 新実装: comments[] が有ればそれを使う、無ければ従来の branching 値 fallback
        const comments = treeData.comments;
        if (comments.length > 0) {
          // === 新ロジック: コメント毎に初期枝 (depth 1)、返信毎に枝先分岐 (depth 2) ===
          const N = comments.length;
          const denom = Math.max(5, N);
          for (let i = 0; i < N; i++) {
            const c = comments[i];
            const sN = c.seed >>> 0;
            const level = (i + 0.8) / (denom + 0.8);
            const startY = h * (0.24 + 0.72 * level);
            const az = (sN % 10000) / 10000 * Math.PI * 2;
            const dir = vec(Math.cos(az) * Math.sin(angle), Math.cos(angle), Math.sin(az) * Math.sin(angle)).normalize();
            const len = (1.1 + 1.9 * A) * (1 - level * 0.45);
            const rad = r * 0.42 * (1 - level * 0.4);
            const start = vec(0, startY, 0);
            const end = start.clone().addScaledVector(dir, len);
            const commentSegOrder = segOrder++;
            segments.push({ a: start, b: end, r: rad, depth: 1, segOrder: commentSegOrder });
            const replyList = treeData.replies.get(c.id) || [];
            if (replyList.length === 0) {
              tips.push({ p: end, depth: 1.5, segOrder: commentSegOrder });
            } else {
              const u = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) > 0.95 ? vec(1, 0, 0) : up).normalize();
              const v = new THREE.Vector3().crossVectors(dir, u).normalize();
              for (let j = 0; j < replyList.length; j++) {
                const rep = replyList[j];
                const rS = rep.seed >>> 0;
                const phase = (rS % 10000) / 10000 * Math.PI * 2;
                const theta = angle * (0.7 + ((rS >> 12) % 100) / 100 * 0.5);
                const side = u.clone().multiplyScalar(Math.cos(phase)).addScaledVector(v, Math.sin(phase));
                const subDir = dir.clone().multiplyScalar(Math.cos(theta)).addScaledVector(side, Math.sin(theta)).normalize();
                const subLen = len * 0.55;
                const subRad = rad * 0.53;
                const subEnd = end.clone().addScaledVector(subDir, subLen);
                const replySegOrder = segOrder++;
                segments.push({ a: end, b: subEnd, r: subRad, depth: 2, segOrder: replySegOrder });
                tips.push({ p: subEnd, depth: 2.5, segOrder: replySegOrder });
              }
            }
          }
        } else {
          // === 旧 fallback: branching 値ベース (固定 30 本 tree + reveal モード yt tree 用) ===
          function branch(a, d, len, rad, depth, seed) {
            const b = a.clone().addScaledVector(d, len);
            const curSegOrder = segOrder++;
            segments.push({ a, b, r: rad, depth, segOrder: curSegOrder });
            if (depth >= 1 + Math.floor(B * 3.99) || len < 0.14) {
              tips.push({ p: b, depth: depth + 0.5, segOrder: curSegOrder });
              return;
            }
            const n = 2 + Math.floor(B * 1.99);
            const u = new THREE.Vector3().crossVectors(d, Math.abs(d.y) > 0.95 ? vec(1, 0, 0) : up).normalize();
            const v = new THREE.Vector3().crossVectors(d, u).normalize();
            for (let i = 0; i < n; i++) {
              const phase = i * 2 * Math.PI / n + rand(seed) * 2 * Math.PI;
              const theta = angle * (0.7 + rand(seed + i + 2) * 0.5);
              const side = u.clone().multiplyScalar(Math.cos(phase)).addScaledVector(v, Math.sin(phase));
              const dir = d.clone().multiplyScalar(Math.cos(theta)).addScaledVector(side, Math.sin(theta)).normalize();
              branch(b, dir, len * (0.55 + rand(seed + i) * 0.13), rad * 0.53, depth + 1, seed * 5 + i + 1);
            }
          }
          const count = Math.floor(B * 10);
          for (let i = 0; i < count; i++) {
            const level = (i + 0.8) / (count + 0.8), az = i * 2.39996;
            branch(
              vec(0, h * (0.24 + 0.72 * level), 0),
              vec(Math.cos(az) * Math.sin(angle), Math.cos(angle), Math.sin(az) * Math.sin(angle)).normalize(),
              (1.1 + 1.9 * A) * (1 - level * 0.45),
              r * 0.42 * (1 - level * 0.4),
              1, i + 11
            );
          }
        }
        // transforms 生成: 各 segment を voxel に分割、depth/segOrder/k で並び替えて成長順に並べる
        const transforms = [];
        for (const s of segments) {
          const d = s.b.clone().sub(s.a), len = d.length();
          const size = Math.max(0.085, s.r * 1.35), n = Math.min(65, Math.ceil(len / size));
          for (let k = 0; k < n; k++) {
            const t = (k + 0.5) / n, sz = Math.max(0.055, s.r * (1 - 0.52 * t) * 1.2);
            transforms.push({
              p: s.a.clone().addScaledVector(d, t),
              q: new THREE.Quaternion(),
              s: vec(sz, Math.max(sz, len / n), sz),
              depth: s.depth, segOrder: s.segOrder, k,
            });
          }
        }
        // reveal 用: 深さ → segment 順 → voxel 位置 で昇順ソート (幹→太枝→細枝 の順に可視化)
        transforms.sort((a, b) => a.depth - b.depth || a.segOrder - b.segOrder || a.k - b.k);
        // segOrder → sorted transforms[] 内の最終 index をマップ化 (線形走査、上書きで最後が残る)
        //   葉 i は親 segment の最終 voxel index 以降でのみ表示するための閾値に使う
        const segLastIdx = new Map();
        for (let i = 0; i < transforms.length; i++) segLastIdx.set(transforms[i].segOrder, i);
        // leaf を「親 segment の最終 voxel index」で昇順ソート → 枝と葉が同期して現れる
        const leafItems = tips.map((t) => ({
          p: t.p, q: new THREE.Quaternion(), s: vec(0.16, 0.16, 0.16),
          threshold: segLastIdx.has(t.segOrder) ? segLastIdx.get(t.segOrder) : 0,
        }));
        leafItems.sort((a, b) => a.threshold - b.threshold);
        leafRevealThresholds = leafItems.map((l) => l.threshold);
        function instance(geo, mat, items) {
          if (!items.length) return null;
          const mesh = new THREE.InstancedMesh(geo, mat, items.length);
          items.forEach((item, i) => {
            dummy.position.copy(item.p); dummy.quaternion.copy(item.q); dummy.scale.copy(item.s);
            dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
          });
          mesh.instanceMatrix.needsUpdate = true;
          if (typeof mesh.computeBoundingSphere === 'function') {
            try { mesh.computeBoundingSphere(); } catch (_) { mesh.frustumCulled = false; }
          } else {
            mesh.frustumCulled = false;
          }
          group.add(mesh); meshes.push(mesh);
          return mesh;
        }
        branchMesh = instance(geometry, material, transforms);
        if (cfg.leaves) leafMesh = instance(leafGeometry, leafMaterial, leafItems);
        revealTotalBranch = branchMesh ? branchMesh.count : 0;
        revealTotalLeaf   = leafMesh   ? leafMesh.count   : 0;
      }
      // reveal モード: InstancedMesh の count を比率で制御し、幹→太枝→細枝→葉 の順に段階表示
      //   ratio=0 → 何も見えない / ratio=1 → 全 voxel 可視
      //   葉は親枝 segment の最終 voxel が可視になるまで表示されない (threshold < bCount)
      function setVisibleRatio(ratio) {
        if (disposed) return;
        const r01 = Math.max(0, Math.min(1, +ratio || 0));
        const bCount = Math.floor(revealTotalBranch * r01);
        if (branchMesh) branchMesh.count = bCount;
        if (leafMesh) {
          if (r01 >= 1.0 || leafRevealThresholds.length === 0) {
            leafMesh.count = revealTotalLeaf;
          } else {
            // 二分探索: threshold < bCount となる葉の個数 (= 既に親枝が可視化された葉)
            let lo = 0, hi = leafRevealThresholds.length;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (leafRevealThresholds[mid] < bCount) lo = mid + 1; else hi = mid;
            }
            leafMesh.count = lo;
          }
        }
      }
      // reveal モードのセットアップ: 最大 branching で 1 回だけフル構築し、初期可視 voxel 数を指定
      //   戻り値 = 実際に適用された初期 ratio (呼出側で保存して成長カーブに使う)
      function setupReveal(maxBranching, initialVoxels) {
        cfg.branching = clamp(maxBranching, 0, 200);
        revealMode = true;
        rebuild();
        const total = revealTotalBranch;
        const r0 = (total > 0 && Number.isFinite(initialVoxels))
          ? Math.max(0, Math.min(1, initialVoxels / total)) : 0.05;
        setVisibleRatio(r0);
        return r0;
      }
      function getRevealTotal() { return revealTotalBranch; }
      function setValues(growth, branching) {
        if (disposed) return;
        if (!Number.isFinite(growth) || !Number.isFinite(branching)) return;
        cfg.growth = clamp(growth, 0, 200);
        cfg.branching = clamp(branching, 0, 200);
        rebuild();
      }
      // Q2: /youtube コメント → 初期枝追加 (最大 50)
      function addComment(id) {
        if (disposed) return false;
        if (!id) return false;
        if (treeData.comments.length >= MAX_COMMENTS) return false;
        if (treeData.comments.find((c) => c.id === id)) return false;    // dedupe
        treeData.comments.push({ id: String(id), seed: _strHash(id) });
        rebuild();
        return true;
      }
      // Q2: /youtube 返信 → 既存コメント枝の tip に分岐 (最大 20/親)
      //   parentId: 親コメントの id、見つからなければ orphan (スキップ)
      function addReply(replyId, parentId) {
        if (disposed) return false;
        if (!replyId || !parentId) return false;
        if (!treeData.comments.find((c) => c.id === parentId)) return false;   // orphan
        let list = treeData.replies.get(parentId);
        if (!list) { list = []; treeData.replies.set(parentId, list); }
        if (list.length >= MAX_REPLIES_PER_COMMENT) return false;
        if (list.find((r) => r.id === replyId)) return false;
        list.push({ id: String(replyId), seed: _strHash(replyId) });
        rebuild();
        return true;
      }
      function clearComments() {
        if (disposed) return;
        treeData.comments = [];
        treeData.replies = new Map();
        rebuild();
      }
      function getCommentCount() { return treeData.comments.length; }
      function getReplyCount(parentId) { return (treeData.replies.get(parentId) || []).length; }
      function setOptions(next) {
        if (disposed) return;
        Object.assign(cfg, next || {});
        material.color.set(cfg.color); leafMaterial.color.set(cfg.leafColor);
        rebuild();
      }
      function dispose() {
        if (disposed) return;
        disposed = true;
        for (const m of meshes) { group.remove(m); m.dispose(); } meshes = [];
        geometry.dispose(); leafGeometry.dispose(); material.dispose(); leafMaterial.dispose();
        group.removeFromParent();
      }
      rebuild();
      return {
        group, setValues, setOptions, dispose,
        getValues: () => Object.assign({}, cfg),
        wave: pulse,
        update: pulse ? pulse.update : (() => {}),
        play: pulse ? pulse.play : (() => {}),
        pause: pulse ? pulse.pause : (() => {}),
        stop: pulse ? pulse.stop : (() => {}),
        setPulseOptions: pulse ? pulse.setOptions : (() => {}),
        setPulseBoost: pulse ? pulse.setBoost : (() => {}),   // 案D

        // DIM 制御用 material 露出 (slot.kind=='random' で emissive を強制 OFF する用)
        material, leafMaterial,
        // Q2: /youtube 連動 API
        addComment, addReply, clearComments,
        getCommentCount, getReplyCount,
        // 案G1 (reveal): 事前フル構築 + setVisibleRatio による段階表示 (yt tree 専用)
        setupReveal, setVisibleRatio, getRevealTotal,
      };
    }

    // Landscape モジュールを先行宣言 (TDZ 回避 — _sphApplyRadius 等から参照されるため)
    //   実オブジェクトは _buildSphWorld 完了後に代入する
    let _landscape = null;

    (function _buildSphWorld() {
      const pivot = new THREE.Group();
      pivot.name = 'sph-world-root';
      pivot.visible = false;
      scene.add(pivot);
      // 球体 (地面)
      const sphereGeo = new THREE.SphereGeometry(1, 96, 64);
      const planetMat = new THREE.MeshStandardMaterial({ color: 0x203747, roughness: 1 });
      // ===== 球面侵食塗り (sphere paint) shader 拡張 =====
      //   /youtube 連動 tree 毎に根本中心から不定形領域が累積再生時間で拡大
      //   低周波 80% + 高周波 20% のノイズで有機的エッジ
      //   同色 Union / 異色 Average のブレンド
      const SPH_PAINT_MAX = 16;
      const sphPaintUniforms = {
        uPaintCount:  { value: 0 },
        uPaintCenter: { value: Array.from({length: SPH_PAINT_MAX}, () => new THREE.Vector3()) },
        uPaintColor:  { value: Array.from({length: SPH_PAINT_MAX}, () => new THREE.Vector3()) },
        uPaintRadius: { value: new Float32Array(SPH_PAINT_MAX) },
        uPaintFade:   { value: new Float32Array(SPH_PAINT_MAX) },
        uPaintSeed:   { value: new Float32Array(SPH_PAINT_MAX) },
        uPaintOverrideEnabled: { value: 0 },                 // 0=既定色 / 1=全塗り共通色上書き
        uPaintOverrideColor:   { value: new THREE.Vector3() },
        // ===== Landscape (SphericalLandscape_ThreeLayers 移植) =====
        //   河川パラメータ (緯度オフセット + 経度回転) + 領域 threshold
        //   base/rock/grass/water の 4 色を領域ごとに diffuseColor へ適用、
        //   既存 Last-wins paint shader がその上に上塗りする構造
        uLsY0:           { value: 0 },
        uLsPhi0:         { value: 0 },
        uLsRiverCutoff:  { value: 0 },    // riverScore < cutoff → water
        uLsRockCutoff:   { value: 999 },  // rockScore >= cutoff → rock (超高値で OFF)
        uLsGrassCutoff:  { value: 999 },  // rockScore >= cutoff (< rockCutoff) → grass
        uLsColorBase:    { value: new THREE.Color(0x203747) },
        uLsColorRock:    { value: new THREE.Color(0x354b5b) },
        uLsColorGrass:   { value: new THREE.Color(0x304e5b) },
        uLsColorWater:   { value: new THREE.Color(0x427d99) },
      };
      planetMat.userData.sphPaintUniforms = sphPaintUniforms;
      planetMat.onBeforeCompile = (shader) => {
        shader.uniforms.uPaintCount  = sphPaintUniforms.uPaintCount;
        shader.uniforms.uPaintCenter = sphPaintUniforms.uPaintCenter;
        shader.uniforms.uPaintColor  = sphPaintUniforms.uPaintColor;
        shader.uniforms.uPaintRadius = sphPaintUniforms.uPaintRadius;
        shader.uniforms.uPaintFade   = sphPaintUniforms.uPaintFade;
        shader.uniforms.uPaintSeed   = sphPaintUniforms.uPaintSeed;
        shader.uniforms.uPaintOverrideEnabled = sphPaintUniforms.uPaintOverrideEnabled;
        shader.uniforms.uPaintOverrideColor   = sphPaintUniforms.uPaintOverrideColor;
        // Landscape uniforms (region color injection → diffuseColor 前段で上書き)
        shader.uniforms.uLsY0          = sphPaintUniforms.uLsY0;
        shader.uniforms.uLsPhi0        = sphPaintUniforms.uLsPhi0;
        shader.uniforms.uLsRiverCutoff = sphPaintUniforms.uLsRiverCutoff;
        shader.uniforms.uLsRockCutoff  = sphPaintUniforms.uLsRockCutoff;
        shader.uniforms.uLsGrassCutoff = sphPaintUniforms.uLsGrassCutoff;
        shader.uniforms.uLsColorBase   = sphPaintUniforms.uLsColorBase;
        shader.uniforms.uLsColorRock   = sphPaintUniforms.uLsColorRock;
        shader.uniforms.uLsColorGrass  = sphPaintUniforms.uLsColorGrass;
        shader.uniforms.uLsColorWater  = sphPaintUniforms.uLsColorWater;
        // 領域色を color_fragment 段で diffuseColor へ注入 (以降の lighting / paint はそのまま動作)
        //   uniform 宣言は fragment shader 先頭にプリペンド、置換は main 内部の文のみ
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>',
          '#include <color_fragment>\n' +
          'vec3 _ls_n = normalize(vObjNormal_paint);\n' +
          'float _ls_y = _ls_n.y - uLsY0;\n' +
          'float _ls_lon = atan(_ls_n.z, _ls_n.x) + uLsPhi0;\n' +
          'float _ls_rScore = abs(_ls_y - 0.28*sin(_ls_lon*3.0) - 0.12*cos(_ls_lon*5.0));\n' +
          'float _ls_kScore = sin(_ls_n.x*13.0 + _ls_n.z*4.0) + cos(_ls_n.y*11.0 - _ls_n.z*7.0) + 0.4*sin(_ls_n.z*27.0);\n' +
          'vec3 _ls_col = uLsColorBase;\n' +
          'if (_ls_rScore <= uLsRiverCutoff)        _ls_col = uLsColorWater;\n' +
          'else if (_ls_kScore >= uLsRockCutoff)    _ls_col = uLsColorRock;\n' +
          'else if (_ls_kScore >= uLsGrassCutoff)   _ls_col = uLsColorGrass;\n' +
          'diffuseColor.rgb = _ls_col;\n'
        );
        shader.vertexShader = 'varying vec3 vObjNormal_paint;\n' + shader.vertexShader
          .replace('#include <begin_vertex>',
            '#include <begin_vertex>\nvObjNormal_paint = normalize(normal);');
        shader.fragmentShader =
          'varying vec3 vObjNormal_paint;\n' +
          'uniform float uLsY0;\n' +
          'uniform float uLsPhi0;\n' +
          'uniform float uLsRiverCutoff;\n' +
          'uniform float uLsRockCutoff;\n' +
          'uniform float uLsGrassCutoff;\n' +
          'uniform vec3 uLsColorBase;\n' +
          'uniform vec3 uLsColorRock;\n' +
          'uniform vec3 uLsColorGrass;\n' +
          'uniform vec3 uLsColorWater;\n' +
          'uniform int uPaintCount;\n' +
          'uniform vec3 uPaintCenter[' + SPH_PAINT_MAX + '];\n' +
          'uniform vec3 uPaintColor[' + SPH_PAINT_MAX + '];\n' +
          'uniform float uPaintRadius[' + SPH_PAINT_MAX + '];\n' +
          'uniform float uPaintFade[' + SPH_PAINT_MAX + '];\n' +
          'uniform float uPaintSeed[' + SPH_PAINT_MAX + '];\n' +
          'uniform int uPaintOverrideEnabled;\n' +
          'uniform vec3 uPaintOverrideColor;\n' +
          'float sphPaintHash(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }\n' +
          'float sphPaintNoise(vec3 p){\n' +
          '  vec3 i = floor(p); vec3 f = fract(p);\n' +
          '  float n000 = sphPaintHash(i + vec3(0,0,0));\n' +
          '  float n100 = sphPaintHash(i + vec3(1,0,0));\n' +
          '  float n010 = sphPaintHash(i + vec3(0,1,0));\n' +
          '  float n110 = sphPaintHash(i + vec3(1,1,0));\n' +
          '  float n001 = sphPaintHash(i + vec3(0,0,1));\n' +
          '  float n101 = sphPaintHash(i + vec3(1,0,1));\n' +
          '  float n011 = sphPaintHash(i + vec3(0,1,1));\n' +
          '  float n111 = sphPaintHash(i + vec3(1,1,1));\n' +
          '  vec3 u = f*f*(3.0-2.0*f);\n' +
          '  float nx00 = mix(n000,n100,u.x);\n' +
          '  float nx10 = mix(n010,n110,u.x);\n' +
          '  float nx01 = mix(n001,n101,u.x);\n' +
          '  float nx11 = mix(n011,n111,u.x);\n' +
          '  float nxy0 = mix(nx00,nx10,u.y);\n' +
          '  float nxy1 = mix(nx01,nx11,u.y);\n' +
          '  return mix(nxy0,nxy1,u.z);\n' +
          '}\n' +
          shader.fragmentShader.replace('#include <dithering_fragment>',
            'vec3 _objN = normalize(vObjNormal_paint);\n' +
            '// 案 ア: Last wins (新しい session が古い session を上書き、混色なし)\n' +
            'vec3 _lastColor = vec3(0.0); float _lastA = 0.0;\n' +
            'for (int i = 0; i < ' + SPH_PAINT_MAX + '; i++) {\n' +
            '  if (i >= uPaintCount) break;\n' +
            '  vec3 c = uPaintCenter[i]; float r = uPaintRadius[i]; float fd = uPaintFade[i]; float sd = uPaintSeed[i];\n' +
            '  if (r <= 0.0 || fd <= 0.0) continue;\n' +
            '  // 低周波 80% + 高周波 20% ノイズで r を変形 (案 A: 固定周波数 40 / 160、振幅 ±35%)\n' +
            '  float nLow  = sphPaintNoise(_objN * 40.0 + vec3(sd, sd * 1.7, sd * 2.3));\n' +
            '  float nHigh = sphPaintNoise(_objN * 160.0 + vec3(sd * 3.1, sd * 5.3, sd * 7.1));\n' +
            '  float nMix = nLow * 0.8 + nHigh * 0.2;\n' +
            '  float rEff = r * (0.65 + nMix * 0.7);\n' +
            '  float ang = acos(clamp(dot(_objN, c), -1.0, 1.0));\n' +
            '  float m = 1.0 - smoothstep(rEff * 0.95, rEff, ang);\n' +
            '  float a = m * fd;\n' +
            '  vec3 colUsed = (uPaintOverrideEnabled == 1) ? uPaintOverrideColor : uPaintColor[i];\n' +
            '  // alpha が閾値を越えた paint は常に上書き (時系列順の最後が勝つ)\n' +
            '  if (a > 0.01) { _lastColor = colUsed; _lastA = a; }\n' +
            '}\n' +
            'if (_lastA > 0.0) {\n' +
            '  gl_FragColor.rgb = mix(gl_FragColor.rgb, _lastColor, min(1.0, _lastA));\n' +
            '}\n' +
            '#include <dithering_fragment>');
      };
      const planet = new THREE.Mesh(sphereGeo, planetMat);
      planet.name = 'sph-planet';
      pivot.add(planet);
      // paint uniform 書込み API (slot → shader array index 対応)
      //   addSlot(key, centerVec3, colorHex, seed) / updateSlot(key, radiusRad, fade) / removeSlot(key)
      const _sphPaintSlots = new Map();   // treeId → shader index
      function _sphPaintFindFreeIndex() {
        for (let i = 0; i < SPH_PAINT_MAX; i++) {
          let used = false;
          for (const idx of _sphPaintSlots.values()) { if (idx === i) { used = true; break; } }
          if (!used) return i;
        }
        return -1;
      }
      window.__sphPaintAdd = function(key, centerN, colorHex, seed) {
        if (_sphPaintSlots.has(key)) return _sphPaintSlots.get(key);
        const idx = _sphPaintFindFreeIndex();
        if (typeof log === 'function') log('[sph-paint-add] key=' + key + ' color=#' + colorHex.toString(16).padStart(6,'0') + ' idx=' + idx + ' n=(' + centerN.x.toFixed(2) + ',' + centerN.y.toFixed(2) + ',' + centerN.z.toFixed(2) + ')', idx >= 0 ? 'ok' : 'err');
        if (idx < 0) return -1;
        _sphPaintSlots.set(key, idx);
        sphPaintUniforms.uPaintCenter.value[idx].copy(centerN);
        const r = ((colorHex >> 16) & 0xff) / 255;
        const g = ((colorHex >>  8) & 0xff) / 255;
        const b = (colorHex & 0xff) / 255;
        sphPaintUniforms.uPaintColor.value[idx].set(r, g, b);
        sphPaintUniforms.uPaintRadius.value[idx] = 0;
        sphPaintUniforms.uPaintFade.value[idx] = 1;
        sphPaintUniforms.uPaintSeed.value[idx] = seed;
        sphPaintUniforms.uPaintCount.value = Math.max(sphPaintUniforms.uPaintCount.value, idx + 1);
        return idx;
      };
      window.__sphPaintUpdate = function(key, radiusRad, fadeMul) {
        const idx = _sphPaintSlots.get(key);
        if (idx === undefined) return false;
        sphPaintUniforms.uPaintRadius.value[idx] = radiusRad;
        sphPaintUniforms.uPaintFade.value[idx] = fadeMul;
        return true;
      };
      // STYLE: 球面侵食塗りの共通色上書き (null = 既定 videoId ハッシュ色 / 数値 hex = 全塗り統一色)
      window.__setSphPaintColorOverride = function(colorHexOrNull) {
        if (colorHexOrNull === null || colorHexOrNull === undefined) {
          sphPaintUniforms.uPaintOverrideEnabled.value = 0;
          return;
        }
        const hex = Math.max(0, Math.min(0xffffff, Math.floor(colorHexOrNull)));
        const r = ((hex >> 16) & 0xff) / 255;
        const g = ((hex >>  8) & 0xff) / 255;
        const b = (hex & 0xff) / 255;
        sphPaintUniforms.uPaintOverrideColor.value.set(r, g, b);
        sphPaintUniforms.uPaintOverrideEnabled.value = 1;
      };
      window.__sphPaintRemove = function(key) {
        const idx = _sphPaintSlots.get(key);
        if (idx === undefined) return false;
        sphPaintUniforms.uPaintRadius.value[idx] = 0;
        sphPaintUniforms.uPaintFade.value[idx] = 0;
        _sphPaintSlots.delete(key);
        // uPaintCount を最大使用 index + 1 に再計算
        let maxIdx = -1;
        for (const v of _sphPaintSlots.values()) if (v > maxIdx) maxIdx = v;
        sphPaintUniforms.uPaintCount.value = maxIdx + 1;
        return true;
      };
      // ワイヤーフレーム grid
      const grid = new THREE.LineSegments(
        new THREE.WireframeGeometry(new THREE.SphereGeometry(1.002, 48, 32)),
        new THREE.LineBasicMaterial({ color: 0x365b70, transparent: true, opacity: 0.5 })
      );
      grid.name = 'sph-grid';
      pivot.add(grid);
      // TreeVoxel 30 本 (Fibonacci sphere 分布、北極周辺を除外)
      //   Q1=a 共通 growth/branching、Q2=a 全置換、Q3=a 30 本、Q5=b 0.3x scale、Q7=a 葉あり
      const up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < 30; i++) {
        const y = 1 - 2 * (i + 0.5) / 30;
        const a = i * 2.399963;
        const n = new THREE.Vector3(Math.sqrt(1 - y * y) * Math.cos(a), y, Math.sqrt(1 - y * y) * Math.sin(a));
        if (n.y > 0.98) continue;
        const tree = _createTree(THREE, { growth: _sphWorld.growth, branching: _sphWorld.branching });
        const treeGroup = tree.group;
        treeGroup.name = 'sph-tree-' + i;
        treeGroup.visible = false;      // 球体モード ON 時のみ表示
        treeGroup.scale.setScalar(_sphWorld.TREE_SCALE);
        treeGroup.quaternion.setFromUnitVectors(up, n);
        scene.add(treeGroup);
        _sphWorld.buildings.push({ handle: tree, group: treeGroup, n: n });
        // Landscape Ripple 統合: 固定 Tree は kind='fixed' として DIM registry に登録 (em=0.50)
        if (typeof _dimRegistry !== 'undefined' && _dimRegistry) {
          try { _dimRegistry.setKind(tree.material,     'fixed'); } catch (_) {}
          try { _dimRegistry.setKind(tree.leafMaterial, 'fixed'); } catch (_) {}
        }
      }
      // 専用光源
      const hemi = new THREE.HemisphereLight(0xd9f5ff, 0x243344, 0);
      hemi.name = 'sph-hemi';
      scene.add(hemi);
      const sun = new THREE.DirectionalLight(0xffffff, 0);
      sun.position.set(30, 50, 20);
      sun.name = 'sph-sun';
      scene.add(sun);
      _sphWorld.pivot = pivot; _sphWorld.planet = planet; _sphWorld.planetMat = planetMat; _sphWorld.grid = grid;
      _sphWorld.hemi = hemi; _sphWorld.sun = sun;
      // Feature 3: 星空 (THREE.Points, 200 個、独立 phase、球面 r=50 上にランダム分布)
      //   球体モード ON 時のみ可視 (sph-* prefix で _sphIsOwn 対象 → scene 退避対象外)
      const STAR_COUNT = 2000, STAR_R = 50;
      const starGeo = new THREE.BufferGeometry();
      const starPos = new Float32Array(STAR_COUNT * 3);
      const starPhase = new Float32Array(STAR_COUNT);
      for (let i = 0; i < STAR_COUNT; i++) {
        // 一様球面分布 (u ∈ [0,1], v ∈ [0,1])
        const u = Math.random(), v = Math.random();
        const theta = 2 * Math.PI * u, phi = Math.acos(2 * v - 1);
        starPos[i*3    ] = STAR_R * Math.sin(phi) * Math.cos(theta);
        starPos[i*3 + 1] = STAR_R * Math.sin(phi) * Math.sin(theta);
        starPos[i*3 + 2] = STAR_R * Math.cos(phi);
        starPhase[i] = Math.random() * Math.PI * 2;
      }
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhase, 1));
      const starMat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 } },
        vertexShader: [
          'attribute float aPhase;',
          'uniform float uTime;',
          'varying float vAlpha;',
          'void main() {',
          '  vAlpha = 0.4 + 0.6 * (0.5 + 0.5 * sin(uTime * 1.5 + aPhase));',
          '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
          '  gl_PointSize = 2.5 + vAlpha * 2.0;',
          '  gl_Position = projectionMatrix * mv;',
          '}',
        ].join('\n'),
        fragmentShader: [
          'varying float vAlpha;',
          'void main() {',
          '  vec2 c = gl_PointCoord - 0.5;',
          '  float d = length(c);',
          '  if (d > 0.5) discard;',
          '  float fade = smoothstep(0.5, 0.15, d);',
          '  gl_FragColor = vec4(1.0, 1.0, 1.0, fade * vAlpha);',
          '}',
        ].join('\n'),
        transparent: true,
        depthWrite: false,
      });
      const stars = new THREE.Points(starGeo, starMat);
      stars.name = 'sph-stars';
      stars.visible = false;    // 球体モード ON 時に可視化
      scene.add(stars);
      _sphWorld.stars = stars;
      window.__sphStarsTick = function(dt) {
        if (!stars.visible) return;
        starMat.uniforms.uTime.value += dt;
      };
      _sphApplyRadius();
      if (typeof log === 'function') log('[sph-world] built (30 trees, R=' + _sphWorld.R + ', growth=' + _sphWorld.growth + ', branching=' + _sphWorld.branching + ')', 'ok');
    })();

    function _sphApplyRadius() {
      const R = _sphWorld.R;
      if (_sphWorld.pivot) _sphWorld.pivot.scale.setScalar(R);
      for (const { group, n } of _sphWorld.buildings) {
        group.position.copy(n).multiplyScalar(R);
      }
      // Landscape: InstancedMesh の instance 位置を新 R に追従
      if (_landscape && _landscape.initialized) _landscape.repositionForRadius();
    }

    // ============================================================
    // Landscape (SphericalLandscape_ThreeLayers 移植)
    //   ・24000 サンプル (Fibonacci 螺旋、seed 決定論的) を初期化時 1 回生成
    //   ・riverScore / rockScore は riverY0, riverPhi0 に依存するため config 適用毎に再計算
    //   ・rock/grass InstancedMesh (最大 1334 / 8000) を初期化時に確保、以後 count + 行列更新のみ
    //   ・Ground shader の uniform (uLsRiverCutoff, uLsRockCutoff, uLsGrassCutoff, uLsY0, uLsPhi0) を同期
    // ============================================================
    _landscape = {
      initialized: false,
      N: 24000,
      ROCK_STRIDE: 18,
      GRASS_STRIDE: 3,
      ROCK_POOL: 1334,
      GRASS_POOL: 8000,
      samples: [],              // [{ n:Vector3, i, riverScore, rockScore, hRock, hGrass, angY }]
      rockCandidates: [],       // sample indices where i % 18 === 0
      grassCandidates: [],      // sample indices where i % 3 === 0
      rockPool: null,           // InstancedMesh
      grassPool: null,
      group: null,              // scene.add 対象の 'sph-landscape' Group
      cfg: {                    // 現在の config (サーバ値を複製)
        seed: 1, rockPct: 20, grassPct: 35, riverPct: 10, riverY0: 0, riverPhi0: 0,
      },
      _dummy: new THREE.Object3D(),
      _up: new THREE.Vector3(0, 1, 0),
    };
    // 決定論的 pseudo-random (seed 付き)
    _landscape._rand = function(i, seed) {
      const x = Math.sin((i * 127.1 + seed * 311.7)) * 43758.5453;
      return x - Math.floor(x);
    };
    // 初期化: サンプル生成 + candidate index リスト + InstancedMesh pool 確保
    _landscape.init = function() {
      if (this.initialized) return;
      const seed = this.cfg.seed;
      const N = this.N;
      for (let i = 0; i < N; i++) {
        const y = 1 - 2 * (i + 0.5) / N;
        const a = i * 2.399963;
        const s = Math.sqrt(Math.max(0, 1 - y * y));
        const n = new THREE.Vector3(s * Math.cos(a), y, s * Math.sin(a));
        const aRnd = this._rand(i + 3, seed);
        this.samples.push({
          n, i,
          riverScore: 0, rockScore: 0,
          hRock:  0.22 + aRnd * 0.85,
          hGrass: 0.10 + aRnd * 0.35,
          angY: aRnd * 6.28,
        });
        if (i % this.ROCK_STRIDE === 0)  this.rockCandidates.push(i);
        if (i % this.GRASS_STRIDE === 0) this.grassCandidates.push(i);
      }
      // InstancedMesh pool 確保
      const rockGeo  = new THREE.IcosahedronGeometry(1, 0);
      const grassGeo = new THREE.BoxGeometry(1, 1, 1);
      const rockMat  = new THREE.MeshStandardMaterial({ color: 0x40586a, flatShading: true, roughness: 1 });
      const grassMat = new THREE.MeshStandardMaterial({ color: 0x507784, roughness: 1 });
      // Landscape Ripple: 動画 Tree の ripple に連動して草/岩を円形発光させる GPU モジュールを attach
      //   (既存の onBeforeCompile = landscape color 注入 と連結、破壊しない)
      //   strength uniform (intensity 1.0) を保持 → STYLE から変更可能
      if (typeof window.createLandscapeRipple === 'function') {
        try {
          if (!window.__landscapeRipple) window.__landscapeRipple = window.createLandscapeRipple(THREE, 8);
          this._lr = window.__landscapeRipple;
          // 案D: attach は {strength, boost} を返す。rock=1.8 / grass=2.2 を初期値 (後で styleConfig で上書き可)
          this._lrRockRefs  = this._lr.attach(rockMat,  1.0, 1.8);
          this._lrGrassRefs = this._lr.attach(grassMat, 1.0, 2.2);
          // 旧 API 互換 (既存参照先)
          this._lrRockStrength  = this._lrRockRefs.strength;
          this._lrGrassStrength = this._lrGrassRefs.strength;
        } catch (e) {
          if (typeof log === 'function') log('[landscape-ripple] attach err: ' + (e && e.message), 'err');
        }
      }
      this.rockPool  = new THREE.InstancedMesh(rockGeo,  rockMat,  this.ROCK_POOL);
      this.grassPool = new THREE.InstancedMesh(grassGeo, grassMat, this.GRASS_POOL);
      this.rockPool.name  = 'sph-landscape-rock';
      this.grassPool.name = 'sph-landscape-grass';
      this.rockPool.count = 0;
      this.grassPool.count = 0;
      this.rockPool.frustumCulled = false;
      this.grassPool.frustumCulled = false;
      // Group (sph- prefix で _sphIsOwn 対象 → 球体モード外では非表示)
      this.group = new THREE.Group();
      this.group.name = 'sph-landscape';
      this.group.add(this.rockPool);
      this.group.add(this.grassPool);
      this.group.visible = !!(_sphWorld && _sphWorld.active);
      scene.add(this.group);
      this.initialized = true;
      // 初期 apply (サーバ値待ちだが、デフォルト seed/rockPct/grassPct/riverPct でレイアウト構築)
      this.apply(this.cfg);
      if (typeof log === 'function') log('[landscape] init N=' + N + ' rockPool=' + this.ROCK_POOL + ' grassPool=' + this.GRASS_POOL, 'ok');
    };
    // riverScore / rockScore の再計算 (y0/phi0 変動時のみ必要、効率のため分離)
    _landscape._recomputeScores = function() {
      const y0 = this.cfg.riverY0;
      const phi0 = this.cfg.riverPhi0;
      for (const s of this.samples) {
        const n = s.n;
        const yR = n.y - y0;
        const lonR = Math.atan2(n.z, n.x) + phi0;
        s.riverScore = Math.abs(yR - 0.28 * Math.sin(lonR * 3) - 0.12 * Math.cos(lonR * 5));
        s.rockScore  = Math.sin(n.x * 13 + n.z * 4) + Math.cos(n.y * 11 - n.z * 7) + 0.4 * Math.sin(n.z * 27);
      }
    };
    // apply: 全 config を適用 (shader uniform + instance 行列 pack)
    _landscape.apply = function(cfg) {
      if (!this.initialized) { Object.assign(this.cfg, cfg); return; }
      const needsRecompute = (cfg.riverY0 !== this.cfg.riverY0) || (cfg.riverPhi0 !== this.cfg.riverPhi0)
        || (this.samples.length && this.samples[0].riverScore === 0 && cfg.riverPct > 0);
      Object.assign(this.cfg, cfg);
      this._recomputeScores();
      // threshold 計算
      const N = this.N;
      const nr = Math.round(N * this.cfg.rockPct / 100);
      const ng = Math.round(N * this.cfg.grassPct / 100);
      const nw = Math.round(N * this.cfg.riverPct / 100);
      let riverCutoff = -1;
      let rockCutoff  = 999;    // 誰も超えない閾値 = rock OFF
      let grassCutoff = 999;    // 同上 = grass OFF
      if (nw > 0) {
        const sortedRiver = this.samples.slice().sort((a, b) => a.riverScore - b.riverScore);
        riverCutoff = sortedRiver[nw - 1].riverScore;
      }
      if (nr > 0 || ng > 0) {
        // river 域以外を rockScore 降順で選抜
        const land = this.samples.filter((s) => s.riverScore > riverCutoff).sort((a, b) => b.rockScore - a.rockScore);
        if (nr > 0 && nr - 1 < land.length) rockCutoff = land[nr - 1].rockScore;
        if (ng > 0 && nr + ng - 1 < land.length) grassCutoff = land[nr + ng - 1].rockScore;
        else if (ng > 0 && land.length > nr) grassCutoff = land[land.length - 1].rockScore - 1e-6;
      }
      // shader uniform 更新
      const u = _sphWorld.planetMat && _sphWorld.planetMat.userData && _sphWorld.planetMat.userData.sphPaintUniforms;
      if (u) {
        u.uLsY0.value          = this.cfg.riverY0;
        u.uLsPhi0.value        = this.cfg.riverPhi0;
        u.uLsRiverCutoff.value = riverCutoff;
        u.uLsRockCutoff.value  = rockCutoff;
        u.uLsGrassCutoff.value = grassCutoff;
      }
      // Instance 行列 pack: rock
      this._packInstances(this.rockPool, this.rockCandidates, true,  riverCutoff, rockCutoff, 999);
      // Instance 行列 pack: grass (rockScore ∈ [grassCutoff, rockCutoff))
      this._packInstances(this.grassPool, this.grassCandidates, false, riverCutoff, grassCutoff, rockCutoff);
      if (typeof log === 'function') log('[landscape] apply rock=' + this.rockPool.count + '/' + this.ROCK_POOL
        + ' grass=' + this.grassPool.count + '/' + this.GRASS_POOL
        + ' thresholds riverC=' + riverCutoff.toFixed(3) + ' rockC=' + rockCutoff.toFixed(3) + ' grassC=' + grassCutoff.toFixed(3), 'ok');
    };
    // _packInstances: 候補配列からリージョン条件に合うものを先頭詰めで slot[0..count-1] に書き込み
    //   isRock: true → scale/orient は rock、false → grass
    //   領域条件: riverScore > riverCutoff (= 河川外) かつ rockScore ∈ [loCutoff, hiCutoff)
    _landscape._packInstances = function(pool, candidates, isRock, riverCutoff, loCutoff, hiCutoff) {
      const R = _sphWorld.R;
      const d = this._dummy;
      const up = this._up;
      let slot = 0;
      const maxSlots = isRock ? this.ROCK_POOL : this.GRASS_POOL;
      // Q2: 北極 (0,1,0) を中心とする球面弧内は spawn 不可
      //   rock: 5m、grass: 2m (rock のみ広めに除外)
      //   cos(arc/R) = 閾値。sample.n.y >= この値なら deadzone 内
      const SPAWN_DEADZONE_ARC = isRock ? 5.0 : 2.0;
      const deadzoneCosThresh = Math.cos(SPAWN_DEADZONE_ARC / R);
      for (const idx of candidates) {
        if (slot >= maxSlots) break;
        const s = this.samples[idx];
        if (s.n.y >= deadzoneCosThresh) continue;            // 北極 deadzone 内は除外
        if (s.riverScore <= riverCutoff) continue;           // river 域は除外
        if (s.rockScore < loCutoff || s.rockScore >= hiCutoff) continue;  // 領域 score 条件
        const h = isRock ? s.hRock : s.hGrass;
        d.quaternion.setFromUnitVectors(up, s.n);
        d.rotateY(s.angY);
        d.position.copy(s.n).multiplyScalar(R + h * (isRock ? 0.65 : 0.5));
        if (isRock) d.scale.set(h * 1.25, h, h * 0.9);
        else        d.scale.set(0.045, h, 0.045);
        d.updateMatrix();
        pool.setMatrixAt(slot, d.matrix);
        slot++;
      }
      pool.count = slot;
      pool.instanceMatrix.needsUpdate = true;
    };
    // R 変更時: instance の position のみ更新 (score / 候補集合は不変)
    _landscape.repositionForRadius = function() {
      if (!this.initialized) return;
      // 現在 pack されている instance の順序を再現するため apply(this.cfg) を呼び直す
      //   (pack 順序は candidates 順 + score 条件で決まり、R には非依存)
      this.apply(this.cfg);
    };
    // Shader 用 clamp (サーバ受信 config のフォールバック)
    _landscape.applyFromConfig = function(data) {
      if (!data) return;
      const cfg = { ...this.cfg };
      if (typeof data.seed      === 'number') cfg.seed      = data.seed;
      if (typeof data.rockPct   === 'number') cfg.rockPct   = Math.max(0, Math.min(100, data.rockPct));
      if (typeof data.grassPct  === 'number') cfg.grassPct  = Math.max(0, Math.min(100, data.grassPct));
      if (typeof data.riverPct  === 'number') cfg.riverPct  = Math.max(0, Math.min(100, data.riverPct));
      if (typeof data.riverY0   === 'number') cfg.riverY0   = Math.max(-0.6, Math.min(0.6, data.riverY0));
      if (typeof data.riverPhi0 === 'number') cfg.riverPhi0 = Math.max(-Math.PI, Math.min(Math.PI, data.riverPhi0));
      this.apply(cfg);
    };
    // 可視性 (球体モード ON/OFF 連動)
    _landscape.setVisible = function(on) {
      if (!this.initialized) return;
      if (this.group) this.group.visible = !!on;
    };
    // 初期化は _buildSphWorld 完了後に実行 (planetMat が必要)
    try { _landscape.init(); } catch (e) {
      if (typeof log === 'function') log('[landscape] init error: ' + (e && e.message), 'err');
    }
    window.__landscape = _landscape;   // デバッグ用

    // 木の成長度 / 分岐度 を全 30 本に反映 (debounce 200ms)
    let _sphTreeRebuildTimer = null;
    function _sphRebuildTreesDebounced() {
      if (_sphTreeRebuildTimer) clearTimeout(_sphTreeRebuildTimer);
      _sphTreeRebuildTimer = setTimeout(() => {
        _sphTreeRebuildTimer = null;
        for (const { handle } of _sphWorld.buildings) {
          try { handle.setValues(_sphWorld.growth, _sphWorld.branching); } catch (_) {}
        }
        if (typeof log === 'function') log('[sph-world] trees rebuilt (growth=' + _sphWorld.growth + ', branching=' + _sphWorld.branching + ')', 'ok');
      }, 200);
    }
    window.__setSphGrowth = function(v) {
      _sphWorld.growth = Math.max(0, Math.min(200, +v || 0));
      _sphRebuildTreesDebounced();
    };
    window.__setSphBranching = function(v) {
      _sphWorld.branching = Math.max(0, Math.min(100, +v || 0));
      _sphRebuildTreesDebounced();
    };
    // 案D: Tree Pulse BOOST (全 Tree に反映 — 固定 30 本 + 動的プール)
    window.__treePulseBoost = 3.0;
    window.__setTreePulseBoost = function(v) {
      const b = Math.max(0, Math.min(10, +v || 0));
      window.__treePulseBoost = b;
      try {
        // 固定 30 本 (buildings)
        if (_sphWorld && Array.isArray(_sphWorld.buildings)) {
          for (const t of _sphWorld.buildings) {
            if (t && t.handle && t.handle.setPulseBoost) t.handle.setPulseBoost(b);
          }
        }
        // 動的プール (yt + random)
        if (typeof _sphVideoTrees !== 'undefined' && Array.isArray(_sphVideoTrees)) {
          for (const slot of _sphVideoTrees) {
            if (slot && slot.handle && slot.handle.setPulseBoost) slot.handle.setPulseBoost(b);
          }
        }
      } catch (_) {}
    };

    // ===== 球体モード 動的 TreeVoxel プール (N=5) =====
    //   /youtube 入室時に 1 本ずつスポーン (視線方向の球面上)
    //   仕様: Q1=5 / Q2=θ∈[15°, 60°], Δ∈±30° / Q3=固定 growth150, branching15
    //         Q4=master 計算 → サーバー経由 absolute / Q5=scale 0→1 / Q6=socket 切断時 fade-out
    //         Q7=既存 30 本と独立 / Q8=常駐
    // 案G1 reveal モード パラメータ (yt tree のみ、最大 branching=131 で事前フル構築)
    //   REVEAL_MAX_COMMENTS=10 でフル成長 (ratio=1.0)、以降のコメントは voxel 増加なし (Q2=a)
    //   初期可視 voxel = REVEAL_INITIAL_VOXELS (= 15、trunk 根本のみ)
    //   成長カーブ = 二次関数: ratio(N) = r0 + (1 - r0) * (N / REVEAL_MAX_COMMENTS)^2
    const REVEAL_MAX_COMMENTS  = 10;
    const REVEAL_INITIAL_VOXELS = 15;

    const SPH_VT_POOL_SIZE = 15;    // Q2=a: 5 → 15 拡張 (yt + random 混在対応)
    const SPH_VT_SCALE = 0.5;            // 動的 tree のスケール (固定 30 本の 0.3 より少し大)
    const SPH_VT_FADE_IN_SEC = 0.5;      // scale 0→1
    const SPH_VT_FADE_OUT_SEC = 1.0;     // scale 1→0
    const _sphVideoTrees = [];           // [{ handle, group, state, birthT, fadeStartT, curScale }]

    (function _buildSphVideoTreePool() {
      for (let i = 0; i < SPH_VT_POOL_SIZE; i++) {
        // 動的 tree は wave を attach して pulse アニメ対応
        const tree = _createTree(THREE, { growth: 150, branching: 11, wave: {} });
        // VerticalPop wrap: fade-in を VerticalPop の Y-axis overshoot に置換
        //   tree.group 本体に SPH_VT_SCALE を適用 → wrap group (= pop.group) 側の scale は (1,1,1) 基準
        //   fade-out は wrap group に uniform scale で適用 (従来通り 1→0)
        tree.group.scale.setScalar(SPH_VT_SCALE);
        // anchor: 'pivot' → tree の local y=0 (トランク根元) を球面接地点として維持
        //   (bottom 補正を行うとボクセル箱の負 y 突出分だけ浮いてしまうため)
        const pop = _createVerticalPop(THREE, tree.group, { duration: 900, overshoot: 2.6, anchor: 'pivot' });
        const g = pop.group;
        g.name = 'sph-video-tree-' + i;
        g.visible = false;
        scene.add(g);
        // Feature 4: tree 下部の ripple (半径 3m、球面投影モード = 輪が球面に沿って広がる)
        //   sphereR を渡すと vertex shader が球面上に射影 + fragment で連続輪 (グリッド解除)
        const ripple = _createRippleRing({
          maxRadius: 8, speed: 2, width: 0.6, color: 0xa8d8ff,
          interval: 4.15,          // Landscape Ripple 統合: max(1.14, 8/2+0.15)=4.15s で波の重複防止
          sphereR: _sphWorld.R,    // 球体半径を渡す → 球面投影モード有効化
        });
        ripple.mesh.name = 'sph-vt-ripple-' + i;
        ripple.mesh.renderOrder = 12;
        ripple.mesh.visible = false;
        scene.add(ripple.mesh);
        // ===== 時刻パネル (2 枚、tree に紐付き) =====
        //   panelPlayTime : /youtube 再生中の時間経過 (M:SS or H:MM:SS)
        //   panelSignIn   : /home サインイン時刻 (HH:MM:SS)
        //   両方 viewerEye (wall-box 中心) 方向を向く。overview 中は非表示。
        //   CanvasTexture + PlaneGeometry(0.3×0.08) + DoubleSide 両面可視化。
        const _mkPanel = (initialText, kind, scale = 1) => {
          const canvas = document.createElement('canvas');
          canvas.width = 384; canvas.height = 96;    // 4:1 比率、PlaneGeometry と整合
          const ctx = canvas.getContext('2d');
          const tex = new THREE.CanvasTexture(canvas);
          tex.anisotropy = 4;
          const mat = new THREE.MeshBasicMaterial({
            map: tex, transparent: true, side: THREE.DoubleSide,
            depthWrite: false, depthTest: false,   // オクルージョン無視で常に最前面描画
          });
          const geo = new THREE.PlaneGeometry(0.3 * scale, 0.08 * scale);
          const mesh = new THREE.Mesh(geo, mat);
          mesh.name = 'sph-vt-panel-' + kind + '-' + i;
          mesh.visible = false;
          mesh.renderOrder = 15;
          const draw = (text) => {
            ctx.clearRect(0, 0, 384, 96);
            // 背景 (半透明ピル)
            ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
            ctx.beginPath();
            const r = 30;
            ctx.moveTo(r, 0); ctx.lineTo(384 - r, 0); ctx.quadraticCurveTo(384, 0, 384, r);
            ctx.lineTo(384, 96 - r); ctx.quadraticCurveTo(384, 96, 384 - r, 96);
            ctx.lineTo(r, 96); ctx.quadraticCurveTo(0, 96, 0, 96 - r);
            ctx.lineTo(0, r); ctx.quadraticCurveTo(0, 0, r, 0);
            ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.font = 'bold 56px system-ui,sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(text, 192, 48);
            tex.needsUpdate = true;
          };
          draw(initialText);
          return { mesh, canvas, ctx, tex, draw };
        };
        const panelPlay   = _mkPanel('+0:00',   'play');
        const panelSignIn = _mkPanel('00:00', 'signin', 2);   // サインイン時刻は 2 倍サイズ
        scene.add(panelPlay.mesh);
        scene.add(panelSignIn.mesh);

        _sphVideoTrees.push({
          handle: tree, group: g, pop: pop, ripple: ripple,
          panelPlay, panelSignIn,
          signInTime: null,        // epoch ms (null = 非表示)
          currentPlayTime: 0,      // sec
          state: 'free',        // 'free' | 'fade-in' (= popping) | 'active' | 'fade-out'
          birthT: 0, fadeStartT: 0, curScale: 0,
          kind: 'yt',           // 'yt' | 'random'
          videoId: null, treeId: null,
          // 球面侵食塗り (sphere paint) 状態 — 多 session 対応 (動画切替で新 session 追加)
          paint: {
            normal: new THREE.Vector3(),   // 球面 obj space 中心 normal (spawn 時にコピー)
            sessions: [],                  // [{ key, vid, color, seed, localStartAcc, localStartT, playing, fadeStartT, registered }]
          },
        });
      }
      if (typeof log === 'function') log('[sph-vt-pool] initialized N=' + SPH_VT_POOL_SIZE + ' (tree + ripple)', 'ok');
    })();

    // 球体モード: master が /youtube 入室受信時に呼ぶ座標計算 → tree-spawn-sphere emit
    //   自身の normal + forward を基に角度 θ (15〜60°) + Δ (±30°) 回転で新 normal を算出
    function _sphComputeSpawnNormal() {
      const n0 = _sphWorld.normal.clone();
      const fwd = _sphWorld.forward.clone();
      const axis = new THREE.Vector3().crossVectors(n0, fwd).normalize();
      if (axis.lengthSq() < 1e-6) return n0;    // forward が normal と並行なら中心に
      const theta = THREE.MathUtils.degToRad(15 + Math.random() * 45);    // 15〜60°
      const deltaYaw = THREE.MathUtils.degToRad((Math.random() - 0.5) * 60); // ±30°
      const n1 = n0.clone().applyAxisAngle(axis, theta);
      n1.applyAxisAngle(n0, deltaYaw);
      return n1.normalize();
    }

    // 全クライアントで共通に呼ばれるスポーンロジック (絶対座標 + treeId 受信)
    window.__sphVideoTreeSpawn = function(data) {
      if (window.__sceneMode !== 'sphere') return;
      if (!data || typeof data.nx !== 'number' || typeof data.ny !== 'number' || typeof data.nz !== 'number') return;
      const treeId = (typeof data.treeId === 'string') ? data.treeId : null;
      // 同一 treeId が既にアクティブなら重複スポーンを防ぐ (resync 時の冪等性)
      if (treeId) {
        const existing = _sphVideoTrees.find(t => t.treeId === treeId && (t.state === 'fade-in' || t.state === 'active'));
        if (existing) return;
      }
      const n = new THREE.Vector3(data.nx, data.ny, data.nz).normalize();
      // プール空きを探す、無ければ 'active' で最も古いものを置換
      let slot = _sphVideoTrees.find(t => t.state === 'free');
      if (!slot) {
        slot = _sphVideoTrees.reduce((o, t) => (o && o.birthT < t.birthT) ? o : t, _sphVideoTrees[0]);
        slot.state = 'free';   // 即時再利用 (fade-out 中でも OK)
      }
      const growth = (typeof data.growth === 'number') ? data.growth : 150;
      const branching = (typeof data.branching === 'number') ? data.branching : 11;
      const kindForBuild = (data.kind === 'random') ? 'random' : 'yt';
      // 案G1: yt tree は spawn 時に最大 branching=131 でフル構築 (voxel ~89K を 1 回だけ生成) し、
      //   初期 ratio = REVEAL_INITIAL_RATIO で表示。以降コメント 1 件ごとに ratio を +REVEAL_PER_COMMENT
      //   random tree は従来どおり setValues で完全可視
      if (kindForBuild === 'yt' && slot.handle.setupReveal) {
        try {
          slot.handle.setValues(growth, 131);   // growth は維持、branching は最大値で構築
          const r0 = slot.handle.setupReveal(131, REVEAL_INITIAL_VOXELS);
          slot.commentCount = 0;
          slot.revealInitialRatio = r0;         // 二次関数カーブの底値として保存
        } catch (_) { try { slot.handle.setValues(growth, branching); } catch (__) {} }
      } else {
        try { slot.handle.setValues(growth, branching); } catch (_) {}
      }
      const R = _sphWorld.R;
      const up = new THREE.Vector3(0, 1, 0);
      slot.group.position.copy(n).multiplyScalar(R);
      slot.group.quaternion.setFromUnitVectors(up, n);
      slot.group.visible = true;
      // VerticalPop: Y 軸 overshoot ease で spawn (XYZ 均等 scale は 1,1,1 を保ち、pop が scale.y を駆動)
      if (slot.pop && slot.pop.play) {
        try { slot.pop.play(performance.now()); } catch (_) {}
      }
      slot.state = 'fade-in';   // = pop playing phase
      slot.birthT = performance.now() / 1000;
      slot.fadeStartT = slot.birthT;
      slot.curScale = 1;        // wrap group の均等 scale は 1 固定 (fade-out で 1→0)
      slot.treeId = treeId;
      slot.videoId = (typeof data.videoId === 'string') ? data.videoId : null;
      slot.kind = (data.kind === 'random') ? 'random' : 'yt';
      // Landscape Ripple 統合 (Q4=①, Q8): kind 別 emissive を設定。random exempt 解除。
      //   仕様 em: 固定=.50 / 動画=.35 / random=.50 (ここでは yt or random を設定、固定 tree は別経路)
      if (typeof _dimRegistry !== 'undefined' && _dimRegistry && slot.handle) {
        try { _dimRegistry.setExempt(slot.handle.material,     false); } catch (_) {}
        try { _dimRegistry.setExempt(slot.handle.leafMaterial, false); } catch (_) {}
        try { _dimRegistry.setKind(slot.handle.material,     slot.kind); } catch (_) {}
        try { _dimRegistry.setKind(slot.handle.leafMaterial, slot.kind); } catch (_) {}
      }
      // sphere paint: 位置 normal を記録。session 配列は空初期化 (新動画開始時に push される)
      if (slot.paint) {
        slot.paint.normal.copy(n);
        // 既存 session があれば shader slot を全解放してから配列をクリア (slot 再利用)
        if (slot.paint.sessions.length > 0 && typeof window.__sphPaintRemove === 'function') {
          for (const s of slot.paint.sessions) {
            if (s.registered) { try { window.__sphPaintRemove(s.key); } catch (_) {} }
          }
        }
        slot.paint.sessions.length = 0;
      }
      // pulse 色: random → data.color、yt → videoId ハッシュ
      //   案U1: 代表色を slot.pulseColor に保存。床面侵食もこの値を参照 → 同一 Tree 内で完全統一
      let pulseColor = null;
      if (slot.kind === 'random' && typeof data.color === 'number') {
        pulseColor = data.color;
      } else if (slot.videoId && typeof window.__radialColorFromVideoId === 'function') {
        try { pulseColor = window.__radialColorFromVideoId(slot.videoId); } catch (_) {}
      }
      slot.pulseColor = (pulseColor !== null) ? pulseColor : 0xffffff;
      if (slot.handle.setPulseOptions && pulseColor !== null) {
        try { slot.handle.setPulseOptions({ color: pulseColor }); } catch (_) {}
      }
      // Feature 4: ripple を tree と同じ球面位置+接線向きに配置
      //   random: 即座に visible + pulse 開始 (常時 ON)
      //   yt    : play 時に visible 化 (video 連動)
      if (slot.ripple && slot.ripple.mesh) {
        slot.ripple.mesh.position.copy(n).multiplyScalar(R + 0.02);
        slot.ripple.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        slot.ripple.mesh.visible = (slot.kind === 'random');   // random は即可視
        if (pulseColor !== null) {
          try { slot.ripple.material.uniforms.uColor.value.setHex(pulseColor); } catch (_) {}
        }
      }
      // パネル配置 + メタデータ適用
      slot.signInTime      = (typeof data.signInTime === 'number' && data.signInTime > 0) ? data.signInTime : null;
      slot.currentPlayTime = (typeof data.currentPlayTime === 'number') ? data.currentPlayTime : 0;
      // ripple 端付近: tree 位置から ripple 半径 (3m) 方向へオフセット。球面接線 (tangent) 方向に任意の 1 本選ぶ。
      //   tangent = (任意の world 軸と n の cross で接線取得)
      const _refUp = (Math.abs(n.y) > 0.9) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const _tan = new THREE.Vector3().crossVectors(_refUp, n).normalize();
      const treeBase = n.clone().multiplyScalar(R);
      if (slot.panelPlay && slot.panelPlay.mesh) {
        // ripple 端付近: tree 位置 + 接線方向 2.6m + 法線方向 0.1m 上
        const p = treeBase.clone().addScaledVector(_tan, 2.6).addScaledVector(n, 0.10);
        slot.panelPlay.mesh.position.copy(p);
        slot.panelPlay.mesh.visible = true;    // 全 tree で可視化 (tick で時刻を更新)
        slot.panelPlay._lastSec = -1;          // 強制再描画
        slot.panelPlay.draw('+0:00');
      }
      if (slot.panelSignIn && slot.panelSignIn.mesh) {
        // tree 頂点付近: tree base + 法線方向 5.5m (概ね tree 高さ)
        const p = treeBase.clone().addScaledVector(n, 5.5);
        slot.panelSignIn.mesh.position.copy(p);
        // Q3: signInTime が無い場合はクライアント側で現在時刻をフォールバック
        //     (サーバ側でも Date.now() を注入するため、通常はサーバ時刻が入る)
        const t = slot.signInTime || Date.now();
        const d = new Date(t);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        slot.panelSignIn.draw(hh + ':' + mm);   // Q3-C: HH:MM 形式 (秒を除く)
        slot.panelSignIn.mesh.visible = true;
      }
      // random: pulse 機能を削除 (ユーザ指定: 自動発生 Tree はパルス無し)
      //   handle.play は呼ばず、ripple uTime もリセットしない
      if (typeof log === 'function') log('[sph-vt] spawn id=' + (treeId||'(none)') + ' vid=' + (slot.videoId||'(none)') + ' @(' + n.x.toFixed(2) + ',' + n.y.toFixed(2) + ',' + n.z.toFixed(2) + ') growth=' + growth + ' branching=' + branching, 'ok');
    };

    // videoId で特定して tree.pulse を play/pause
    //   完全一致 (spawn 時 videoId 紐付け済) を優先、無ければ最新 active tree を使用し videoId を紐付ける
    window.__sphVideoTreePlayById = function(videoId) {
      if (!videoId) return;
      let target = _sphVideoTrees.find(t => t.videoId === videoId && t.state !== 'free' && t.kind !== 'random');
      if (!target) {
        const actives = _sphVideoTrees.filter(t => t.state !== 'free' && t.kind !== 'random');
        if (actives.length === 0) return;
        actives.sort((a, b) => b.birthT - a.birthT);
        target = actives[0];
        target.videoId = videoId;   // 遅延紐付け
      }
      // pulse 色を videoId ハッシュ色に更新 (Q3=b)
      if (target.handle && target.handle.setPulseOptions && typeof window.__radialColorFromVideoId === 'function') {
        try {
          const c = window.__radialColorFromVideoId(videoId);
          target.handle.setPulseOptions({ color: c });
        } catch (_) {}
      }
      if (target.handle && target.handle.play) {
        // Q1-β: play 時に Pulse の uTime を 0 リセット (ripple と帯発生タイミング同期)
        try { if (target.handle.stop) target.handle.stop(); } catch (_) {}   // uTime=0 + pwEnabled=0
        target.handle.play();                                                // pwEnabled=1 で再開
        // Feature 4: ripple 可視化 + 色更新 + uTime=0 リセット
        if (target.ripple && target.ripple.mesh) {
          target.ripple.mesh.visible = true;
          target.ripple.material.uniforms.uTime.value = 0;                   // Q1-β: ripple uTime リセット
          if (typeof window.__radialColorFromVideoId === 'function') {
            try {
              const c = window.__radialColorFromVideoId(videoId);
              target.ripple.material.uniforms.uColor.value.setHex(c);
            } catch (_) {}
          }
        }
        if (typeof log === 'function') log('[sph-vt] pulse+ripple play vid=' + videoId + ' treeId=' + (target.treeId||'(none)') + ' (uTime reset)', 'ok');
      }
    };
    window.__sphVideoTreePauseById = function(videoId) {
      if (!videoId) return;
      const target = _sphVideoTrees.find(t => t.videoId === videoId && t.kind !== 'random' && t.handle && t.handle.pause);
      if (target) {
        target.handle.pause();
        // Feature 4: ripple 非表示 (Q4-D=a は同時発火 OK = pulse と独立。ここでは pulse 停止と同時に ripple も停止)
        if (target.ripple && target.ripple.mesh) target.ripple.mesh.visible = false;
        if (typeof log === 'function') log('[sph-vt] pulse pause vid=' + videoId, 'ok');
      }
    };

    // Pulse の時刻進行 (全動的 tree に dt を渡す) + ripple も同時 update
    window.__sphVideoTreePulseTick = function(dt) {
      if (window.__sceneMode !== 'sphere') {
        // sphere モード外では ripple sync リセット (草/岩発光を停止)
        if (_landscape && _landscape._lr) { try { _landscape._lr.sync([]); } catch (_) {} }
        return;
      }
      for (const t of _sphVideoTrees) {
        if (t.state === 'free') continue;
        if (t.handle && t.handle.update) t.handle.update(dt);
        // Feature 4: ripple の時刻進行 (visible な場合のみ)
        if (t.ripple && t.ripple.mesh && t.ripple.mesh.visible) t.ripple.update(dt);
      }
      // Landscape Ripple: 動画 Tree (yt kind) の active ripple を sync → 草/岩が同心円で発光
      //   random tree は spec により対象外 (grass/rock glow は動画連動のみ)
      if (_landscape && _landscape._lr) {
        try {
          const actives = _sphVideoTrees.filter((t) =>
            t.state !== 'free' && t.kind !== 'random' &&
            t.ripple && t.ripple.mesh && t.ripple.mesh.visible
          ).map((t) => t.ripple);
          _landscape._lr.sync(actives);
        } catch (_) {}
      }
    };

    // treeId の ripple を指定色で 1 周期フラッシュ (channel-like / x-like / x-repost)
    //   Q1=a: 発起者 yt tree のみ / Q2=a: 既存 ripple リセット + 色一時変更 / Q4=a: 1 周期 (~4.15s) で元色に戻す
    window.__sphVideoTreeFlashRipple = function(treeId, colorHex) {
      if (!treeId || typeof colorHex !== 'number') return;
      const t = _sphVideoTrees.find((s) => s.treeId === treeId && s.state !== 'free' && s.kind !== 'random');
      if (!t || !t.ripple || !t.ripple.mesh || !t.ripple.material) return;
      try {
        // 元色 (slot.pulseColor) を保存。Q6=a 準拠で tree 不在時は呼ばれない
        const baseColor = (typeof t.pulseColor === 'number') ? t.pulseColor : 0xffffff;
        const uColor = t.ripple.material.uniforms.uColor;
        const uInterval = t.ripple.material.uniforms.uInterval ? t.ripple.material.uniforms.uInterval.value : 4.15;
        // 以前のフラッシュが進行中ならタイマ cancel
        if (t._flashRestoreTimer) { try { clearTimeout(t._flashRestoreTimer); } catch (_) {} t._flashRestoreTimer = null; }
        // ripple 一時可視化 (yt tree で video 未再生のケースにも対応)
        const prevVisible = t.ripple.mesh.visible;
        t.ripple.mesh.visible = true;
        // uTime=0 で新しいリング発生 + 色を指定色に差替
        t.ripple.material.uniforms.uTime.value = 0;
        uColor.value.setHex(colorHex);
        const durationMs = Math.max(500, uInterval * 1000);
        t._flashRestoreTimer = setTimeout(() => {
          try {
            uColor.value.setHex(baseColor);
            if (!prevVisible) t.ripple.mesh.visible = false;
          } catch (_) {}
          t._flashRestoreTimer = null;
        }, durationMs);
        if (typeof log === 'function') log('[tree-flash] treeId=' + treeId + ' color=#' + colorHex.toString(16).padStart(6,'0') + ' dur=' + durationMs + 'ms', 'ok');
      } catch (_) {}
    };

    // Q2 本格実装: treeId で tree を特定して addComment / addReply 呼出
    //   旧 __sphVideoTreeBranchAdd は廃止 (branching++ ロジック完全撤去)
    window.__sphVideoTreeAddComment = function(treeId, commentId) {
      if (window.__sceneMode !== 'sphere') {
        if (typeof log === 'function') log('[sph-vt-cm] skip: sceneMode=' + window.__sceneMode, 'warn');
        return;
      }
      if (!treeId || !commentId) {
        if (typeof log === 'function') log('[sph-vt-cm] skip: treeId/commentId empty', 'warn');
        return;
      }
      const target = _sphVideoTrees.find(t => t.treeId === treeId && t.state !== 'free');
      if (!target) {
        if (typeof log === 'function') log('[sph-vt-cm] skip: tree not found treeId=' + treeId, 'warn');
        return;
      }
      if (target.kind === 'random') {
        if (typeof log === 'function') log('[sph-vt-cm] skip: random tree treeId=' + treeId, 'warn');
        return;
      }
      try {
        // 案G1: reveal モード — rebuild せず setVisibleRatio で count を増やすだけ (O(1) コスト)
        //   二次関数カーブ: ratio(N) = r0 + (1 - r0) * (N / REVEAL_MAX_COMMENTS)^2
        //   r0 = spawn 時の初期 ratio (= 15 voxel / 総 voxel)
        //   N >= REVEAL_MAX_COMMENTS で ratio = 1.0 固定 (Q2=a: voxel 変化なし)
        target.commentCount = (target.commentCount || 0) + 1;
        const r0 = (typeof target.revealInitialRatio === 'number') ? target.revealInitialRatio : 0.0;
        const n = Math.min(REVEAL_MAX_COMMENTS, target.commentCount);
        const t = n / REVEAL_MAX_COMMENTS;
        const nextRatio = r0 + (1 - r0) * (t * t);
        if (target.handle.setVisibleRatio) {
          target.handle.setVisibleRatio(nextRatio);
        }
        // VerticalPop 再発火 (コメント専用: duration=300ms / overshoot=1.5)
        if (target.pop && target.pop.setParams && target.pop.play) {
          try {
            target.pop.setParams({ duration: 300, overshoot: 1.5 });
            target.pop.play(performance.now());
            target.state = 'fade-in';
            target.fadeStartT = performance.now() / 1000;
          } catch (_) {}
        }
        if (typeof log === 'function') log('[sph-vt-cm] N=' + target.commentCount + ' ratio=' + nextRatio.toFixed(3) + ' treeId=' + treeId + ' cid=' + commentId, 'ok');
      } catch (err) {
        if (typeof log === 'function') log('[sph-vt-cm] setVisibleRatio err: ' + err.message, 'err');
      }
    };
    window.__sphVideoTreeAddReply = function(treeId, parentCommentId, replyId) {
      if (window.__sceneMode !== 'sphere') {
        if (typeof log === 'function') log('[sph-vt-rp] skip: sceneMode=' + window.__sceneMode, 'warn');
        return;
      }
      if (!treeId || !parentCommentId || !replyId) {
        if (typeof log === 'function') log('[sph-vt-rp] skip: empty args', 'warn');
        return;
      }
      const target = _sphVideoTrees.find(t => t.treeId === treeId && t.state !== 'free');
      if (!target) {
        if (typeof log === 'function') log('[sph-vt-rp] skip: tree not found treeId=' + treeId, 'warn');
        return;
      }
      if (target.kind === 'random') {
        if (typeof log === 'function') log('[sph-vt-rp] skip: random tree treeId=' + treeId, 'warn');
        return;
      }
      try {
        const added = target.handle.addReply(replyId, parentCommentId);
        if (typeof log === 'function') log('[sph-vt-rp] ' + (added ? 'added' : 'skipped (orphan/dup/max)') + ' treeId=' + treeId + ' rid=' + replyId + ' parent=' + parentCommentId, 'ok');
      } catch (err) {
        if (typeof log === 'function') log('[sph-vt-rp] addReply err: ' + err.message, 'err');
      }
    };
    // 旧 API 互換: branching++ は no-op (呼出があってもエラー無し)
    window.__sphVideoTreeBranchAdd = function(_videoId) { /* deprecated — use AddComment/AddReply */ };

    // (旧) videoId で tree を特定して branching を +1 (互換スタブは上で no-op)
    let _sphVtCommentTimers = new Map();   // 未使用 (旧 debounce timer)
    const _legacy_BranchAdd = function(videoId) {
      if (window.__sceneMode !== 'sphere') {
        if (typeof log === 'function') log('[sph-vt-branch] skip: sceneMode=' + window.__sceneMode + ' (not sphere) vid=' + videoId, 'warn');
        return;
      }
      if (!videoId) {
        if (typeof log === 'function') log('[sph-vt-branch] skip: videoId empty', 'warn');
        return;
      }
      let target = _sphVideoTrees.find(t => t.videoId === videoId && t.state !== 'free');
      // 遅延紐付け: 未割当なら最新 active を候補に
      if (!target) {
        const actives = _sphVideoTrees.filter(t => t.state !== 'free');
        if (actives.length === 0) {
          if (typeof log === 'function') {
            const states = _sphVideoTrees.map((t,i) => i + ':' + t.state).join(',');
            log('[sph-vt-branch] skip: no active tree in pool vid=' + videoId + ' pool=[' + states + ']', 'warn');
          }
          return;
        }
        actives.sort((a, b) => b.birthT - a.birthT);
        target = actives[0];
        target.videoId = videoId;
        if (typeof log === 'function') log('[sph-vt-branch] lazy-link vid=' + videoId + ' → treeId=' + (target.treeId || '(none)'), 'ok');
      } else {
        if (typeof log === 'function') log('[sph-vt-branch] exact-match vid=' + videoId + ' → treeId=' + (target.treeId || '(none)'), 'ok');
      }
      // debounce 200ms (連投コメントで rebuild 連発を回避)
      const prev = _sphVtCommentTimers.get(videoId);
      if (prev) clearTimeout(prev);
      _sphVtCommentTimers.set(videoId, setTimeout(() => {
        _sphVtCommentTimers.delete(videoId);
        try {
          if (!target.handle || typeof target.handle.getValues !== 'function') {
            if (typeof log === 'function') log('[sph-vt-branch] skip: target.handle invalid vid=' + videoId, 'err');
            return;
          }
          const cur = target.handle.getValues();
          const newBranching = Math.min(150, (cur.branching || 15) + 5);
          target.handle.setValues(cur.growth, newBranching);
          if (typeof log === 'function') log('[sph-vt-branch] setValues OK vid=' + videoId + ' branching: ' + cur.branching + ' → ' + newBranching + ' (growth=' + cur.growth + ')', 'ok');
        } catch (err) {
          if (typeof log === 'function') log('[sph-vt-branch] setValues err: ' + err.message + ' vid=' + videoId, 'err');
        }
      }, 200));
    };

    // STYLE から全動的 tree の Pulse パラメータを更新
    window.__sphVideoTreePulseSetAll = function(opts) {
      for (const t of _sphVideoTrees) {
        if (t.handle && t.handle.setPulseOptions) {
          try { t.handle.setPulseOptions(opts); } catch (_) {}
        }
      }
    };

    // treeId で特定して fade-out (サーバーからの /youtube 切断通知時)
    window.__sphVideoTreeFadeOutById = function(treeId) {
      if (!treeId) return;
      const now = performance.now() / 1000;
      for (const t of _sphVideoTrees) {
        if (t.treeId === treeId && (t.state === 'fade-in' || t.state === 'active')) {
          t.state = 'fade-out';
          t.fadeStartT = now;
          // 球面侵食塗り: 全 session を 30 秒 fade 開始
          if (t.paint && Array.isArray(t.paint.sessions)) {
            const nowFade = performance.now();
            for (const sess of t.paint.sessions) {
              if (sess.registered && sess.fadeStartT === 0) sess.fadeStartT = nowFade;
            }
          }
          if (typeof log === 'function') log('[sph-vt] fade-out id=' + treeId + ' (/youtube disconnect)', 'warn');
          return;
        }
      }
    };

    // ===== 球面侵食塗り: 累積再生時間 → 角距離半径 → shader uniform 駆動 =====
    const SPH_PAINT_MAX_RAD = THREE.MathUtils.degToRad(30);   // 最大角距離 (= 30° 既定、調整可能)
    const SPH_PAINT_FULL_PLAY_MS = 5 * 60 * 1000;             // 最大半径到達までの累積再生時間 (5 分)
    const SPH_PAINT_FADE_MS = 30 * 1000;                       // fade-out 連動の自然消滅時間 (30 秒)
    window.__sphVideoTreePaintStateUpdate = function(treeId, vid, playing, accumPlayMs) {
      if (typeof log === 'function') log('[sph-paint-recv] treeId=' + treeId + ' vid=' + (vid||'(empty)') + ' playing=' + playing + ' acc=' + (accumPlayMs|0) + 'ms', 'ok');
      if (!treeId || !vid) return;
      const t = _sphVideoTrees.find((s) => s.treeId === treeId && s.state !== 'free' && s.kind !== 'random');
      if (!t || !t.paint) {
        if (typeof log === 'function') log('[sph-paint-recv] skip: no matching slot treeId=' + treeId, 'warn');
        return;
      }
      const sessions = t.paint.sessions;
      // 同じ vid のアクティブ session (fade 中でない) を探して継続
      let sess = sessions.find((s) => s.vid === vid && s.registered && s.fadeStartT === 0);
      if (sess) {
        sess.playing = !!playing;
        sess.localStartAcc = Math.max(0, accumPlayMs || 0);
        sess.localStartT = Date.now();
        return;
      }
      // 新 vid 受信: 既存の最新 session を "凍結" (playing=false、現時点の accum で止める)
      //   → 旧 session は fade-out まで現在サイズを維持
      for (const old of sessions) {
        if (!old.registered || old.fadeStartT > 0) continue;
        if (old.playing) {
          old.localStartAcc += Math.max(0, Date.now() - old.localStartT);
          old.playing = false;
        }
      }
      // 新 session 作成 + shader slot 登録
      //   案F1: paint は yt のみ (kind !== 'random' でフィルタ済、必ず vid あり) なので、
      //         vid から直接 __radialColorFromVideoId で色決定。slot.pulseColor キャッシュは参照しない
      //         (spawn 時は videoId 未紐付けで pulseColor が 0xffffff にフォールバックするため、
      //          cache に依存すると白一色になる不具合があった)
      if (typeof window.__sphPaintAdd !== 'function') return;
      const colorHex = (typeof window.__radialColorFromVideoId === 'function')
        ? window.__radialColorFromVideoId(vid) : 0xffffff;
      const seed = Math.random() * 1000;
      const key = treeId + '|' + vid + '|' + Date.now().toString(36);
      const idx = window.__sphPaintAdd(key, t.paint.normal, colorHex, seed);
      if (idx < 0) {
        if (typeof log === 'function') log('[sph-paint-recv] skip: pool full treeId=' + treeId + ' vid=' + vid, 'warn');
        return;
      }
      sessions.push({
        key, vid, color: colorHex, seed,
        localStartAcc: Math.max(0, accumPlayMs || 0),
        localStartT: Date.now(),
        playing: !!playing,
        fadeStartT: 0,
        registered: true,
      });
    };
    window.__sphPaintTick = function(/*dt*/) {
      if (window.__sceneMode !== 'sphere') return;
      const nowMs = Date.now();
      const nowPerf = performance.now();
      for (const t of _sphVideoTrees) {
        if (!t.paint || !t.paint.sessions || t.paint.sessions.length === 0) continue;
        let needCleanup = false;
        for (const sess of t.paint.sessions) {
          if (!sess.registered) { needCleanup = true; continue; }
          let accMs = sess.localStartAcc;
          if (sess.playing) accMs += Math.max(0, nowMs - sess.localStartT);
          const tNorm = Math.min(1, Math.max(0, accMs / SPH_PAINT_FULL_PLAY_MS));
          const radius = Math.sqrt(tNorm) * SPH_PAINT_MAX_RAD;
          let fade = 1;
          if (sess.fadeStartT > 0) {
            fade = Math.max(0, 1 - (nowPerf - sess.fadeStartT) / SPH_PAINT_FADE_MS);
          }
          if (typeof window.__sphPaintUpdate === 'function') {
            window.__sphPaintUpdate(sess.key, radius, fade);
          }
          if (sess.fadeStartT > 0 && fade <= 0) {
            if (typeof window.__sphPaintRemove === 'function') window.__sphPaintRemove(sess.key);
            sess.registered = false;
            needCleanup = true;
          }
        }
        if (needCleanup) {
          t.paint.sessions = t.paint.sessions.filter((s) => s.registered);
        }
      }
    };

    // scale アニメ tick (全プール毎フレーム処理)
    window.__sphVideoTreeTick = function(dt) {
      if (window.__sceneMode !== 'sphere') return;
      const now = performance.now() / 1000;
      for (const t of _sphVideoTrees) {
        if (t.state === 'fade-in') {
          // VerticalPop の Y 軸 overshoot を駆動 (XYZ 均等 scale は 1 のまま維持)
          const stillPlaying = (t.pop && t.pop.update) ? t.pop.update(performance.now()) : false;
          if (!stillPlaying) t.state = 'active';
        } else if (t.state === 'fade-out') {
          const p = Math.min(1, (now - t.fadeStartT) / SPH_VT_FADE_OUT_SEC);
          t.curScale = 1 - p;   // wrap group に対する uniform scale (final size は tree.group 側で保持)
          t.group.scale.setScalar(Math.max(0, t.curScale));
          if (p >= 1) {
            t.state = 'free';
            t.group.visible = false;
            t.group.scale.setScalar(0);
            // 次回 spawn に向けて pop を reset (visible=false + scale.y=0 状態に戻す)
            if (t.pop && t.pop.reset) { try { t.pop.reset(); } catch (_) {} }
            // Feature 4: ripple も非表示
            if (t.ripple && t.ripple.mesh) t.ripple.mesh.visible = false;
            // Pulse も停止
            if (t.handle && t.handle.stop) t.handle.stop();
            t.videoId = null;
            t.kind = 'yt';   // reset
            // パネル消去 (Q5=①: tree fade-out と同期)
            if (t.panelPlay   && t.panelPlay.mesh)   t.panelPlay.mesh.visible = false;
            if (t.panelSignIn && t.panelSignIn.mesh) t.panelSignIn.mesh.visible = false;
            t.signInTime = null; t.currentPlayTime = 0;
          }
        }
        // パネル向き更新: viewerEye (= wall-box 中心 = 固定ワールド座標) を向く
        //   overview 中は非表示。fade-out 中の透明度は mesh.scale で間接表現。
        //   viewerEye はプレーンオブジェクト {x,y,z} のため lookAt には数値 3 引数で渡す。
        if (t.state === 'fade-in' || t.state === 'active' || t.state === 'fade-out') {
          const overview = !!(_sphWorld && _sphWorld.mode === 1);
          const fadeK = (t.state === 'fade-out') ? Math.max(0, t.curScale) : 1;
          // ===== パネル #1 時刻更新 =====
          //   第一優先: 既存の球面侵食塗り session (再生時間 accMs を保持) の値を利用
          //   フォールバック: tree spawn 時刻からの経過秒 (= 仮時間、描画検証用)
          //   1 秒毎に text 再描画 (canvas 更新コスト削減)
          if (t.panelPlay && t.panelPlay.mesh) {
            let secElapsed = null;
            if (t.paint && t.paint.sessions && t.paint.sessions.length > 0) {
              const sess = t.paint.sessions[t.paint.sessions.length - 1];
              if (sess && sess.registered) {
                let accMs = sess.localStartAcc || 0;
                if (sess.playing) accMs += Math.max(0, Date.now() - sess.localStartT);
                secElapsed = Math.floor(accMs / 1000);
              }
            }
            if (secElapsed === null) {
              // フォールバック: tree spawn からの経過秒 (random tree / 非再生 /youtube tree 向け)
              secElapsed = Math.floor(performance.now() / 1000 - t.birthT);
              if (secElapsed < 0) secElapsed = 0;
            }
            // 1 秒毎に text 再描画 (lastDrawnSec で throttle)
            if (t.panelPlay._lastSec !== secElapsed) {
              t.panelPlay._lastSec = secElapsed;
              const mm = Math.floor(secElapsed / 60);
              const ss = secElapsed % 60;
              const txt = '+' + mm + ':' + String(ss).padStart(2, '0');
              t.panelPlay.draw(txt);
            }
            t.panelPlay.mesh.visible = !overview;
          }
          [t.panelPlay, t.panelSignIn].forEach((pn) => {
            if (!pn || !pn.mesh) return;
            if (overview) { pn.mesh.visible = false; return; }
            if (pn.mesh.visible) {
              pn.mesh.lookAt(viewerEye.x, viewerEye.y, viewerEye.z);
              pn.mesh.scale.setScalar(Math.max(0.01, fadeK));
            }
          });
        }
      }
    };

    // 通信切断時に全 active tree を fade-out (Q6)
    window.__sphVideoTreeFadeOutAll = function() {
      const now = performance.now() / 1000;
      let cnt = 0;
      for (const t of _sphVideoTrees) {
        if (t.state === 'fade-in' || t.state === 'active') {
          t.state = 'fade-out';
          t.fadeStartT = now;
          cnt++;
        }
      }
      if (cnt > 0 && typeof log === 'function') log('[sph-vt] fade-out ' + cnt + ' trees (disconnect)', 'warn');
    };

    // sphere world 系の object 名 prefix (非表示対象から除外)
    const _sphOwnNames = new Set(['sph-world-root', 'sph-planet', 'sph-grid', 'sph-hemi', 'sph-sun', 'wall-box-3m']);
    function _sphIsOwn(obj) {
      if (!obj || !obj.name) return false;
      if (_sphOwnNames.has(obj.name)) return true;
      if (obj.name.startsWith('sph-')) return true;
      return false;
    }

    // シーンモード切替: 'sphere' = 球体ワールド (default) / 'plane' = 平面床 (従来)
    //   既存の全オブジェクトを退避/復元 + camera 設定切替
    //   平面効果 (1〜17) は所属モード (plane) が ON の時のみ機能する (各ハンドラで mode 判定)
    //   モード切替時に camera 初期位置をリセット (Q5 指示)
    window.__sceneMode = 'sphere';   // 初期モード (サーバーからも配信される)
    function _setSceneMode(m) {
      const on = (m === 'sphere');
      if (on === _sphWorld.active) return;
      _sphWorld.active = on;
      window.__sceneMode = on ? 'sphere' : 'plane';
      // A/F 面スナップボタン: plane モードでは非表示 + 強制面も解除
      if (!on && window.__forcedSnapFace) {
        window.__forcedSnapFace = null;
      }
      try { if (typeof window.__syncObsSnapFaceButtons === 'function') window.__syncObsSnapFaceButtons(); } catch (_) {}
      if (on) {
        // === 球体モードへ切替 ===
        // 退避: 既存 scene.children の visible 状態を記録 + 全部非表示 (sph-* は除外)
        _sphWorld.priorBg = scene.background;
        _sphWorld.priorFov = camera.fov;
        _sphWorld.priorFog = scene.fog;
        _sphWorld.priorAmbIntensity = sceneAmbient.intensity;
        _sphWorld.priorDirIntensity = dirLight.intensity;
        _sphWorld.priorCameraUp.copy(camera.up);
        _sphWorld.priorCameraNear = camera.near;
        _sphWorld.priorCameraPos = camera.position.clone();
        _sphWorld.priorCameraQuat = camera.quaternion.clone();
        for (const obj of scene.children) {
          if (_sphIsOwn(obj)) continue;
          obj.__sphPriorVisible = obj.visible;
          obj.visible = false;
        }
        for (const c of _videoCubes) {
          c.__sphPriorMesh = c.mesh.visible;
          c.__sphPriorWave = c.wave.group.visible;
          c.__sphPriorRipple = c.ripple ? c.ripple.mesh.visible : false;
          c.mesh.visible = false;
          c.wave.group.visible = false;
          if (c.ripple) c.ripple.mesh.visible = false;
        }
        scene.background = new THREE.Color(0x080f17);
        scene.fog = null;
        camera.fov = _sphWorld.fov;
        camera.near = 0.05;
        camera.updateProjectionMatrix();
        sceneAmbient.intensity = 0;
        dirLight.intensity = 0;
        _sphWorld.hemi.intensity = 2;
        _sphWorld.sun.intensity = 2;
        _sphWorld.pivot.visible = true;
        for (const { group } of _sphWorld.buildings) group.visible = true;
        if (_sphWorld.stars) _sphWorld.stars.visible = true;    // Feature 3: 星空 ON
        if (_landscape && _landscape.setVisible) _landscape.setVisible(true);
        // wall-box: sphere 表面に配置 (北極、cube 底面が球面接地、中心 Y = R + 半辺) + Yaw 45°
        _wallBox.position.set(0, _sphWorld.R + WALLBOX_HALF, 0);
        _wallBox.quaternion.setFromEuler(new THREE.Euler(0, Math.PI / 4, 0, 'YXZ'));
        _updateSnapWallFaces();
        // 球体モード初期視点: 北極 (0,1,0)、forward -Z、pitch 0
        _sphWorld.normal.set(0, 1, 0);
        _sphWorld.forward.set(0, 0, -1);
        _sphWorld.pitch = -25 * Math.PI / 180;    // 初期視点: -25° 下向き (球面地表を視野に収める)
        _sphWorld.mode = 0;
        _sphWorld.blend = 0;
        if (typeof log === 'function') log('[sceneMode] sphere ON (R=' + _sphWorld.R + ', fov=' + _sphWorld.fov + ')', 'ok');
      } else {
        // === 平面モードへ切替 ===
        if (_sphWorld.priorBg !== null) scene.background = _sphWorld.priorBg;
        if (_sphWorld.priorFov !== null) { camera.fov = _sphWorld.priorFov; }
        if (_sphWorld.priorCameraNear !== undefined) camera.near = _sphWorld.priorCameraNear;
        camera.updateProjectionMatrix();
        if (_sphWorld.priorFog !== null) scene.fog = _sphWorld.priorFog;
        if (_sphWorld.priorAmbIntensity !== null) sceneAmbient.intensity = _sphWorld.priorAmbIntensity;
        if (_sphWorld.priorDirIntensity !== null) dirLight.intensity = _sphWorld.priorDirIntensity;
        _sphWorld.hemi.intensity = 0;
        _sphWorld.sun.intensity = 0;
        camera.up.copy(_sphWorld.priorCameraUp);
        for (const obj of scene.children) {
          if (_sphIsOwn(obj)) continue;
          if (obj.__sphPriorVisible !== undefined) {
            obj.visible = obj.__sphPriorVisible;
            delete obj.__sphPriorVisible;
          }
        }
        for (const c of _videoCubes) {
          if (c.__sphPriorMesh !== undefined) { c.mesh.visible = c.__sphPriorMesh; delete c.__sphPriorMesh; }
          if (c.__sphPriorWave !== undefined) { c.wave.group.visible = c.__sphPriorWave; delete c.__sphPriorWave; }
          if (c.__sphPriorRipple !== undefined && c.ripple) { c.ripple.mesh.visible = c.__sphPriorRipple; delete c.__sphPriorRipple; }
        }
        _sphWorld.pivot.visible = false;
        for (const { group } of _sphWorld.buildings) group.visible = false;
        if (_sphWorld.stars) _sphWorld.stars.visible = false;    // Feature 3: 星空 OFF
        if (_landscape && _landscape.setVisible) _landscape.setVisible(false);
        // wall-box: 平面モードの初期位置 + 回転 (yaw=0) に戻す
        _wallBox.position.set(0, WALLBOX_HALF, 0);
        _wallBox.quaternion.identity();
        _updateSnapWallFaces();
        // 平面モード初期視点: 入室時の SPAWN_POS + INIT_YAW
        try {
          camera.position.set(SPAWN_POS.x, SPAWN_POS.y, SPAWN_POS.z);
          const _e = new THREE.Euler(INIT_PITCH, INIT_YAW, 0, 'YXZ');
          camera.quaternion.setFromEuler(_e);
          if (typeof window.__obsResync === 'function') window.__obsResync();
        } catch (_) {}
        if (typeof log === 'function') log('[sceneMode] plane ON (restored)', 'ok');
      }
    }
    window.__setSceneMode = _setSceneMode;
    // 旧 API 互換 (廃止予定、effect18 を渡されたら sceneMode に変換)
    window.__setEffect18 = function(on) { _setSceneMode(on ? 'sphere' : 'plane'); };

    // 球面移動 + カメラ姿勢更新 (毎フレーム)
    function _sphWorldTick(dt) {
      if (!_sphWorld.active) return;
      // ===== カスタム補間アニメーション (overview ↔ snap 遷移) =====
      //   __setSphOverview() が fromPos/fromQuat → toPos/toQuat を事前セットする。
      //   始点/終点は呼び出し側が「現在カメラ姿勢 → 目的姿勢」で構築する責任を持つため、
      //   normal など内部 state は __setSphOverview で即時復元済み (= to 側計算と整合)。
      //   補間中は snap/offaxis 判定による early-return より手前で実行し、
      //   既存 blend ロジックは完全スキップする (customAnim.t が 0 のときも適用)。
      if (_sphWorld.customAnim) {
        const ca = _sphWorld.customAnim;
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const raw = Math.max(0, Math.min(1, (now - ca.startT) / ca.duration));
        // easeInOutCubic
        const t = raw < 0.5
          ? 4 * raw * raw * raw
          : 1 - Math.pow(-2 * raw + 2, 3) / 2;
        camera.position.lerpVectors(ca.fromPos, ca.toPos, t);
        camera.quaternion.slerpQuaternions(ca.fromQuat, ca.toQuat, t);
        if (ca.fromUp && ca.toUp) {
          camera.up.copy(ca.fromUp).lerp(ca.toUp, t).normalize();
        }
        if (raw >= 1) {
          _sphWorld.customAnim = null;
          _sphWorld.blend = _sphWorld.mode;   // blend 値を mode に同期 (以後の既存ロジック整合)
        }
        return;
      }
      const R = _sphWorld.R;
      // sphere モード: viewerEye = wall-box 中心 (案 X)
      //   以前は normal × (R+1.5) (camera.position と同値) だったため、
      //   off-axis の eye と disp が重なり dist=0 で FAIL していた。
      //   wall-box 中心に固定すると camera.position (face 平面) と常に 1m 以上離れ、
      //   くの字 2 面構成でも両 display と等距離に置かれる。
      if (typeof viewerEye !== 'undefined' && typeof _wallBox !== 'undefined') {
        viewerEye.x = _wallBox.position.x;
        viewerEye.y = _wallBox.position.y;
        viewerEye.z = _wallBox.position.z;
      }
      // snap or off-axis が self 自身に ON → sphere の WASD/camera 制御を全停止
      //   (snap が camera を支配するため)
      const _sphSelf = (typeof myId !== 'undefined' && myId != null && typeof avatars !== 'undefined')
        ? avatars.get(myId) : null;
      const _sphSelfSnap = !!(_sphSelf && _sphSelf.customTags && _sphSelf.customTags.indexOf('snap') >= 0);
      const _sphSelfOa = !!(typeof myDisplay !== 'undefined' && myDisplay.offaxis);
      if (_sphSelfSnap || _sphSelfOa) return;
      // WASD 移動 — 球面接線上を quaternion 回転で移動
      const right = new THREE.Vector3().crossVectors(_sphWorld.forward, _sphWorld.normal).normalize();
      const move = new THREE.Vector3();
      if (_sphKeys.has('w')) move.add(_sphWorld.forward);
      if (_sphKeys.has('s')) move.sub(_sphWorld.forward);
      if (_sphKeys.has('d')) move.add(right);
      if (_sphKeys.has('a')) move.sub(right);
      if (move.lengthSq()) {
        move.normalize();
        const axis = new THREE.Vector3().crossVectors(_sphWorld.normal, move).normalize();
        const angle = dt * 4 / R;
        _sphWorld.normal.applyAxisAngle(axis, angle).normalize();
        _sphWorld.forward.applyAxisAngle(axis, angle)
          .addScaledVector(_sphWorld.normal, -_sphWorld.forward.dot(_sphWorld.normal))
          .normalize();
      }
      // モード遷移 (first-person ↔ overview)
      _sphWorld.blend = THREE.MathUtils.lerp(_sphWorld.blend, _sphWorld.mode, 1 - Math.exp(-dt * 5));
      const eye = _sphWorld.normal.clone().multiplyScalar(R + 1.5);
      const dir = _sphWorld.forward.clone().multiplyScalar(Math.cos(_sphWorld.pitch))
        .addScaledVector(_sphWorld.normal, Math.sin(_sphWorld.pitch));
      const overview = _sphWorld.normal.clone().multiplyScalar(R * 2.8 + 8)
        .addScaledVector(_sphWorld.forward, -R * 1.4);
      camera.position.copy(eye).lerp(overview, _sphWorld.blend);
      const target = eye.clone().addScaledVector(dir, 10).lerp(new THREE.Vector3(), _sphWorld.blend);
      camera.up.copy(_sphWorld.normal).lerp(_sphWorld.forward, _sphWorld.blend * 0.8).normalize();
      camera.lookAt(target);
    }
    window.__sphWorldTick = _sphWorldTick;

    // STYLE からの設定反映
    window.__setSphRadius = function(v) {
      _sphWorld.R = Math.max(8, Math.min(80, +v || 10));
      _sphApplyRadius();
      // sphere モード中は wall-box を新 R に合わせて追従
      if (_sphWorld.active) {
        _wallBox.position.set(0, _sphWorld.R + WALLBOX_HALF, 0);
        _updateSnapWallFaces();
      }
    };
    window.__setSphFov = function(v) {
      _sphWorld.fov = Math.max(50, Math.min(150, +v || 90));
      if (_sphWorld.active) { camera.fov = _sphWorld.fov; camera.updateProjectionMatrix(); }
    };
    // overview ↔ snap 遷移: カスタム補間アニメーション (600ms, easeInOutCubic)
    //   方針 (ON/OFF 共通):
    //     ・現在カメラ姿勢を fromPos/fromQuat として捕捉 (アニメ始点)
    //     ・目的姿勢 (toPos/toQuat) を計算して customAnim にセット
    //     ・_sphWorldTick が毎フレーム fromX→toX の easeInOutCubic 補間を camera に適用
    //     ・アニメ完了 (t>=1) で snap タグ/offaxis 等のサーバ state を切替
    //     ・OFF では normal/forward/pitch を「アニメ開始時」に即時復元し、to 側計算と整合させる
    //   連打対策 (仕様 3=②): pendingOverviewTimer が走っている間は新規トグルを無視
    const _SPH_OVERVIEW_ANIM_MS = 600;
    // dir 計算ヘルパ: forward*cos(pitch) + normal*sin(pitch)
    function _sphDir(normal, forward, pitch) {
      return forward.clone().multiplyScalar(Math.cos(pitch))
        .addScaledVector(normal, Math.sin(pitch));
    }
    // lookAt quaternion を headless に計算 (dummy Object3D 利用)
    const _sphDummy = new THREE.Object3D();
    function _sphComputeLookQuat(eye, target, up) {
      _sphDummy.position.copy(eye);
      _sphDummy.up.copy(up);
      _sphDummy.lookAt(target);
      _sphDummy.updateMatrixWorld(true);
      return _sphDummy.quaternion.clone();
    }
    window.__setSphOverview = function(on, opts) {
      // preset モード: URL 起動時に overview ON + priorSnapState を注入
      //   使い方: __setSphOverview('preset', { forcedFace: '+X', snap: true, offaxis: true })
      //   既存の snap/offaxis をサーバに emit せず、クリック時 (OFF 発火) に初めて emit される
      if (on === 'preset') {
        opts = opts || {};
        _sphWorld.priorSnapState = {
          snap:       !!opts.snap,
          offaxis:    !!opts.offaxis,
          forcedFace: opts.forcedFace || null,
          normal:  _sphWorld.normal.clone(),
          forward: _sphWorld.forward.clone(),
          pitch:   _sphWorld.pitch,
        };
        _sphWorld.snapSuspended = true;
        _sphWorld.mode = 1;
        _sphWorld.blend = 1;   // 最初から overview 位置へ (アニメなし)
        _sphWorld.customAnim = null;
        if (typeof log === 'function') log('[sphOverview preset] prior=' + JSON.stringify({
          snap: opts.snap, offaxis: opts.offaxis, forcedFace: opts.forcedFace,
        }), 'ok');
        return;
      }
      if (!_sphWorld.active) { _sphWorld.mode = on ? 1 : 0; return; }
      // 連打対策: アニメ進行中は無視
      if (_sphWorld.pendingOverviewTimer) {
        if (typeof log === 'function') log('[sphOverview] アニメ進行中のためトグル無視', 'warn');
        return;
      }
      const targetMode = on ? 1 : 0;
      if (_sphWorld.mode === targetMode) return;  // 既に目的モード
      const R = _sphWorld.R;
      const nowT = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

      if (on) {
        // ===== ON: snap → overview =====
        // state キャプチャ (球面姿勢 + snap/offaxis/forcedFace)
        const _self = (typeof myId !== 'undefined' && myId != null && typeof avatars !== 'undefined')
          ? avatars.get(myId) : null;
        const _hadSnap = !!(_self && _self.customTags && _self.customTags.indexOf('snap') >= 0);
        const _hadOffaxis = !!(typeof myDisplay !== 'undefined' && myDisplay.offaxis);
        const _hadForcedFace = window.__forcedSnapFace || null;
        _sphWorld.priorSnapState = {
          snap: _hadSnap,
          offaxis: _hadOffaxis,
          forcedFace: _hadForcedFace,
          normal:  _sphWorld.normal.clone(),
          forward: _sphWorld.forward.clone(),
          pitch:   _sphWorld.pitch,
        };
        // from: 現在カメラ姿勢 (snap 位置 = face 中心 + face.normal 方向)
        const fromPos  = camera.position.clone();
        const fromQuat = camera.quaternion.clone();
        const fromUp   = camera.up.clone();
        // to: overview 姿勢 (_sphWorldTick の blend=1 時の計算式)
        const toPos = _sphWorld.normal.clone().multiplyScalar(R * 2.8 + 8)
          .addScaledVector(_sphWorld.forward, -R * 1.4);
        const toUp  = _sphWorld.normal.clone().lerp(_sphWorld.forward, 0.8).normalize();
        const toQuat = _sphComputeLookQuat(toPos, new THREE.Vector3(0, 0, 0), toUp);
        _sphWorld.customAnim = {
          startT: nowT, duration: _SPH_OVERVIEW_ANIM_MS,
          fromPos, fromQuat, fromUp, toPos, toQuat, toUp,
        };
        _sphWorld.snapSuspended = true;
        _sphWorld.mode = 1;
        if (typeof log === 'function') log('[sphOverview ON] customAnim 開始 (600ms)', 'ok');
        _sphWorld.pendingOverviewTimer = setTimeout(() => {
          _sphWorld.pendingOverviewTimer = null;
          if (_hadOffaxis && typeof myDisplay !== 'undefined') {
            myDisplay.offaxis = false;
            if (typeof socket !== 'undefined' && socket && socket.connected) {
              try { socket.emit('displayConfig', { offaxis: false }); } catch (_) {}
            }
            if (typeof window.syncObsOaBtn === 'function') { try { window.syncObsOaBtn(); } catch (_) {} }
          }
          if (_hadSnap && typeof myId !== 'undefined' && myId != null
              && typeof socket !== 'undefined' && socket && socket.connected) {
            try { socket.emit('avatarTag', { targetId: myId, tag: 'snap', on: false }); } catch (_) {}
          }
          if (typeof log === 'function') log('[sphOverview ON] アニメ完了 (snap/offaxis OFF emit)', 'ok');
        }, _SPH_OVERVIEW_ANIM_MS);
      } else {
        // ===== OFF: overview → snap =====
        // from: 現在カメラ姿勢 (overview 中の実姿勢)
        const fromPos  = camera.position.clone();
        const fromQuat = camera.quaternion.clone();
        const fromUp   = camera.up.clone();
        // 球面姿勢を即時復元 (以降 to 側計算と _sphWorldTick 内部 state の整合を保つ)
        const ps = _sphWorld.priorSnapState;
        if (ps) {
          if (ps.normal)  _sphWorld.normal.copy(ps.normal);
          if (ps.forward) _sphWorld.forward.copy(ps.forward);
          if (typeof ps.pitch === 'number') _sphWorld.pitch = ps.pitch;
        }
        // to: 復元 normal から snap 直前の eye/dir を計算 → self-snap がさらに face 中心へロック
        const useNormal  = (ps && ps.normal)  ? ps.normal  : _sphWorld.normal;
        const useForward = (ps && ps.forward) ? ps.forward : _sphWorld.forward;
        const usePitch   = (ps && typeof ps.pitch === 'number') ? ps.pitch : _sphWorld.pitch;
        const toPos = useNormal.clone().multiplyScalar(R + 1.5);
        const toUp  = useNormal.clone();
        const toDir = _sphDir(useNormal, useForward, usePitch);
        const toTarget = toPos.clone().addScaledVector(toDir, 10);
        const toQuat = _sphComputeLookQuat(toPos, toTarget, toUp);
        _sphWorld.customAnim = {
          startT: nowT, duration: _SPH_OVERVIEW_ANIM_MS,
          fromPos, fromQuat, fromUp, toPos, toQuat, toUp,
        };
        _sphWorld.mode = 0;
        if (typeof log === 'function') log('[sphOverview OFF] customAnim 開始 (600ms)', 'ok');
        _sphWorld.pendingOverviewTimer = setTimeout(() => {
          _sphWorld.pendingOverviewTimer = null;
          if (ps) {
            // offaxis 復元
            if (ps.offaxis && typeof myDisplay !== 'undefined' && !myDisplay.offaxis) {
              myDisplay.offaxis = true;
              if (typeof socket !== 'undefined' && socket && socket.connected) {
                try { socket.emit('displayConfig', { offaxis: true }); } catch (_) {}
              }
              if (typeof window.syncObsOaBtn === 'function') { try { window.syncObsOaBtn(); } catch (_) {} }
            }
            // snap タグ復元 (ローカル即時 push + サーバ emit)
            if (ps.snap && typeof myId !== 'undefined' && myId != null) {
              try {
                const _self = (typeof avatars !== 'undefined') ? avatars.get(myId) : null;
                if (_self) {
                  if (!_self.customTags) _self.customTags = [];
                  if (_self.customTags.indexOf('snap') < 0) _self.customTags.push('snap');
                }
              } catch (_) {}
              if (typeof socket !== 'undefined' && socket && socket.connected) {
                try { socket.emit('avatarTag', { targetId: myId, tag: 'snap', on: true }); } catch (_) {}
              }
            }
            // __forcedSnapFace 復元
            if (ps.forcedFace) {
              window.__forcedSnapFace = ps.forcedFace;
              if (typeof window.__syncObsSnapFaceButtons === 'function') {
                try { window.__syncObsSnapFaceButtons(); } catch (_) {}
              }
              try {
                if (typeof _snapWallFaces !== 'undefined') {
                  const _f = _snapWallFaces.find((f) => f.name === ps.forcedFace);
                  if (_f && typeof _snapSelfCache !== 'undefined') _snapSelfCache = _f;
                }
              } catch (_) {}
            }
          }
          _sphWorld.priorSnapState = null;
          _sphWorld.snapSuspended = false;
          if (typeof log === 'function') log('[sphOverview OFF] アニメ完了 (snap/offaxis/forcedFace 復元)', 'ok');
        }, _SPH_OVERVIEW_ANIM_MS);
      }
    };

    // 入力ハンドラ (効果18 ON 時のみ処理)
    window.addEventListener('keydown', (e) => {
      if (!_sphWorld.active) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'w' || k === 'a' || k === 's' || k === 'd') { _sphKeys.add(k); e.preventDefault(); }
    });
    window.addEventListener('keyup', (e) => {
      const k = String(e.key || '').toLowerCase();
      _sphKeys.delete(k);
    });
    window.addEventListener('blur', () => _sphKeys.clear());
    // pointer ドラッグで視線 (canvas 全体をキャプチャ)
    let _sphDrag = false, _sphLX = 0, _sphLY = 0;
    const _sphCanvas = (typeof renderer !== 'undefined' && renderer && renderer.domElement) ? renderer.domElement : null;
    if (_sphCanvas) {
      _sphCanvas.addEventListener('pointerdown', (e) => {
        if (!_sphWorld.active) return;
        _sphDrag = true; _sphLX = e.clientX; _sphLY = e.clientY;
        try { _sphCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      });
      _sphCanvas.addEventListener('pointermove', (e) => {
        if (!_sphWorld.active || !_sphDrag) return;
        _sphWorld.forward.applyAxisAngle(_sphWorld.normal, -(e.clientX - _sphLX) * 0.005);
        _sphWorld.pitch = THREE.MathUtils.clamp(_sphWorld.pitch - (e.clientY - _sphLY) * 0.005, -1.45, 1.45);
        _sphLX = e.clientX; _sphLY = e.clientY;
      });
      const end = () => { _sphDrag = false; };
      _sphCanvas.addEventListener('pointerup', end);
      _sphCanvas.addEventListener('pointercancel', end);
      _sphCanvas.addEventListener('lostpointercapture', end);
    }

    // ===== Shibuya ラジアルウェーブ (案 X: 床面マテリアル方式 + Pulse 発火式) =====
    //   床面と同じ Y レベルの薄い平面 (100m × 100m) に 1 枚の ShaderMaterial を貼り、
    //   fragment で "どの 1m セルに属するか" を算出 → セル中心 → 原点距離。
    //   ・常時連続ウェーブは撤廃、/space2/youtube の siteAction 受信で pulse を発火する方式に
    //   ・セル単位で均一色発光 (edge fade 削除、各セルは濃い色のドットとして表示)
    //   ・pulse プールは 8 スロット、round-robin で入替 (同時 8 本までの波が重なって描画)
    //   ・pulse ごとに birthTime と color を保持、pulseRadius = age * speed で外へ伝播
    //   ・themeRestrict='shibuya' で既存 __applyTheme が自動 visible 制御
    const RADIAL_SIZE = 100;
    const RADIAL_WAVE_SPEED  = 5.0;    // m/s (pulse の伝播速度)
    const RADIAL_RING_WIDTH  = 2.5;    // m (ring の幅)
    const RADIAL_MAX_RADIUS  = 60;     // m (pulse の最大到達距離)
    const RADIAL_PULSE_LIFETIME = RADIAL_MAX_RADIUS / RADIAL_WAVE_SPEED; // = 12s
    const RADIAL_PULSE_COUNT = 8;      // 同時 pulse 上限
    // Landscape Ripple 統合 8 色パレット (Pulse + ripple + 草岩発光 共通、sphere paint は別パレット維持)
    //   Electric Blue, Violet, Magenta, Coral Red, Amber, Lime Green, Emerald, Deep Ocean
    const RADIAL_COLOR_PRESETS = [
      0x254BFF, 0x8755FF, 0xF52DBB, 0xFF5148,
      0xFFB52E, 0xB5EF32, 0x00E58C, 0x004C91,
    ];
    // 球面侵食塗り専用パレット (235 上限、Pulse と同じ hash index で色相家族対応)
    //   idx 対応: 0=cyan 1=pink 2=violet 3=yellow 4=green 5=orange 6=blue 7=red 8=magenta 9=teal
    const SPHERE_PAINT_PALETTE = [
      0x00EBCB, 0xEB008D, 0x8100EB, 0xEBCB00, 0x33EB00,
      0xEB6600, 0x002FEB, 0xEB3300, 0xEB0066, 0x00EBB4,
    ];
    let _radialWave = null;
    // CPU 側 pulse 状態 (uniform と同期)
    const _radialPulseBirths = new Array(RADIAL_PULSE_COUNT).fill(-1000);
    const _radialPulseColors = [];
    for (let i = 0; i < RADIAL_PULSE_COUNT; i++) {
      _radialPulseColors.push(new THREE.Color(0xffffff));
    }
    let _radialPulseNext = 0;
    function _initRadialWave() {
      if (_radialWave) return;
      try {
        const planeGeo = new THREE.PlaneGeometry(RADIAL_SIZE, RADIAL_SIZE, 1, 1);
        const rwVs = [
          'precision highp float;',
          'varying vec2 vWorldXZ;',
          'void main() {',
          '  vec4 wp = modelMatrix * vec4(position, 1.0);',
          '  vWorldXZ = wp.xz;',
          '  gl_Position = projectionMatrix * viewMatrix * wp;',
          '}',
        ].join('\n');
        // Fragment:
        //   1. 1m セル中心を算出
        //   2. 8 本の pulse を順次評価、各 pulse の ring (radius ± width) に該当するなら色寄与
        //   3. もっとも強い寄与 (最新/近傍の pulse) の色で描画
        //   4. edge fade 無し: 該当セル内の全ピクセルが同一色・同一 alpha
        const rwFs = [
          'precision highp float;',
          'uniform float uTime;',
          'uniform float uWaveSpeed;',
          'uniform float uRingWidth;',
          'uniform float uMaxRadius;',
          'uniform float uPulseBirth[' + RADIAL_PULSE_COUNT + '];',
          'uniform vec3  uPulseColor[' + RADIAL_PULSE_COUNT + '];',
          'varying vec2 vWorldXZ;',
          'void main() {',
          '  vec2 cellCenter = floor(vWorldXZ) + vec2(0.5);',
          '  float dist = length(cellCenter);',
          '  float bestAlpha = 0.0;',
          '  vec3  bestColor = vec3(0.0);',
          '  for (int i = 0; i < ' + RADIAL_PULSE_COUNT + '; i++) {',
          '    float birth = uPulseBirth[i];',
          '    float age = uTime - birth;',
          '    float valid = step(0.0, age) * (1.0 - step(uMaxRadius / uWaveSpeed, age));',
          '    float pulseRadius = age * uWaveSpeed;',
          '    float d = abs(dist - pulseRadius);',
          '    float ring = smoothstep(uRingWidth, 0.0, d);',
          '    float fade = smoothstep(uMaxRadius, 5.0, pulseRadius);',
          '    float a = ring * fade * valid;',
          '    float replace = step(bestAlpha, a);',
          '    bestAlpha = mix(bestAlpha, a, replace);',
          '    bestColor = mix(bestColor, uPulseColor[i], replace);',
          '  }',
          '  if (bestAlpha < 0.05) discard;',
          // edge fade 削除: セル内全ピクセルが同じ色/alpha (ドット的に均一)
          '  gl_FragColor = vec4(bestColor, bestAlpha);',
          '}',
        ].join('\n');
        const rwMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime:       { value: 0 },
            uWaveSpeed:  { value: RADIAL_WAVE_SPEED },
            uRingWidth:  { value: RADIAL_RING_WIDTH },
            uMaxRadius:  { value: RADIAL_MAX_RADIUS },
            uPulseBirth: { value: _radialPulseBirths.slice() },
            uPulseColor: { value: _radialPulseColors.map((c) => c.clone()) },
          },
          vertexShader:   rwVs,
          fragmentShader: rwFs,
          transparent: true,
          depthWrite: false,
          depthTest:  true,
          blending:   THREE.NormalBlending,
          side:       THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(planeGeo, rwMat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(0, 0.019, 0);
        mesh.name = 'shibuya-radial-wave';
        // 案 X: radial wave は常時表示 (themeRestrict 剥離、効果6/テーマに関係なく機能)
        mesh.visible = true;
        mesh.frustumCulled = false;
        mesh.renderOrder = 6;
        scene.add(mesh);
        _radialWave = { mesh: mesh, mat: rwMat };
        if (typeof log === 'function') {
          log('[radial-wave] initialized (pulse mode, pool=' + RADIAL_PULSE_COUNT + ', lifetime=' + RADIAL_PULSE_LIFETIME.toFixed(1) + 's)', 'ok');
        }
      } catch (err) {
        if (typeof log === 'function') log('[radial-wave] init err: ' + err.message, 'err');
      }
    }
    // 外部から呼び出す pulse 発火 (siteAction 受信時など)
    //   ・空きスロット or 最古スロットを round-robin で上書き
    //   ・引数 colorHexOverride が与えられたらその色を使用 (動画連動 cube-spawn 時など)、
    //     省略時はランダムプリセット
    //   ・uniform 側も同期更新
    function _fireRadialPulse(colorHexOverride) {
      if (!_radialWave) return;
      try {
        const slot = _radialPulseNext % RADIAL_PULSE_COUNT;
        _radialPulseNext++;
        const colorHex = (typeof colorHexOverride === 'number')
          ? colorHexOverride
          : RADIAL_COLOR_PRESETS[Math.floor(Math.random() * RADIAL_COLOR_PRESETS.length)];
        _radialPulseColors[slot].setHex(colorHex);
        _radialPulseBirths[slot] = _radialWave.mat.uniforms.uTime.value;
        // uniform は配列を更新したら needsUpdate 不要 (ShaderMaterial は自動反映)
        const birthArr = _radialWave.mat.uniforms.uPulseBirth.value;
        const colorArr = _radialWave.mat.uniforms.uPulseColor.value;
        birthArr[slot] = _radialPulseBirths[slot];
        colorArr[slot].copy(_radialPulseColors[slot]);
        if (typeof log === 'function') {
          log('[radial-wave] pulse fired slot=' + slot + ' color=#' + colorArr[slot].getHexString(), 'ok');
        }
      } catch (err) {
        if (typeof log === 'function') log('[radial-wave] fire err: ' + err.message, 'err');
      }
    }
    function _radialWaveTick(dtSec) {
      if (!_radialWave || !_radialWave.mesh.visible) return;
      try {
        _radialWave.mat.uniforms.uTime.value += dtSec;
      } catch (err) { /* skip */ }
    }
    _initRadialWave();
    window.__radialWaveTick = _radialWaveTick;
    window.__fireRadialPulse = _fireRadialPulse;
    // videoId (string) から RADIAL_COLOR_PRESETS のインデックスを決定論的に導出
    //   同一 videoId なら必ず同じ色が選ばれる → radial wave と BandWave の色を一致させる
    window.__radialColorFromVideoId = function(vid) {
      if (typeof vid !== 'string' || !vid) return RADIAL_COLOR_PRESETS[0];
      let hash = 0;
      for (let i = 0; i < vid.length; i++) {
        hash = ((hash << 5) - hash) + vid.charCodeAt(i);
        hash |= 0;
      }
      const idx = Math.abs(hash) % RADIAL_COLOR_PRESETS.length;
      return RADIAL_COLOR_PRESETS[idx];
    };
    // 案U1: SPHERE_PAINT_PALETTE は廃止、Pulse と完全同色になるよう __radialColorFromVideoId に一本化
    //   後方互換のため関数は残すが、中身は radial と同一を返す
    window.__paintColorFromVideoId = function(vid) {
      return window.__radialColorFromVideoId(vid);
    };

    // ===== 効果11: Shibuya ポリゴン街並みタイルへの色伝播 (床面 radial wave と完全同期) =====
    //   ・ onBeforeCompile で既存マテリアルに shader 注入 (texture/lighting/shadow 保持)
    //   ・ fragment shader で world position から pulse 距離 → color blend
    //   ・ pulse uniform (_radialWave.mat.uniforms) を直接共有 → 床と完全同期
    //   ・ uTileStrength uniform で ON/OFF 制御 (0.0 = OFF, 0.4 = ON) — material を再 compile しない
    //   ・ 対象: Shibuya タイル (OBJ 街並み) のみ、cubes/panels/frames/pipes/spheres/ancientTree/fish は除外
    const SHIBUYA_TILE_STRENGTH = 0.4;
    const _shibuyaTilePatched = new Set();   // patch 済み material のリスト (strength uniform 更新用)
    let _shibuyaTileStrength = 0.0;          // 現在の strength (uniform と同期)
    function _patchShibuyaTileMaterial(mat) {
      if (!mat || _shibuyaTilePatched.has(mat)) return;
      if (!_radialWave) {
        if (typeof log === 'function') log('[tile-patch] skip: _radialWave not ready', 'warn');
        return;
      }
      try {
        // compile 時の shader インジェクション (1 回のみ実行)
        mat.onBeforeCompile = (shader) => {
          // pulse uniforms を _radialWave と同一 object 参照で共有 → 完全同期
          shader.uniforms.uTime       = _radialWave.mat.uniforms.uTime;
          shader.uniforms.uWaveSpeed  = _radialWave.mat.uniforms.uWaveSpeed;
          shader.uniforms.uRingWidth  = _radialWave.mat.uniforms.uRingWidth;
          shader.uniforms.uMaxRadius  = _radialWave.mat.uniforms.uMaxRadius;
          shader.uniforms.uPulseBirth = _radialWave.mat.uniforms.uPulseBirth;
          shader.uniforms.uPulseColor = _radialWave.mat.uniforms.uPulseColor;
          // 強度 uniform (個別持ち、効果11 toggle で 0 ↔ 0.4)
          const strengthUniform = { value: _shibuyaTileStrength };
          shader.uniforms.uTileStrength = strengthUniform;
          mat.userData._uTileStrength = strengthUniform;
          // Vertex: world position を varying に出す
          //   ※ `<worldpos_vertex>` chunk の `worldPosition` 変数は envMap/shadow 等の条件下でのみ
          //     定義される (texture/shadow 無効化済の Shibuya タイルでは undefined → compile fail → 黒化)。
          //     そのため `<begin_vertex>` 後 (vec3 transformed 定義済) に modelMatrix * transformed で
          //     手動算出する方式に変更 (条件に依存せず常に成立)。
          shader.vertexShader = shader.vertexShader
            .replace(
              'void main() {',
              'varying vec3 vShibuyaWorldPos;\nvoid main() {'
            )
            .replace(
              '#include <begin_vertex>',
              '#include <begin_vertex>\nvShibuyaWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
            );
          // Fragment: uniforms 宣言 + pulse 評価 + mix で blend
          //   chunk `<dithering_fragment>` の直前に挿入 (ほぼ gl_FragColor が確定した段階)
          shader.fragmentShader = shader.fragmentShader
            .replace(
              'void main() {',
              [
                'varying vec3 vShibuyaWorldPos;',
                'uniform float uTime;',
                'uniform float uWaveSpeed;',
                'uniform float uRingWidth;',
                'uniform float uMaxRadius;',
                'uniform float uPulseBirth[8];',
                'uniform vec3  uPulseColor[8];',
                'uniform float uTileStrength;',
                'void main() {',
              ].join('\n')
            )
            .replace(
              '#include <dithering_fragment>',
              [
                '  if (uTileStrength > 0.0) {',
                '    float sDist = length(vShibuyaWorldPos.xz);',
                '    float sBestA = 0.0; vec3 sBestC = vec3(0.0);',
                '    for (int i = 0; i < 8; i++) {',
                '      float sAge = uTime - uPulseBirth[i];',
                '      float sValid = step(0.0, sAge) * (1.0 - step(uMaxRadius / uWaveSpeed, sAge));',
                '      float sR = sAge * uWaveSpeed;',
                '      float sD = abs(sDist - sR);',
                '      float sRing = smoothstep(uRingWidth, 0.0, sD);',
                '      float sA = sRing * sValid;',
                '      float sReplace = step(sBestA, sA);',
                '      sBestA = mix(sBestA, sA, sReplace);',
                '      sBestC = mix(sBestC, uPulseColor[i], sReplace);',
                '    }',
                '    gl_FragColor.rgb = mix(gl_FragColor.rgb, sBestC, sBestA * uTileStrength);',
                '  }',
                '  #include <dithering_fragment>',
              ].join('\n')
            );
        };
        mat.needsUpdate = true;   // 強制 re-compile
        _shibuyaTilePatched.add(mat);
      } catch (err) {
        if (typeof log === 'function') log('[tile-patch] patch err: ' + err.message, 'err');
      }
    }
    function _setShibuyaTileStrength(s) {
      _shibuyaTileStrength = s;
      let updated = 0;
      for (const mat of _shibuyaTilePatched) {
        if (mat.userData && mat.userData._uTileStrength) {
          mat.userData._uTileStrength.value = s;
          updated++;
        }
      }
      if (typeof log === 'function') {
        log('[tile-patch] strength=' + s.toFixed(2) + ' (updated ' + updated + ' materials)', 'ok');
      }
    }
    // 外部 (OBJ ロードコールバック) から呼出可能に公開
    window.__patchShibuyaTileMaterial = _patchShibuyaTileMaterial;
    window.__setShibuyaTileStrength   = _setShibuyaTileStrength;
    // 60m 境界 (ほぼ黒) — 外周の 1 本枠だけ残す
    const boundary = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(FIELD_SIZE, 0.02, FIELD_SIZE)),
      new THREE.LineBasicMaterial({ color: 0x111827 })
    );
    boundary.position.set(0, 0.025, 0);
    scene.add(boundary);

    // 中心マーカー (原点確認用)
    const centerMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, 0.07, 0.15),
      new THREE.MeshBasicMaterial({ color: 0xc0c0c6 })
    );
    centerMarker.position.set(0, 0.035, 0);
    scene.add(centerMarker);

    // ===== 原点中心 3m × 3m × 3m の壁ボックス =====
    //   ・X ∈ [-1.5, +1.5]、Z ∈ [-1.5, +1.5]、Y ∈ [0, +3] (床面接地)
    //   ・透明 (無色、描画なし)、raycast 対象外 (選択・判定なし)、selectables 未登録
    //   ・マスターのみ: 1px マゼンタの edges 枠線を表示
    const WALLBOX_SIZE = 2;              // 2m × 2m × 2m (立方体半辺 = 1)
    const WALLBOX_HALF = WALLBOX_SIZE / 2;
    const _wallBox = new THREE.Mesh(
      new THREE.BoxGeometry(WALLBOX_SIZE, WALLBOX_SIZE, WALLBOX_SIZE),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    _wallBox.position.set(0, WALLBOX_HALF, 0);   // 平面モード: 床から 2m、中心 Y=1
    _wallBox.name = 'wall-box-3m';       // 名前は旧表記維持 (snapWallFaces 等の参照互換)
    _wallBox.raycast = () => {};         // raycast 対象から完全に除外 (選択・当たり判定なし)
    scene.add(_wallBox);
    // マスター専用 edges (1px マゼンタ)
    if (ROLE === 'master') {
      const _wallEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(_wallBox.geometry),
        new THREE.LineBasicMaterial({ color: 0xff00ff, linewidth: 1 })
      );
      _wallEdges.raycast = () => {};
      _wallEdges.name = 'wall-box-3m-edges';
      _wallBox.add(_wallEdges);
    }

    // ===== Snap タグ用: 壁 6 面の中心と外向き法線 =====
    //   avatar が snap タグを持つ時、視錐台 base の位置 (= grp.position) を
    //   「映している方向の壁面中心」へスナップさせる。
    //   複数の壁面が camera forward 方向と内積 < 0 の場合、ランダム 1 面を選択 (キャッシュで安定化)
    // 各面の local 空間での中心オフセット + 法線 (wall-box ローカル座標系基準)
    //   _wallBox.quaternion / position を適用して world 値を算出するので yaw 回転にも追従する
    const _snapFaceLocals = [
      { name: '+X', localOffset: new THREE.Vector3(+1, 0, 0), localNormal: new THREE.Vector3(+1, 0, 0) },
      { name: '-X', localOffset: new THREE.Vector3(-1, 0, 0), localNormal: new THREE.Vector3(-1, 0, 0) },
      { name: '+Z', localOffset: new THREE.Vector3(0, 0, +1), localNormal: new THREE.Vector3(0, 0, +1) },
      { name: '-Z', localOffset: new THREE.Vector3(0, 0, -1), localNormal: new THREE.Vector3(0, 0, -1) },
      { name: '+Y', localOffset: new THREE.Vector3(0, +1, 0), localNormal: new THREE.Vector3(0, +1, 0) },
      { name: '-Y', localOffset: new THREE.Vector3(0, -1, 0), localNormal: new THREE.Vector3(0, -1, 0) },
    ];
    const _snapWallFaces = _snapFaceLocals.map((l) => ({
      name: l.name, center: new THREE.Vector3(), normal: new THREE.Vector3(),
    }));
    // _wallBox の位置 + 回転 + WALLBOX_HALF から snap 面中心と法線を再計算
    //   (平面/球体モード切替 / 半径変更 / 回転変更時に呼ぶ)
    function _updateSnapWallFaces() {
      const h = WALLBOX_HALF;
      for (let i = 0; i < _snapFaceLocals.length; i++) {
        const l = _snapFaceLocals[i], f = _snapWallFaces[i];
        f.center.copy(l.localOffset).multiplyScalar(h).applyQuaternion(_wallBox.quaternion).add(_wallBox.position);
        f.normal.copy(l.localNormal).applyQuaternion(_wallBox.quaternion);
      }
    }
    _updateSnapWallFaces();   // 初期 (平面モード位置) で算定
    // wall-box の world→local 変換ヘルパ (sphere モード / yaw 回転に対応)
    const _wbInvQ = new THREE.Quaternion();
    const _wbTmp  = new THREE.Vector3();
    function _wallBoxContains(worldPos) {
      _wbInvQ.copy(_wallBox.quaternion).invert();
      _wbTmp.copy(worldPos).sub(_wallBox.position).applyQuaternion(_wbInvQ);
      const h = WALLBOX_HALF + 1e-4;
      return (Math.abs(_wbTmp.x) <= h && Math.abs(_wbTmp.y) <= h && Math.abs(_wbTmp.z) <= h);
    }
    function _wallBoxClamp(worldPosIn, worldPosOut) {
      _wbInvQ.copy(_wallBox.quaternion).invert();
      _wbTmp.copy(worldPosIn).sub(_wallBox.position).applyQuaternion(_wbInvQ);
      const h = WALLBOX_HALF;
      _wbTmp.x = Math.max(-h, Math.min(h, _wbTmp.x));
      _wbTmp.y = Math.max(-h, Math.min(h, _wbTmp.y));
      _wbTmp.z = Math.max(-h, Math.min(h, _wbTmp.z));
      worldPosOut.copy(_wbTmp).applyQuaternion(_wallBox.quaternion).add(_wallBox.position);
    }
    // 指定 face 名の local normal を取得 (local 空間での軸 lock 用)
    function _wallBoxPickedLocalNormal(faceName) {
      for (let i = 0; i < _snapFaceLocals.length; i++) {
        if (_snapFaceLocals[i].name === faceName) return _snapFaceLocals[i].localNormal;
      }
      return null;
    }
    const _snapForwardTmp = new THREE.Vector3();
    const _snapLocalFwd   = new THREE.Vector3(0, 0, -1);
    function _snapTick() {
      if (typeof avatars === 'undefined' || !avatars) return;
      avatars.forEach((a) => {
        if (!a || !a.grp || !a.customTags) return;
        const hasSnap = a.customTags.indexOf('snap') >= 0;
        if (!hasSnap) {
          // snap 解除時はキャッシュクリア、位置は socket pose に委ねる (自動復帰)
          a._snapFaceCache = null;
          return;
        }
        // avatar の forward を計算
        _snapForwardTmp.copy(_snapLocalFwd).applyQuaternion(a.grp.quaternion);
        // 映っている壁面を列挙 (forward と normal の内積 < -0.1 → その壁に向いている)
        const visibleFaces = [];
        for (let i = 0; i < _snapWallFaces.length; i++) {
          const f = _snapWallFaces[i];
          const d = _snapForwardTmp.dot(f.normal);
          if (d < -0.1) visibleFaces.push(f);
        }
        if (visibleFaces.length === 0) {
          a._snapFaceCache = null;
          return;   // どの壁も向いていない → snap 無効
        }
        // キャッシュ: 以前選んだ面がまだ visible なら維持、そうでなければ random pick
        let pickedFace = a._snapFaceCache;
        if (!pickedFace || visibleFaces.indexOf(pickedFace) < 0) {
          if (visibleFaces.length === 1) {
            pickedFace = visibleFaces[0];
          } else {
            pickedFace = visibleFaces[Math.floor(Math.random() * visibleFaces.length)];
          }
          a._snapFaceCache = pickedFace;
        }
        // 位置を壁面中心へスナップ (socket pose を上書き)
        a.grp.position.copy(pickedFace.center);
      });
    }
    window.__snapTick = _snapTick;

    // ===== 移動 Box (cube1..4) =====
    //   ・1m 立方体、物理挙動 (重力 + 床反発 + 摩擦)
    //   ・observer/master: マウス/タッチでドラッグ → XZ 平面 1m スナップ移動 (従来)
    //   ・camera (スマホ): タップで掴む/離す (phone forward の 1.5m 先に追従、離すと投げ or 落下)
    //   ・全ロールで physics tick が動く。emit された objectPose で位置は逐次上書きされる
    //   ・objectPose で全クライアント同期
    function makeMovableCube(name, x, y, z, colorHex) {
      const c = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({
          color: colorHex, roughness: 0.8, metalness: 0.0,
        })
      );
      c.position.set(x, y, z);
      c.name = name;
      c.castShadow = false;
      c.receiveShadow = false;
      // 一時的に全移動オブジェクトを非表示化 (ユーザー指示) — scene.add は行わない
      c.visible = false;
      // 選択ハイライト (黄色 edges)
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(c.geometry),
        new THREE.LineBasicMaterial({
          color: 0xfbbf24, transparent: true, opacity: 1.0,
          depthTest: false, fog: false,
        })
      );
      edges.renderOrder = 999;
      edges.visible = false;
      c.add(edges);
      // 物理状態
      c.userData.__movable = true;
      c.userData.vel    = new THREE.Vector3(0, 0, 0);   // 並進速度 m/s
      c.userData.angVel = new THREE.Vector3(0, 0, 0);   // 角速度 rad/s (world 軸)
      c.userData.held   = false;
      c.userData.mass   = 10.0;                         // 質量 kg (基準 10、空気抵抗の効きを制御)
      // Sleep システム (微振動抑制): 一定時間ほぼ静止したら物理 tick をスキップ、
      //   grab/衝突/サーバー同期で起こされる。
      c.userData.sleeping   = false;
      c.userData.restFrames = 0;
      // 掴み中の Spring-Damper 目標位置 (null で未設定)
      c.userData.targetPos  = null;
      // Ownership: 最後に掴んだクライアント socket.id (null = 未所有)
      //   ・オーナーのみ物理 tick + objectPose emit を実行
      //   ・非オーナーは受信位置を適用するだけ (ローカル物理は停止)
      //   → 複数クライアントが同じ cube を同時シミュレートする相互上書きループを防ぐ
      c.userData.ownerId    = null;
      // 初期位置 (resetSpace イベントでここに戻す)
      c.userData.initialPos = new THREE.Vector3(x, y, z);
      return c;
    }
    // materialBox (X=3, Z=0) と干渉しないよう cube1..4 の基準位置を -X 方向へシフト
    const cube1 = makeMovableCube('cube1', -1.5, 0.5, -0.5, 0x6b7280); // 灰
    const cube2 = makeMovableCube('cube2', -4.5, 0.5, -0.5, 0xef4444); // 赤
    const cube3 = makeMovableCube('cube3', -1.5, 0.5,  1.5, 0x22c55e); // 緑
    const cube4 = makeMovableCube('cube4', -4.5, 0.5,  1.5, 0x3b82f6); // 青
    // 追加 7 個 (原点中心 20m × 20m エリア内に散開配置、Y=0.5 = 床置き)
    const cube5  = makeMovableCube('cube5',   6.5, 0.5, -6.5, 0xf59e0b); // 橙
    const cube6  = makeMovableCube('cube6',  -6.5, 0.5, -6.5, 0xa855f7); // 紫
    const cube7  = makeMovableCube('cube7',   6.5, 0.5,  6.5, 0x14b8a6); // 青緑
    const cube8  = makeMovableCube('cube8',  -6.5, 0.5,  6.5, 0xec4899); // ピンク
    const cube9  = makeMovableCube('cube9',   0.5, 0.5, -9.5, 0xeab308); // 黄
    const cube10 = makeMovableCube('cube10', -9.5, 0.5,  0.5, 0x06b6d4); // シアン
    const cube11 = makeMovableCube('cube11',  9.5, 0.5,  0.5, 0x84cc16); // ライム
    // 追加 3 個 (ダークグレー #535353 + 各面にアセット画像をマッピング)
    //   ・makeMovableCube で基本 cube を作成し、全 6 面を map 付き MeshStandardMaterial 配列で差し替え
    //   ・テクスチャは BoxGeometry の UV に合わせてストレッチ表示 (1m 立方体なので画像が各面を埋める)
    const cube12 = makeMovableCube('cube12',  4.5, 0.5, -2.5, 0x535353);
    const cube13 = makeMovableCube('cube13', -4.5, 0.5, -4.5, 0x535353);
    const cube14 = makeMovableCube('cube14',  3.5, 0.5,  4.5, 0x535353);
    function _applyCubeTexture(cube, url) {
      const texLoader = new THREE.TextureLoader();
      const tex = texLoader.load(url);
      if ('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
      else tex.encoding = THREE.sRGBEncoding;
      tex.anisotropy = 4;
      // 既存の 1 material を 6 面全部 same-texture の配列に差し替え
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        color: 0xffffff,     // 画像色をそのまま出すため白
        roughness: 0.8,
        metalness: 0.0,
      });
      // 旧 material を dispose してメモリリーク防止
      if (cube.material && cube.material.dispose) cube.material.dispose();
      cube.material = [mat, mat, mat, mat, mat, mat];
    }
    _applyCubeTexture(cube12, '/assets/cube-face-1.png');
    _applyCubeTexture(cube13, '/assets/cube-face-2.png');
    _applyCubeTexture(cube14, '/assets/cube-face-3.png');
    // cube13 (Asset 2) = opacity タグ付与トリガー
    // cube12 (Asset 1) = opacity タグ解除トリガー
    //   タグはクライアント保持 (window.__opacityTagged)。タグ中は全 cube の grab 操作が
    //   位置移動の代わりに上下スワイプで透過度調整になる。
    cube13.userData.__opacityTagTrigger = 'on';   // grab で tag を立てる
    cube12.userData.__opacityTagTrigger = 'off';  // grab で tag を解除
    // 全 movable cube にて transparent 対応 (タグ中にどの cube を選んでも opacity 変化可能)
    //   既存 cube の material を transparent-capable に (opacity=1 のまま視覚的影響なし)
    function _makeMaterialTransparent(mat) {
      if (!mat) return;
      mat.transparent = true;
      if (typeof mat.opacity !== 'number') mat.opacity = 1.0;
      mat.needsUpdate = true;
    }
    // 全 movableCubes に適用 (このブロックの時点では配列未宣言のため、宣言後に走らせる)
    //   → 直後の movableCubes = [...] の後で実行する
    window.__opacityTagged = false;
    window.__initCubeTransparent = function (cubes) {
      cubes.forEach((c) => {
        if (!c.userData) c.userData = {};
        if (typeof c.userData.opacity !== 'number') c.userData.opacity = 1.0;
        if (Array.isArray(c.material)) c.material.forEach(_makeMaterialTransparent);
        else _makeMaterialTransparent(c.material);
      });
    };

    // ===== 移動 Sphere オブジェクト (1m 直径、cube と同じ物理挙動) =====
    //   ・SphereGeometry(0.5) で半径 0.5m
    //   ・halfExt は bounding box (0.5,0.5,0.5) として扱い既存の床/壁物理に乗せる
    //   ・選択ハイライトは Wireframe 球 (黄)
    function makeMovableSphere(name, x, y, z, colorHex) {
      const s = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 32, 24),
        new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.75, metalness: 0.0 })
      );
      s.position.set(x, y, z);
      s.name = name;
      s.castShadow = false;
      s.receiveShadow = false;
      // 一時的に全移動オブジェクトを非表示化 — scene.add は行わない
      s.visible = false;
      const edges = new THREE.LineSegments(
        new THREE.WireframeGeometry(new THREE.SphereGeometry(0.52, 16, 12)),
        new THREE.LineBasicMaterial({
          color: 0xfbbf24, transparent: true, opacity: 1.0,
          depthTest: false, fog: false,
        })
      );
      edges.renderOrder = 999;
      edges.visible = false;
      s.add(edges);
      s.userData.__movable = true;
      s.userData.vel      = new THREE.Vector3();
      s.userData.angVel   = new THREE.Vector3();
      s.userData.held     = false;
      s.userData.mass     = 10.0;
      s.userData.sleeping   = false;
      s.userData.restFrames = 0;
      s.userData.targetPos  = null;
      s.userData.ownerId    = null;
      s.userData.halfExt    = new THREE.Vector3(0.5, 0.5, 0.5);
      s.userData.inertiaFactor = (2/5);   // 球の慣性: (2/5)·m·r² — scalar factor
      s.userData.initialPos = new THREE.Vector3(x, y, z);
      return s;
    }
    const sphere1 = makeMovableSphere('sphere1',  0, 0.5, -4, 0xf87171); // サンゴ
    const sphere2 = makeMovableSphere('sphere2', -7, 0.5,  2, 0x60a5fa); // 水色
    const sphere3 = makeMovableSphere('sphere3',  6, 0.5,  3, 0x34d399); // ミント
    const sphere4 = makeMovableSphere('sphere4',  2, 0.5, -5, 0xfbbf24); // 山吹
    const sphere5 = makeMovableSphere('sphere5', -3, 0.5, -5, 0xc084fc); // 藤

    // ===== materialBox (液体マテリアル、X=3, Z=0) =====
    //   案 B: ノイズテクスチャ 2 枚を異なる速度でスクロールして screen-space UV を distort、
    //   背景 RenderTarget をオフセットサンプリングして "後ろが揺らぐ" 流体表現
    //   ・物理挙動は他 movable cube と同じ (grab/release/床反発/壁反発)
    //   ・6 面すべて同じ ShaderMaterial
    //   ・レンダリングは tick 内で 2 パス: 1) materialBox 非表示で bgRT に render → 2) materialBox 表示で本番 render
    const _matBgRT = new THREE.WebGLRenderTarget(
      Math.max(256, Math.floor(window.innerWidth * 0.5)),
      Math.max(256, Math.floor(window.innerHeight * 0.5)),
      { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat }
    );
    // ノイズテクスチャ: 低解像度 (32×32) で生成し Linear filter で upscale → 大きな滑らかなブロブ
    //   高解像度の pure random だと見た目が高周波で "鏡の歪み" に見えるため、低周波化で液体感を出す
    const _noiseSize = 32;
    const _noiseCanvas = document.createElement('canvas');
    _noiseCanvas.width = _noiseSize; _noiseCanvas.height = _noiseSize;
    const _nctx = _noiseCanvas.getContext('2d');
    const _imgData = _nctx.createImageData(_noiseSize, _noiseSize);
    for (let i = 0; i < _imgData.data.length; i += 4) {
      _imgData.data[i    ] = (Math.random() * 255) | 0;
      _imgData.data[i + 1] = (Math.random() * 255) | 0;
      _imgData.data[i + 2] = (Math.random() * 255) | 0;
      _imgData.data[i + 3] = 255;
    }
    _nctx.putImageData(_imgData, 0, 0);
    const _noiseTex = new THREE.CanvasTexture(_noiseCanvas);
    _noiseTex.wrapS = THREE.RepeatWrapping;
    _noiseTex.wrapT = THREE.RepeatWrapping;
    _noiseTex.magFilter = THREE.LinearFilter;
    _noiseTex.minFilter = THREE.LinearFilter;   // mipmap 無し、大きな blob のまま使う
    const _matShader = new THREE.ShaderMaterial({
      uniforms: {
        uBackground: { value: _matBgRT.texture },
        uNoise:      { value: _noiseTex },
        uTime:       { value: 0 },
        uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
        uFreq:       { value: 0.25 },  // 周波数倍率 (master slider で動的制御、既定 0.25)
        uAmp:        { value: 0.03 },  // 歪み振幅 (UV オフセット、既定 ±3%)
        uDispAmp:    { value: 0.03 },  // 頂点変位振幅 (m)、uFreq に連動 → 外周シルエット揺らぎ
        // 波紋 (ripple): 最大 3 個同時、ローカル (box local) 座標中心を保持
        //   JS 側で 2 秒おきに新規波紋を発生、半径は elapsed * 0.04 m
        //   寿命: 半径がボックス対角 (~1.73m) を超えたら無効化
        uRippleCenter: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
        uRippleStart:  { value: [-999.0, -999.0, -999.0] },
      },
      vertexShader: `
        uniform float uTime;
        uniform float uFreq;
        uniform float uDispAmp;
        uniform vec3  uRippleCenter[3];
        uniform float uRippleStart[3];
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        void main() {
          vec3 pos = position;
          float wv = (
            sin(pos.x * 8.0 * uFreq + uTime * 1.5) +
            sin(pos.y * 7.0 * uFreq + uTime * 1.2) +
            sin(pos.z * 9.0 * uFreq + uTime * 1.8)
          ) / 3.0;
          pos += normal * wv * uDispAmp * uFreq;
          vLocalPos = pos;
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform sampler2D uBackground;
        uniform sampler2D uNoise;
        uniform float uTime;
        uniform float uFreq;
        uniform float uAmp;
        uniform vec2  uResolution;
        uniform vec3  uRippleCenter[3];
        uniform float uRippleStart[3];
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        void main() {
          vec2 screenUv = gl_FragCoord.xy / uResolution;
          vec2 n1 = texture2D(uNoise, screenUv * (1.2 * uFreq) + vec2(uTime * 0.07,  uTime * 0.04)).rg;
          vec2 n2 = texture2D(uNoise, screenUv * (0.8 * uFreq) - vec2(uTime * 0.05, -uTime * 0.06)).rg;
          vec2 wave = (n1 + n2 - 1.0) * uAmp * uFreq;
          vec4 bg = texture2D(uBackground, clamp(screenUv + wave, 0.0, 1.0));
          vec3 N = normalize(vNormalView + vec3(wave.x, wave.y, 0.0) * 12.0);
          vec3 V = normalize(vViewDir);
          vec3 L = normalize(vec3(0.3, 0.8, 0.5));
          vec3 R = reflect(-L, N);
          float spec = pow(max(dot(R, V), 0.0), 24.0);
          vec3 base = bg.rgb;
          gl_FragColor = vec4(base + vec3(spec) * 0.35, 1.0);
        }
      `,
      side: THREE.DoubleSide,
    });
    // BoxGeometry を 16 分割 → 各面 17×17 頂点 = 計 ~1700 頂点 (vertex displacement 用)
    const materialBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 16, 16, 16), _matShader);
    materialBox.position.set(3, 0.5, 0);
    materialBox.name = 'materialBox';
    materialBox.castShadow = false;
    materialBox.visible = false;   // 一時的に全移動オブジェクトを非表示化
    // scene.add は行わない (ユーザー指示: 移動オブジェクト一旦全削除)

    // ===== 内部オブジェクト: 一回り小さい黒立方体 (面毎に 3×3 白線格子) =====
    //   ・materialBox と同じ位置 (兄弟配置) に 0.8m の BoxGeometry を置き、tick で transform を追従
    //   ・pre-pass (bgRT) 時に materialBox だけを一時非表示 → innerCube は RT に残る
    //     → materialBox shader が bgRT を distortion サンプリングして "液体越しに内部が揺れる" 絵を得る
    //   ・テクスチャは canvas 256×256 に black fill + 2 本×2 本の白線 + border を描いて 3×3 格子に
    const _gridC = document.createElement('canvas');
    _gridC.width = 256; _gridC.height = 256;
    const _gctx = _gridC.getContext('2d');
    _gctx.fillStyle = '#9ca3af'; _gctx.fillRect(0, 0, 256, 256);   // ベース = グレー
    _gctx.strokeStyle = '#ffffff'; _gctx.lineWidth = 4; _gctx.lineCap = 'square';
    for (let _i = 1; _i < 3; _i++) {
      const _p = (_i / 3) * 256;
      _gctx.beginPath(); _gctx.moveTo(_p, 0); _gctx.lineTo(_p, 256); _gctx.stroke();
      _gctx.beginPath(); _gctx.moveTo(0, _p); _gctx.lineTo(256, _p); _gctx.stroke();
    }
    _gctx.lineWidth = 6;
    _gctx.strokeRect(3, 3, 250, 250);   // 外枠 (稜線を強調)
    const _innerTex = new THREE.CanvasTexture(_gridC);
    _innerTex.magFilter = THREE.LinearFilter;
    _innerTex.minFilter = THREE.LinearMipmapLinearFilter;
    // Lambert マテリアル: ambient + directional light に反応して面ごとに陰影が出る
    const _innerMat = new THREE.MeshLambertMaterial({ map: _innerTex, fog: true });
    // 0.95m 立方体: 外側 1m の中心に配置 (各面 2.5cm マージン)
    const _innerCube = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.95, 0.95), _innerMat);
    _innerCube.name = 'materialBox-inner';
    _innerCube.renderOrder = 1;
    _innerCube.castShadow = false;
    _innerCube.receiveShadow = false;
    _innerCube.visible = false;
    // scene.add は行わない (ユーザー指示: 移動オブジェクト削除)
    // materialBox の transform 追従は tick 内の materialBox pre-pass 直前で実施 (window.__innerCubeFollow)
    window.__innerCube = _innerCube;
    // 選択ハイライト (他 cube と同じ黄 edges)
    const _matEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(materialBox.geometry),
      new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 1.0, depthTest: false, fog: false })
    );
    _matEdges.renderOrder = 999;
    _matEdges.visible = false;
    materialBox.add(_matEdges);
    // 物理 userData (他 cube と同じ構造)
    materialBox.userData.__movable = true;
    materialBox.userData.vel     = new THREE.Vector3();
    materialBox.userData.angVel  = new THREE.Vector3();
    materialBox.userData.held    = false;
    materialBox.userData.mass    = 10.0;
    materialBox.userData.sleeping   = false;
    materialBox.userData.restFrames = 0;
    materialBox.userData.targetPos  = null;
    materialBox.userData.ownerId    = null;
    materialBox.userData.initialPos = new THREE.Vector3(3, 0.5, 0);
    // uResolution と bgRT サイズを drawing buffer (renderer.getDrawingBufferSize) に合わせる
    //   ・gl_FragCoord は drawing buffer ピクセル (DPR 倍された値)
    //   ・以前の window.innerWidth/Height ベースだと DPR=2 で UV が 0〜2 に膨らみ、
    //     materialBox の片側しか正しく bgRT をサンプリングできなかった
    const _matDbSize = new THREE.Vector2();
    function _syncMatBoxResolution() {
      renderer.getDrawingBufferSize(_matDbSize);
      _matShader.uniforms.uResolution.value.set(_matDbSize.x, _matDbSize.y);
      // bgRT は half-res (負荷軽減) だが aspect は drawing buffer と一致
      const w = Math.max(256, Math.floor(_matDbSize.x * 0.5));
      const h = Math.max(256, Math.floor(_matDbSize.y * 0.5));
      _matBgRT.setSize(w, h);
    }
    _syncMatBoxResolution();   // 初回同期
    window.addEventListener('resize', _syncMatBoxResolution);
    // 公開 (tick から参照する)
    window.__materialBox   = materialBox;
    window.__matShader     = _matShader;
    window.__matBgRT       = _matBgRT;

    // 波紋スポーナー: 2 秒おきにランダムな面上の点に新規波紋を発生
    //   ・box は 1m 立方 → ランダム点は 6 面のうち 1 面を選び、その面上 UV (±0.5) に配置
    //   ・ripple slot 3 個を round-robin で上書き
    let _rippleSpawnTimer = 0;
    let _rippleSlot = 0;
    function _spawnRipple(nowSec) {
      // 6 面のうち 1 つを選ぶ (face: 0..5)
      const face = Math.floor(Math.random() * 6);
      const u = (Math.random() - 0.5);   // -0.5..+0.5
      const vv = (Math.random() - 0.5);
      let p;
      switch (face) {
        case 0: p = new THREE.Vector3( 0.5,  vv,   u ); break; // +X
        case 1: p = new THREE.Vector3(-0.5,  vv,   u ); break; // -X
        case 2: p = new THREE.Vector3(   u, 0.5,  vv ); break; // +Y
        case 3: p = new THREE.Vector3(   u,-0.5,  vv ); break; // -Y
        case 4: p = new THREE.Vector3(   u,  vv, 0.5 ); break; // +Z
        default:p = new THREE.Vector3(   u,  vv,-0.5 ); break; // -Z
      }
      _matShader.uniforms.uRippleCenter.value[_rippleSlot].copy(p);
      _matShader.uniforms.uRippleStart.value[_rippleSlot] = nowSec;
      _rippleSlot = (_rippleSlot + 1) % 3;
    }
    function _tickMatBoxRipples(dt) {
      const nowSec = _matShader.uniforms.uTime.value;
      _rippleSpawnTimer += dt;
      if (_rippleSpawnTimer >= 2.0) {
        _rippleSpawnTimer -= 2.0;
        _spawnRipple(nowSec);
      }
    }
    window.__tickMatBoxRipples = _tickMatBoxRipples;

    // 一時的に全移動オブジェクトを無効化 (ユーザー指示) — 空配列にすることで
    // 下流の物理 tick / spray 対象登録 / selectables 登録を全スキップ
    const movableCubes = [];
    // Google city の建物選択用: 各建物 Group に 1 個の透明 hit mesh を登録
    //   選択表示なし・ギズモ装着なし・タグ表示のみ
    const _buildingHitMeshes = [];
    // 全 movable を transparent-capable に (opacity タグ中に任意の cube を opacity 制御するため)
    if (typeof window.__initCubeTransparent === 'function') window.__initCubeTransparent(movableCubes);

    // ===== Rope ビジュアライザー: 削除 (フレームレート向上のため) =====
    //   旧仕様: grab 中の cube とグラバーを TubeGeometry で接続 (毎フレーム再生成)
    //   → ユーザー指示により削除。_updateRopes は空の no-op を公開。
    window.__updateRopes = function () {};
    const _ropes = new Map();   // 互換性のため残置 (常に空)

    // ===== スプレー基礎パラメータ =====
    const SPRAY_HOLD_MS = 4000;   // 長押し発射までの猶予 (ms)
    const SPRAY_EMIT_HZ = 40;     // 送信頻度 (731c679 実動作確認済み値)
    // raycast 対象リスト (_makePaintable 経由で壁/床/天井が push される)
    const _sprayables = [];

    // ===== ペイントモード派生オブジェクト発生 (wood/river/sky 統合アーキテクチャ) =====
    //   方式: 案5 (チャンク + カメラカリング) ベース + モード汎用化
    //   ・8cm ボクセル (Union-Find) で連結成分管理、ボクセル数が 491 (直径2m円相当)
    //     を超えたクラスタのみ「開放」
    //   ・開放後は 2m×2m×2m チャンク単位の InstancedMesh へボクセル毎に 1 回発火
    //   ・カメラから CULL_DIST 以上のチャンクは visible=false (描画コスト定数化)
    //   ・各モードはジオメトリ・密度・サーフェス制約が別 (MODE_RULES テーブルで差替え)
    //   ・現状スプレー発火は wood のみ有効。river/sky はテーブルを追加するだけで有効化可能。
    //   ・送信元 (sprayer 自身) が検出 → 'modeSpawn' を emit → 全クライアントで描画。
    const MODE_VOXEL = 0.08;                     // 連結距離 = ボクセル辺
    const MODE_VOXEL_MIN_POINTS = 1;             // ボクセル占有の最小スプレー点数
    const MODE_OPEN_VOXELS = 491;                // クラスタ開放閾値 (直径2m円)
    const MODE_HIT_FILL_MAX_R = 0.5;             // 1 ヒットで占有化する tangent disk 最大半径 (m)
    const MODE_OPEN_BURST_PER_TICK = 60;         // 開放瞬間のフレーム分割スパイク回避
    const MODE_CHUNK_SIZE = 2.0;                 // チャンク辺 (m)
    const MODE_CULL_DIST = 25.0;                 // カメラからこの距離を超えたチャンクは非表示 (m)
    const MODE_FAR_LOD_START = 10.0;             // この距離を超えたチャンクは LOD で密度減少 (m)
    const MODE_FAR_LOD_RATIO = 0.5;              // 遠距離時の描画本数倍率 (count を間引き)
    const MODE_CULL_INTERVAL_MS = 200;           // カリング判定の間隔 (全チャンクを毎フレーム走査しない)
    // モード別ルール (ジオメトリ/密度/描画制約)。make() は呼ばれた時に lazy 生成。
    const MODE_RULES = {
      wood: {
        color: '1b5e20',
        perVoxel: 4,                             // 1 ボクセルあたりの本数
        maxPerChunk: 3000,                       // 1 チャンク InstancedMesh の上限 (2m×2m 面 625 vox × 4 本 = 2500 + 余裕)
        makeGeometry: () => _makeGrassGeometry(),
        makeMaterial: () => _makeWoodGrassMaterial(),
        scaleJitter: [0.7, 1.3],
        orientUpWithNormal: true,
      },
      // 将来有効化する例 (まだスプレー発火には紐付けていない)
      river: {
        color: '008cdd',
        perVoxel: 1,
        maxPerChunk: 3000,
        makeGeometry: () => _makeFlatTileGeometry(MODE_VOXEL * 1.1),
        makeMaterial: () => _makeRiverShaderMaterial(),   // 案C: 水平タイル専用の軽量 shader
        scaleJitter: [0.9, 1.2],
        orientUpWithNormal: true,                // 水面は面に沿わせる
      },
      sky: {
        color: '002044',
        perVoxel: 1,
        maxPerChunk: 3000,
        makeGeometry: () => _makeBillboardStarGeometry(0.025),
        makeMaterial: () => _makeSkyStarShaderMaterial(),
        scaleJitter: [0.5, 1.5],
        orientUpWithNormal: false,               // 星は常にカメラ正対 (shader 側で billboard)
      },
    };
    // チャンク cap 到達時の再試行上限 (保険)
    const MODE_FIRE_RETRY_LIMIT = 3;
    // 発生アニメーション: スプレーから遅延してフェードイン (塗り始めから順に現れる)
    const MODE_SPAWN_DELAY_MS = 2000;            // スプレー発火から出現開始までの遅延
    const MODE_SPAWN_FADE_MS  = 1000;            // 出現開始から full scale までのフェード時間
    // アニメーション中のエントリ: { blades, appearAt, fadeEnd, done }
    //   blades: 配列 [{ chunk, idx, pos:Vector3, quat:Quaternion, scaleTarget:number }]
    const _modeAnimEntries = [];
    // ===== 改善案B: GPU-driven fade-in/out 用の共有 uniform / 属性 =====
    //   毎フレーム u_modeTime (秒) を更新 → 各モードの vertex shader が
    //   per-instance の aSpawnTime / aFadeOutTime と比較して scale を自律計算する。
    //   CPU 側の毎フレーム setMatrixAt を廃止するためのインフラ。
    const MODE_FADE_SEC = 1.0;   // = MODE_SPAWN_FADE_MS / 1000
    const _modeTimeUniform = { value: 0 };
    // chunk 生成直後に per-instance 属性 aSpawnTime (sec), aFadeOutTime (sec) を付与。
    //   初期値は -1 (= 未スポーン / fade-out 未発火) で shader 側が scale 1.0 として扱う。
    function _attachModeInstanceAttrs(chunk) {
      try {
        if (!chunk || !chunk.mesh || !chunk.mesh.geometry) return;
        const n = chunk.mesh.count || chunk.mesh.instanceMatrix.count;
        if (!n || n <= 0) return;
        if (chunk.mesh.geometry.getAttribute('aSpawnTime')) return;   // 二重付与防止
        const spawnArr = new Float32Array(n);
        const fadeArr  = new Float32Array(n);
        for (let i = 0; i < n; i++) { spawnArr[i] = -1; fadeArr[i] = -1; }
        const aSpawn = new THREE.InstancedBufferAttribute(spawnArr, 1);
        const aFade  = new THREE.InstancedBufferAttribute(fadeArr,  1);
        aSpawn.setUsage(THREE.DynamicDrawUsage);
        aFade.setUsage(THREE.DynamicDrawUsage);
        chunk.mesh.geometry.setAttribute('aSpawnTime',   aSpawn);
        chunk.mesh.geometry.setAttribute('aFadeOutTime', aFade);
        chunk._aSpawn = aSpawn;
        chunk._aFade  = aFade;
      } catch (_) {}
    }
    // スプレー発火を有効化するモード集合
    const MODE_SPRAY_ACTIVE = new Set(['wood', 'river', 'sky']);
    // 色 hex → mode 名の逆引き
    const _modeByColor = new Map();
    for (const [m, r] of Object.entries(MODE_RULES)) _modeByColor.set(r.color.toLowerCase(), m);

    // 検出状態 (sprayer 自身のローカル集計、モード別 Union-Find)
    //   key = 'mode|ix,iy,iz' → { mode, ix, iy, iz, pts, parent, rank, size,
    //                             gateOpen, spawned, nSumX,Y,Z, nCount, lastT }
    const _modeVoxels = new Map();
    // 開放時の遅延発火キュー (sprayer のみ使用)
    const _modePendingLocal = [];
    // チャンク (全クライアント共通)
    //   key = 'mode|cx,cy,cz' → { mode, cx, cy, cz, mesh, count, group }
    const _modeChunks = new Map();
    const _modeChunkDummy = (window.THREE ? new THREE.Object3D() : null);
    // チャンク全体を束ねる group (scene に 1 つだけ add)
    let _modeChunkGroup = null;
    // カメラカリングの throttle
    let _modeLastCullT = 0;

    // ===== 統合アトラス方式ペイント基盤 (space1 同等コスト、1 枚テクスチャ共有) =====
    //   床・4 壁・各 Cube は 1 枚の CanvasTexture (アトラス) を共有し、各メッシュの UV
    //   属性を自領域に remap することで独立に塗り分けられる。1 ドットの GPU 再アップロードは
    //   常にアトラス 1 回のみ (space1 と同じコスト構造)。raycaster の hits[0].uv は remap 後なので
    //   そのままアトラス UV として draw に使える。送受信は { u, v, c } 形式 (アトラス UV)。
    //   【B 案: space1 方式の shader paint + WebGLRenderTarget に置換】
    //   旧: CanvasTexture (Canvas 2D API で描画→毎回 GPU 再アップロード)
    //   新: WebGLRenderTarget に ShaderMaterial で直接 GPU 描画
    //       → ドットごとの CPU→GPU 転送が消滅、フレームレート劣化が構造的に発生しない
    // ペイント shader: 粒状感 + 標準 (非 premultiplied) alpha で RT に層状蓄積
    //   non-premultiplied にすることで overlay 側は三者標準の NormalBlending のまま
    //   読み出せる (alpha の二重乗算が起きない)。
    const _paintShaderMat = new THREE.ShaderMaterial({
      uniforms: {
        u_uvCenter: { value: new THREE.Vector2(0.5, 0.5) },
        u_radius:   { value: 0.02 },
        u_color:    { value: new THREE.Color(1, 1, 1) },
        u_seed:     { value: 0 },
        u_density:  { value: 0.95 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform vec2  u_uvCenter;
        uniform float u_radius;
        uniform vec3  u_color;
        uniform float u_seed;
        uniform float u_density;
        float hash(vec2 p) {
          p = mod(p, vec2(997.0));
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        void main() {
          vec2 d = vUv - u_uvCenter;
          float r = length(d);
          if (r > u_radius) discard;
          float falloff = 1.0 - smoothstep(0.0, u_radius, r);
          falloff = pow(falloff, 0.85);
          float n = hash(vUv * 600.0 + vec2(u_seed, u_seed * 1.37));
          float threshold = 1.0 - falloff * u_density;
          if (n < threshold) discard;
          float alpha = clamp(falloff * 0.6 + 0.25, 0.0, 1.0);
          // 非 premultiplied alpha で出力 (overlay 側は NormalBlending)
          gl_FragColor = vec4(u_color, alpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const _paintScene = new THREE.Scene();
    const _paintCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const _paintQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), _paintShaderMat);
    _paintScene.add(_paintQuad);

    // ===== 複数塗り点を 1 draw call で描画するインスタンス版 (receiver 側ラグ対策 / P4) =====
    //   各 instance = 1 塗り点 (center, radius, color, seed)。
    //   既存 _paintShaderMat と同一の見た目 (ノイズ密度 + falloff + alpha) を保つ。
    //   1 フレーム分の全 remote spray を target 別にグループ化し、target ごとに 1 draw で RT に描画。
    const PAINT_BATCH_MAX = 256;  // 1 draw call あたりの最大 instance 数
    const _paintBatchBaseGeom = new THREE.PlaneGeometry(2, 2);  // -1..+1 の unit quad
    const _paintBatchGeom = new THREE.InstancedBufferGeometry();
    _paintBatchGeom.index = _paintBatchBaseGeom.index;
    _paintBatchGeom.setAttribute('position', _paintBatchBaseGeom.attributes.position);
    _paintBatchGeom.setAttribute('uv',       _paintBatchBaseGeom.attributes.uv);
    _paintBatchGeom.setAttribute('normal',   _paintBatchBaseGeom.attributes.normal);
    const _paintBatchCenter = new Float32Array(PAINT_BATCH_MAX * 2);
    const _paintBatchRadius = new Float32Array(PAINT_BATCH_MAX);
    const _paintBatchColor  = new Float32Array(PAINT_BATCH_MAX * 3);
    const _paintBatchSeed   = new Float32Array(PAINT_BATCH_MAX);
    const _paintBatchCenterAttr = new THREE.InstancedBufferAttribute(_paintBatchCenter, 2).setUsage(THREE.DynamicDrawUsage);
    const _paintBatchRadiusAttr = new THREE.InstancedBufferAttribute(_paintBatchRadius, 1).setUsage(THREE.DynamicDrawUsage);
    const _paintBatchColorAttr  = new THREE.InstancedBufferAttribute(_paintBatchColor, 3).setUsage(THREE.DynamicDrawUsage);
    const _paintBatchSeedAttr   = new THREE.InstancedBufferAttribute(_paintBatchSeed, 1).setUsage(THREE.DynamicDrawUsage);
    _paintBatchGeom.setAttribute('aUvCenter', _paintBatchCenterAttr);
    _paintBatchGeom.setAttribute('aRadius',   _paintBatchRadiusAttr);
    _paintBatchGeom.setAttribute('aColor',    _paintBatchColorAttr);
    _paintBatchGeom.setAttribute('aSeed',     _paintBatchSeedAttr);
    const _paintBatchMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: `
        attribute vec2  aUvCenter;
        attribute float aRadius;
        attribute vec3  aColor;
        attribute float aSeed;
        varying vec2  vLocal;
        varying vec3  vInstanceColor;
        varying float vInstanceSeed;
        varying float vInstanceRadius;
        varying vec2  vInstanceCenter;
        void main() {
          // position は -1..+1 の unit quad
          vLocal = position.xy;
          vec2 uv = aUvCenter + position.xy * aRadius;
          vInstanceColor  = aColor;
          vInstanceSeed   = aSeed;
          vInstanceRadius = aRadius;
          vInstanceCenter = aUvCenter;
          // UV [0..1] → clip [-1..+1]
          gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec2  vLocal;
        varying vec3  vInstanceColor;
        varying float vInstanceSeed;
        varying float vInstanceRadius;
        varying vec2  vInstanceCenter;
        float hash(vec2 p) {
          p = mod(p, vec2(997.0));
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        void main() {
          // vLocal: -1..+1 (quad local), 中心 (0,0), 外周 1.0
          float r = length(vLocal);
          if (r > 1.0) discard;
          float falloff = 1.0 - smoothstep(0.0, 1.0, r);
          falloff = pow(falloff, 0.85);
          // ノイズ用: 元 shader と同じく UV 座標 (RT 上の絶対位置) × 600 を seed にする
          vec2 uv = vInstanceCenter + vLocal * vInstanceRadius;
          float n = hash(uv * 600.0 + vec2(vInstanceSeed, vInstanceSeed * 1.37));
          float threshold = 1.0 - falloff * 0.95;
          if (n < threshold) discard;
          float alpha = clamp(falloff * 0.6 + 0.25, 0.0, 1.0);
          gl_FragColor = vec4(vInstanceColor, alpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    const _paintBatchMesh = new THREE.Mesh(_paintBatchGeom, _paintBatchMat);
    _paintBatchMesh.frustumCulled = false;
    const _paintBatchScene = new THREE.Scene();
    _paintBatchScene.add(_paintBatchMesh);
    const _paintBatchTmpColor = new THREE.Color();

    // 複数塗り点を 1 draw call で RT に描画 (chunks of PAINT_BATCH_MAX)
    function _applyPaintBatch(rt, points) {
      if (!rt || !Array.isArray(points) || points.length === 0) return;
      const prev = renderer.getRenderTarget();
      const oldAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      for (let off = 0; off < points.length; off += PAINT_BATCH_MAX) {
        const chunk = Math.min(PAINT_BATCH_MAX, points.length - off);
        for (let i = 0; i < chunk; i++) {
          const p = points[off + i];
          _paintBatchCenter[i * 2    ] = p.u;
          _paintBatchCenter[i * 2 + 1] = p.v;
          _paintBatchRadius[i] = (typeof p.r === 'number' && p.r > 0) ? p.r : 0.01;
          const colStr = (typeof p.c === 'string') ? ('#' + p.c) : '#ffffff';
          _paintBatchTmpColor.set(colStr);
          _paintBatchColor[i * 3    ] = _paintBatchTmpColor.r;
          _paintBatchColor[i * 3 + 1] = _paintBatchTmpColor.g;
          _paintBatchColor[i * 3 + 2] = _paintBatchTmpColor.b;
          const seedN = (typeof p.s === 'number') ? p.s : Date.now();
          _paintBatchSeed[i] = ((seedN >>> 0) % 100000) * 0.01;
        }
        _paintBatchCenterAttr.needsUpdate = true;
        _paintBatchRadiusAttr.needsUpdate = true;
        _paintBatchColorAttr.needsUpdate  = true;
        _paintBatchSeedAttr.needsUpdate   = true;
        _paintBatchGeom.instanceCount = chunk;
        renderer.setRenderTarget(rt);
        renderer.render(_paintBatchScene, _paintCamera);
      }
      renderer.setRenderTarget(prev);
      renderer.autoClear = oldAutoClear;
    }

    // space1 準拠のブラシ寸法パラメータ
    const SPRAY_HALF_ANGLE  = Math.PI / 9;    // 20° (円錐半角)
    const SPRAY_MAX_WORLD_R = 1.0;            // 最大世界半径 1.0m (= 直径 2m)
    const SPRAY_MIN_UV_R    = 0.003;          // 下限 UV radius (space1 と同じ SPRAY_MIN_UVR)

    // ===== メッシュごとに独立したペイント RT を割り当てる (space1 と同じ分離アプローチ) =====
    //   旧: 1 枚のアトラスを複数メッシュで領域分割していたが、ブラシ半径が領域境界を跨ぐと
    //       隣接する別メッシュ領域に塗料が漏れ、他のメッシュで誤った位置に paint が描かれる
    //       原因になっていた (= 「別の地点にペイントされる」症状)。
    //   新: 各メッシュが自分だけの WebGLRenderTarget を持ち、他メッシュと一切共有しない。
    //       UV 変換も不要 (PlaneGeometry 標準の [0,1] × [0,1] をそのまま使う)。
    //       raycast の hit.uv はそのまま paint shader の u_uvCenter に渡せる。
    //       送受信は { tgt: mesh.name, u, v, c, r (uvR), s (seed) }。
    const _paintables = new Map();   // mesh.name → mesh (sprayable 対象の lookup)
    function _makePaintableRT(res) {
      res = res || 512;
      const rt = new THREE.WebGLRenderTarget(res, res, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        generateMipmaps: false,
        depthBuffer: false,
        stencilBuffer: false,
      });
      rt.texture.wrapS = THREE.ClampToEdgeWrapping;
      rt.texture.wrapT = THREE.ClampToEdgeWrapping;
      // 透明初期化
      const prev = renderer.getRenderTarget();
      const oc = new THREE.Color(); renderer.getClearColor(oc);
      const oa = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.setRenderTarget(prev);
      renderer.setClearColor(oc, oa);
      return rt;
    }
    // ペイント書き込み (任意の RT に shader pass)
    function _applyPaintTo(rt, uvX, uvY, uvR, colorStr, seed) {
      if (!rt) return;
      _paintShaderMat.uniforms.u_uvCenter.value.set(uvX, uvY);
      _paintShaderMat.uniforms.u_radius.value = (typeof uvR === 'number' && uvR > 0) ? uvR : 0.01;
      _paintShaderMat.uniforms.u_color.value.set(colorStr);
      const seedN = (typeof seed === 'number') ? seed : Date.now();
      _paintShaderMat.uniforms.u_seed.value = ((seedN >>> 0) % 100000) * 0.01;
      const prevTarget = renderer.getRenderTarget();
      const oldAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(rt);
      renderer.render(_paintScene, _paintCamera);
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = oldAutoClear;
    }
    function _clearAllPaintables() {
      _paintables.forEach((m) => {
        const rt = m.userData && m.userData.paintRT;
        if (!rt) return;
        const prev = renderer.getRenderTarget();
        const oc = new THREE.Color(); renderer.getClearColor(oc);
        const oa = renderer.getClearAlpha();
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(rt);
        renderer.clear();
        renderer.setRenderTarget(prev);
        renderer.setClearColor(oc, oa);
      });
    }
    // ===== space1 方式: onBeforeCompile で標準マテリアルにペイント合成コードを注入 =====
    //   既存マテリアル (MeshStandardMaterial 等) をそのまま使い、fragment の最終出力直後に
    //   paint RT を OVER 合成する 2 行を挿入する。カスタム ShaderMaterial を一切使わないので
    //   ・three.js の fog / shadow / 照明処理と自然に協調
    //   ・uniform 名の衝突や shadow pass 失敗が起きない
    //   ・per-material customProgramCacheKey で program 共有事故を回避
    function _makePaintable(mesh, worldSpanM, res) {
      if (!mesh || !mesh.material) return mesh;
      if (mesh.userData.paintRT) return mesh;   // 二重注入防止

      const rt = _makePaintableRT(res || 512);
      mesh.userData.paintRT    = rt;
      mesh.userData.worldSpanM = (typeof worldSpanM === 'number' && worldSpanM > 0) ? worldSpanM : 1.0;

      const matsArr = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of matsArr) {
        if (!mat) continue;
        if (!mat.userData) mat.userData = {};
        if (mat.userData.paintInjected) { mat.userData.paintRT = rt; continue; }
        mat.userData.paintRT = rt;

        const userUniform = { value: rt.texture };
        mat.userData.paintUniform = userUniform;
        const origOBC = mat.onBeforeCompile;
        mat.onBeforeCompile = (shader, renderer2) => {
          if (typeof origOBC === 'function') origOBC(shader, renderer2);
          shader.uniforms.u_paint = userUniform;
          // vertex: vPaintUv に uv を転送
          if (shader.vertexShader.indexOf('#include <common>') !== -1) {
            shader.vertexShader = shader.vertexShader.replace(
              '#include <common>',
              '#include <common>\nvarying vec2 vPaintUv;'
            );
          } else {
            shader.vertexShader = 'varying vec2 vPaintUv;\n' + shader.vertexShader;
          }
          shader.vertexShader = shader.vertexShader.replace(
            'void main() {',
            'void main() {\n  vPaintUv = uv;'
          );
          // 試験: 塗装を発光させる (HDR 値で出力 → UnrealBloomPass が周囲に halo を広げる)。
          //   window.__paintBloomEnabled=true  → HDR 発光 (bloom 前提)
          //   window.__paintBloomEnabled=false → 従来通りの直書き上書き (bloom なしでも視認可能)
          if (shader.fragmentShader.indexOf('#include <common>') !== -1) {
            shader.fragmentShader = shader.fragmentShader.replace(
              '#include <common>',
              '#include <common>\nvarying vec2 vPaintUv;\nuniform sampler2D u_paint;'
            );
          } else {
            shader.fragmentShader = 'varying vec2 vPaintUv;\nuniform sampler2D u_paint;\n' + shader.fragmentShader;
          }
          // bloom ON 時: paint を HDR で加算 (gl_FragColor.rgb += paint.rgb * paint.a * HDR_MULT)
          // bloom OFF 時: 従来通りの OVER 合成 (gl_FragColor.rgb = mix(lit, paint, paint.a))
          const paintBloom = `
          vec4 _paint = texture2D(u_paint, vPaintUv);
          #ifdef PAINT_BLOOM_ON
            gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - _paint.a) + _paint.rgb * 2.5;
          #else
            gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - _paint.a) + _paint.rgb;
          #endif`;
          let fs = shader.fragmentShader;
          const markers = ['#include <output_fragment>', '#include <opaque_fragment>'];
          let injected = false;
          for (const m of markers) {
            if (fs.indexOf(m) !== -1) {
              fs = fs.replace(m, m + '\n' + paintBloom);
              injected = true;
              break;
            }
          }
          if (!injected) fs = fs.replace(/\}\s*$/, paintBloom + '\n}');
          shader.fragmentShader = fs;
        };
        const _key = 'paintable_' + mat.uuid;
        mat.customProgramCacheKey = function () { return _key + (window.__paintBloomEnabled ? '_bloom' : ''); };
        if (!mat.defines) mat.defines = {};
        const _uidHex = mat.uuid.replace(/-/g, '').toUpperCase().substring(0, 16);
        mat.defines['PAINTABLE_MAT_' + _uidHex] = 1;
        if (window.__paintBloomEnabled) {
          mat.defines['PAINT_BLOOM_ON'] = 1;
        } else {
          delete mat.defines['PAINT_BLOOM_ON'];
        }
        mat.userData.paintInjected = true;
        mat.needsUpdate = true;
      }

      if (mesh.name) _paintables.set(mesh.name, mesh);
      _sprayables.push(mesh);
      return mesh;
    }

    // ===== 外壁: 40m × 40m エリアを囲む高さ 20m の 4 面 =====
    // 一時的に 200m × 200m 化: 壁面辺長 200m / 位置 ±100m / 高さ 100m (= 元の5倍)
    const WALL_HALF = 100;
    const WALL_H_M  = 100;
    const WALL_SIDE = 200;
    function _makeWall(id, position, rotYDeg) {
      // 壁 = 標準の MeshStandardMaterial (白、照明/フォグ反応) + onBeforeCompile で paint 合成
      const wall = new THREE.Mesh(
        new THREE.PlaneGeometry(WALL_SIDE, WALL_H_M),
        new THREE.MeshStandardMaterial({
          color: 0xf3f7fa, roughness: 1.0, metalness: 0.0, side: THREE.DoubleSide,
        })
      );
      wall.position.copy(position);
      wall.rotation.y = rotYDeg * Math.PI / 180;
      wall.name = id;
      wall.receiveShadow = true;
      wall.userData.themeRestrict = 'default';   // 効果13 ON 時のみ表示
      wall.visible = false;                       // 案 X: 初期非表示
      scene.add(wall);
      // worldSpanM: 幅 40m を基準 (brush uvR = worldR/40)
      _makePaintable(wall, WALL_SIDE, 512);

      // 1m グリッド (内側に薄グレー)
      //   PlaneGeometry は中心が原点なので local y 範囲 = -WALL_H_M/2 .. +WALL_H_M/2
      //   (world では wall.position.y=WALL_H_M/2 を足して y=0..WALL_H_M)
      const lines = [];
      const _hy = WALL_H_M / 2;
      for (let i = 0; i <= WALL_SIDE; i++) {
        const x = -WALL_SIDE / 2 + i;
        lines.push(x, -_hy, 0.011,  x, _hy, 0.011);
      }
      for (let j = 0; j <= WALL_H_M; j++) {
        const y = -_hy + j;
        lines.push(-WALL_SIDE / 2, y, 0.011,  WALL_SIDE / 2, y, 0.011);
      }
      const gridGeom = new THREE.BufferGeometry();
      gridGeom.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
      // 壁グリッド: 照明応答 ShaderMaterial (local normal +Z、壁の rotation.y で world normal に変換)
      const gridLines = new THREE.LineSegments(gridGeom, _makeGridLightMaterial(0xffffff, new THREE.Vector3(0, 0, 1)));
      gridLines.position.copy(position);
      gridLines.rotation.copy(wall.rotation);
      gridLines.userData.themeRestrict = 'default';   // 効果13 ON 時のみ表示
      gridLines.visible = false;                       // 案 X: 初期非表示
      scene.add(gridLines);

      return wall;
    }
    _makeWall('wall-N', new THREE.Vector3(0, WALL_H_M / 2, -WALL_HALF),   0);
    _makeWall('wall-S', new THREE.Vector3(0, WALL_H_M / 2,  WALL_HALF), 180);
    _makeWall('wall-E', new THREE.Vector3( WALL_HALF, WALL_H_M / 2, 0), -90);
    _makeWall('wall-W', new THREE.Vector3(-WALL_HALF, WALL_H_M / 2, 0),  90);

    // ===== 床をペイント可能化 (既存 floor メッシュに onBeforeCompile で合成を注入) =====
    //   オーバーレイ平面は作らず、床本体に直接塗料を乗せる。
    //   grid / majorGrid / boundary は床の上 (y=0.015〜0.025) にあるので塗料の上に線が見える。
    floor.name = 'floor-paint';
    _makePaintable(floor, FIELD_SIZE, 512);   // 床は 60m x 60m
    // 床グリッド shader (uFloorPaint / uFieldHalf) に paintRT 参照を注入 → 塗装部分で grid を透過
    if (floor.userData && floor.userData.paintRT && _gridLightUni) {
      _gridLightUni.uFloorPaint.value = floor.userData.paintRT.texture;
      _gridLightUni.uFieldHalf.value  = FIELD_HALF;
    }

    // ===== 天面 (天井) 40m × 40m, 高さ WALL_H_M =====
    //   ・床と同じ形状を天高に配置し、内側 (下向き) 向きにする
    //   ・スプレー可能 (ceiling-paint アトラス領域使用)、下面に 1m グリッド
    {
      const ceiling = new THREE.Mesh(
        new THREE.PlaneGeometry(2 * WALL_HALF, 2 * WALL_HALF),
        new THREE.MeshStandardMaterial({
          color: 0xf3f7fa, roughness: 1.0, metalness: 0.0, side: THREE.DoubleSide,
        })
      );
      ceiling.rotation.x = Math.PI / 2;   // 床と逆の向き (法線 -Y = 下向きに内側)
      ceiling.position.set(0, WALL_H_M, 0);
      ceiling.name = 'ceiling';
      ceiling.receiveShadow = true;
      ceiling.userData.themeRestrict = 'default';   // 効果13 ON 時のみ表示
      ceiling.visible = false;                       // 案 X: 初期非表示
      scene.add(ceiling);
      _makePaintable(ceiling, 2 * WALL_HALF, 512);

      // 1m グリッド (ceiling の下面に薄グレー) — 床と同じ密度 (41 + 41 本)
      const _cLines = [];
      for (let i = 0; i <= 2 * WALL_HALF; i++) {
        const x = -WALL_HALF + i;
        _cLines.push(x, -WALL_HALF, 0.011,  x, +WALL_HALF, 0.011);
      }
      for (let j = 0; j <= 2 * WALL_HALF; j++) {
        const z = -WALL_HALF + j;
        _cLines.push(-WALL_HALF, z, 0.011,  +WALL_HALF, z, 0.011);
      }
      const _cGeom = new THREE.BufferGeometry();
      _cGeom.setAttribute('position', new THREE.Float32BufferAttribute(_cLines, 3));
      // 天井グリッド: 照明応答 ShaderMaterial (local normal +Z、rotation.x=π/2 で world normal -Y)
      const _cGrid = new THREE.LineSegments(_cGeom, _makeGridLightMaterial(0xffffff, new THREE.Vector3(0, 0, 1)));
      _cGrid.rotation.x = Math.PI / 2;
      _cGrid.position.set(0, WALL_H_M - 0.02, 0);   // 天面の少し下 (内側)
      _cGrid.userData.themeRestrict = 'default';   // 効果13 ON 時のみ表示
      _cGrid.visible = false;                       // 案 X: 初期非表示
      scene.add(_cGrid);
    }

    // 可動 Cube/Box: 現状 movableCubes は空のため何もしない (将来再有効化する場合は
    //   _makePaintable(cube, baseColor, worldSpanM=1, 128) で各 cube に独立 paint RT を割り当て)
    void movableCubes;


    // ===== Low-poly fish =====
    //   位置 (1, 1.5, 0)、長辺 15cm、配色 yellow、yaw -90°
    //   モデル内部の X 範囲: -1.76 (尾先) 〜 +1.00 (胴体前端) = 2.76 units → 15cm/2.76 ≈ 0.0543 scale
    (function _spawnLowPolyFish() {
      function createLowPolyFish() {
        const fish = new THREE.Group();
        const bodyMaterial = new THREE.MeshStandardMaterial({
          color: 0xffff00, roughness: 0.85,
          emissive: 0xffff00, emissiveIntensity: 0.5,
        });
        const tailMaterial = new THREE.MeshStandardMaterial({
          color: 0xffff00, roughness: 0.85, side: THREE.DoubleSide,
          emissive: 0xffff00, emissiveIntensity: 0.5,
        });
        // 1. 滑らかな楕円形の胴体
        const bodyGeometry = new THREE.SphereGeometry(1, 32, 24);
        bodyGeometry.scale(1.0, 0.42, 0.28);
        const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
        fish.add(body);
        // 2. 丸みのある双葉型の尾びれ
        function createTailLobe(upper = true) {
          const sign = upper ? 1 : -1;
          const shape = new THREE.Shape();
          shape.moveTo(-0.82, 0);
          shape.quadraticCurveTo(-1.15, sign * 0.05,  -1.35, sign * 0.27);
          shape.quadraticCurveTo(-1.57, sign * 0.48,  -1.70, sign * 0.48);
          shape.quadraticCurveTo(-1.76, sign * 0.48,  -1.74, sign * 0.39);
          shape.quadraticCurveTo(-1.67, sign * 0.18,  -1.42, sign * 0.07);
          shape.quadraticCurveTo(-1.18, 0,            -0.82, 0);
          const geometry = new THREE.ShapeGeometry(shape, 20);
          return new THREE.Mesh(geometry, tailMaterial);
        }
        const upperTail = createTailLobe(true);
        const lowerTail = createTailLobe(false);
        fish.add(upperTail);
        fish.add(lowerTail);
        // 3. 胴体に沿わせたシール状の目
        const eyeGeometry = new THREE.CircleGeometry(0.085, 32);
        const eyeMaterial = new THREE.MeshBasicMaterial({
          color: 0xffffff, side: THREE.DoubleSide, depthWrite: false,
        });
        function createEye(x, y, side = 1) {
          const rx = 1.0, ry = 0.42, rz = 0.28;
          const z = side * rz * Math.sqrt(1 - (x * x) / (rx * rx) - (y * y) / (ry * ry));
          const normal = new THREE.Vector3(
            x / (rx * rx), y / (ry * ry), z / (rz * rz)
          ).normalize();
          const eye = new THREE.Mesh(eyeGeometry, eyeMaterial);
          const surfacePosition = new THREE.Vector3(x, y, z);
          eye.position.copy(surfacePosition.addScaledVector(normal, 0.003));
          eye.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
          return eye;
        }
        fish.add(createEye(0.65, 0.08,  1));
        fish.add(createEye(0.65, 0.08, -1));
        return fish;
      }
      const fish = createLowPolyFish();
      fish.scale.setScalar(0.15 / 2.76);     // 長辺 15cm
      fish.rotation.y = -Math.PI / 2;        // yaw -90°
      fish.position.set(1, 1.5, 0);
      fish.name = 'low-poly-fish';
      // 案 X: 魚は themeRestrict 剥離、effect 4 単独で可視制御
      scene.add(fish);

      // ===== 泳ぎアニメ: 頂点変形で尾を左右に揺らす =====
      //   頂点 shader で smoothstep(-0.1, 1.0, -position.x) の重みを計算 → 頭は静止、尾側へ波が伝播
      //   目の CircleGeometry は position.x 範囲が ±0.085 → ほぼ揺れない (顔に貼り付き)
      function addFishSwimAnimation(fish) {
        const uniforms = { uTime: { value: 0 } };
        fish.traverse((object) => {
          if (!object.isMesh) return;
          const material = object.material.clone();
          material.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = uniforms.uTime;
            shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader;
            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
               // 頭 (x=+1) は小さく、尾 (x=-1.76) ほど大きく変形
               float weight = smoothstep(-0.1, 1.0, -position.x);
               // 頭から尾へ伝わる波
               float wave = sin(uTime * 4.0 - position.x * 3.0);
               // Z 方向に左右の揺れを加える
               transformed.z += wave * weight * 0.08;`
            );
          };
          material.customProgramCacheKey = () => 'fish-swim';
          object.material = material;
        });
        return uniforms;
      }
      const fishUniforms = addFishSwimAnimation(fish);
      // ===== 周回アニメ: 半径 2m / 平均高さ 1.5m / 速度 0.5 rad/sec、進行方向を向く + 上下揺れ =====
      //   effect4 = ON 時のみ有効、OFF で魚非表示 + 更新停止
      const FISH_ORBIT_R      = 2.0;
      const FISH_ORBIT_H      = 1.5;
      const FISH_ORBIT_SPEED  = 0.5;
      const FISH_VERT_AMP     = 0.2;
      window.__fishMesh = fish;
      window.__fishSwimUpdater = () => {
        if (window.__effect && window.__effect[4] === false) return;
        const t = performance.now() * 0.001;
        fishUniforms.uTime.value = t;
        const a = t * FISH_ORBIT_SPEED;
        fish.position.x = FISH_ORBIT_R * Math.cos(a);
        fish.position.z = FISH_ORBIT_R * Math.sin(a);
        fish.position.y = FISH_ORBIT_H + Math.sin(a * 2) * FISH_VERT_AMP;
        // 進行方向 = 速度ベクトル (-sin a, 0, cos a)。魚の head が +X なので rotation.y = -a - π/2
        fish.rotation.y = -a - Math.PI / 2;
      };
    })();

    // ===== 案D テーマシステム: default / google を切替 =====
    //   同一 scene に両テーマのオブジェクトを配置し、visible フラグで切替える。
    //   使い方: オブジェクトに userData.themeRestrict = 'default' or 'google' を付与するだけで、
    //           __applyTheme 呼び出し時に自動で切替わる (scene 階層のどこに置かれていても OK)。
    //   両テーマ共通 → tag を付けない (常時可視)。
    const _themeGoogleGroup = new THREE.Group();
    _themeGoogleGroup.name = 'theme-google-root';
    _themeGoogleGroup.userData.themeRestrict = 'google';
    scene.add(_themeGoogleGroup);
    // Shibuya テーマ (photogrammetry モデル)、初回表示時に lazy load
    // 案 X 再設計: Shibuya 要素は 2 層構造
    //   _themeShibuyaGroup : skydome + populate content (cubes / panels / frames / pipes / spheres)
    //                        → 常時表示 (themeRestrict なし)
    //   _shibuyaTilesGroup : ポリゴン街並みタイル (OBJ) 専用
    //                        → 効果6 ON の時のみ visible、初回 ON で lazy load
    const _themeShibuyaGroup = new THREE.Group();
    _themeShibuyaGroup.name = 'theme-shibuya-root';
    // themeRestrict なし + 常時表示 (Shibuya skydome と content を常時見せる)
    _themeShibuyaGroup.visible = true;
    scene.add(_themeShibuyaGroup);
    // 効果6 連動の Shibuya タイル専用グループ (_themeShibuyaGroup の子として配置)
    const _shibuyaTilesGroup = new THREE.Group();
    _shibuyaTilesGroup.name = 'shibuya-tiles-root';
    _shibuyaTilesGroup.visible = false;   // 効果6 ON で切替、初期 OFF
    _themeShibuyaGroup.add(_shibuyaTilesGroup);
    window.__shibuyaTilesGroup = _shibuyaTilesGroup;
    let _shibuyaLoaded = false;
    // ===== 案 CL-1: Shibuya 周辺 ±100m の 2D Height Field precompute =====
    //   XZ 2m 間隔 × 101 × 101 = 10,201 セル、各セルに down-raycast の最大 Y を保存
    function _buildShibuyaHF(tileRoot) {
      const AREA = 100, STEP = 2;
      const N = Math.floor((AREA * 2) / STEP) + 1;
      const hf = new Float32Array(N * N);
      const ray = new THREE.Raycaster();
      ray.ray.direction.set(0, -1, 0);
      ray.far = 2000;
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const x = -AREA + i * STEP;
          const z = -AREA + j * STEP;
          ray.ray.origin.set(x, 1000, z);
          const hits = ray.intersectObject(tileRoot, true);
          hf[i * N + j] = hits.length ? hits[0].point.y : -Infinity;
        }
      }
      log('shibuya height field: ' + N + 'x' + N + ' cells', 'ok');
      return { hf, N, AREA, STEP };
    }
    // XZ 矩形内の最大地形高を返す
    function _hfMaxInRect(xMin, xMax, zMin, zMax, hfd) {
      const i0 = Math.max(0, Math.floor((xMin + hfd.AREA) / hfd.STEP));
      const i1 = Math.min(hfd.N - 1, Math.ceil((xMax + hfd.AREA) / hfd.STEP));
      const j0 = Math.max(0, Math.floor((zMin + hfd.AREA) / hfd.STEP));
      const j1 = Math.min(hfd.N - 1, Math.ceil((zMax + hfd.AREA) / hfd.STEP));
      let maxY = -Infinity;
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const y = hfd.hf[i * hfd.N + j];
          if (y > maxY) maxY = y;
        }
      }
      return maxY;
    }
    // ===== Shibuya テーマ 5 要素配置 =====
    //   1: 浮遊キューブ群 (Image 4) InstancedMesh
    //   2: MD3 UI 流用サインパネル
    //   3: ポップカラー四角フレーム (Image 1) 8 色別 InstancedMesh
    //   4: メカ構造パイプ (Image 3)
    //   5: ロゴ球 4 個 (象限)
    function _populateShibuyaContent(hfd) {
      let _seed = 10110110;
      const rand = () => { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; };
      const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
      const SAFE = 1;
      const root = new THREE.Group();
      root.name = 'shibuya-content';
      // 案 X 修正: content (cubes / panels / frames / pipes / spheres) もタイルと一緒に効果6 で ON/OFF
      //   → _themeShibuyaGroup (常時) ではなく _shibuyaTilesGroup (効果6 連動) に追加
      _shibuyaTilesGroup.add(root);
      const _dummy = new THREE.Object3D();
      // --- 1. 浮遊キューブ 200 (InstancedMesh、1 draw call) ---
      const cubeGeom = new THREE.BoxGeometry(1, 1, 1);
      const cubeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.0 });
      const cubeInst = new THREE.InstancedMesh(cubeGeom, cubeMat, 300);
      let cubeN = 0, cAtt = 0;
      while (cubeN < 200 && cAtt < 3000) {
        cAtt++;
        const s = randInt(1, 3);
        const x = randInt(-95, 95), z = randInt(-95, 95);
        const gY = _hfMaxInRect(x - s / 2, x + s / 2, z - s / 2, z + s / 2, hfd);
        const minY = (gY > -Infinity) ? gY + SAFE : SAFE;
        const yMax = 80;
        if (minY + s > yMax) continue;
        const y = randInt(Math.ceil(minY + s / 2), Math.floor(yMax - s / 2));
        _dummy.position.set(x, y, z);
        _dummy.scale.set(s, s, s);
        _dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
        _dummy.updateMatrix();
        cubeInst.setMatrixAt(cubeN, _dummy.matrix);
        cubeN++;
      }
      cubeInst.count = cubeN;
      cubeInst.instanceMatrix.needsUpdate = true;
      cubeInst.frustumCulled = false;
      root.add(cubeInst);
      // --- 2. MD3 UI 流用サインパネル 30 ---
      const uiDrawers = window.__uiDrawers;
      let panelN = 0, pAtt = 0;
      if (uiDrawers && uiDrawers.length > 0) {
        while (panelN < 30 && pAtt < 2000) {
          pAtt++;
          const w = randInt(2, 4), h = randInt(2, 4);
          const x = randInt(-90, 90), z = randInt(-90, 90);
          const yawIdx = randInt(0, 3);
          const gY = _hfMaxInRect(x - w / 2, x + w / 2, z - w / 2, z + w / 2, hfd);
          const baseY = (gY > -Infinity) ? gY + SAFE + 1 : SAFE + 1;
          const yUpper = 50;
          if (baseY + h > yUpper) continue;
          const bottomY = baseY + randInt(0, Math.max(0, yUpper - h - baseY));
          const cv = document.createElement('canvas');
          cv.width = w * 128; cv.height = h * 128;
          const uiIdx = randInt(0, uiDrawers.length - 1);
          try { uiDrawers[uiIdx](cv.getContext('2d'), cv.width, cv.height); } catch (_) {}
          const tex = new THREE.CanvasTexture(cv);
          tex.needsUpdate = true;
          const mat = new THREE.MeshStandardMaterial({
            map: tex, color: 0xffffff, side: THREE.DoubleSide,
            roughness: 0.75, metalness: 0,
          });
          const pMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
          pMesh.position.set(x, bottomY + h / 2, z);
          pMesh.rotation.y = yawIdx * (Math.PI / 2);
          pMesh.name = 'shibuya-panel-' + panelN;
          pMesh.userData.imageTarget = true;
          pMesh.userData.uiType = uiIdx;
          root.add(pMesh);
          panelN++;
        }
      }
      // --- 3. ポップカラーフレーム 50 (8 色 × 最大 20 each、InstancedMesh) ---
      const popColors = [0xff5252, 0x1a73e8, 0xffd600, 0x00c853, 0xaa00ff, 0x00bfa5, 0xff6f00, 0xec407a];
      const frameGeom = new THREE.BoxGeometry(1, 1, 0.2);
      const frameInsts = popColors.map((c) => {
        const mat = new THREE.MeshStandardMaterial({ color: c, roughness: 0.4, metalness: 0.1 });
        const im = new THREE.InstancedMesh(frameGeom, mat, 20);
        im.count = 0;
        return im;
      });
      const frameCounts = new Array(popColors.length).fill(0);
      let frameTotal = 0, fAtt = 0;
      while (frameTotal < 50 && fAtt < 1500) {
        fAtt++;
        const colIdx = Math.floor(rand() * popColors.length);
        if (frameCounts[colIdx] >= 20) continue;
        const s = 1 + rand() * 2;
        const x = randInt(-90, 90), z = randInt(-90, 90);
        const gY = _hfMaxInRect(x - s / 2, x + s / 2, z - s / 2, z + s / 2, hfd);
        const minY = (gY > -Infinity) ? gY + SAFE : SAFE;
        if (minY + s > 55) continue;
        const y = minY + rand() * (50 - minY);
        _dummy.position.set(x, y, z);
        _dummy.scale.set(s, s, 0.2);
        _dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        _dummy.updateMatrix();
        frameInsts[colIdx].setMatrixAt(frameCounts[colIdx], _dummy.matrix);
        frameCounts[colIdx]++;
        frameTotal++;
      }
      frameInsts.forEach((fi, i) => {
        fi.count = frameCounts[i];
        fi.instanceMatrix.needsUpdate = true;
        if (fi.count > 0) root.add(fi);
      });
      // --- 4. メカ構造パイプ 10 (水色シリンダ) ---
      const pipeMat = new THREE.MeshStandardMaterial({ color: 0x81d4fa, roughness: 0.3, metalness: 0.4 });
      let pipeN = 0, piAtt = 0;
      while (pipeN < 10 && piAtt < 500) {
        piAtt++;
        const x = randInt(-80, 80), z = randInt(-80, 80);
        const gY = _hfMaxInRect(x - 1, x + 1, z - 1, z + 1, hfd);
        const baseY = (gY > -Infinity) ? gY + SAFE : SAFE;
        const length = randInt(20, 50);
        if (baseY + length > 80) continue;
        const pipeGeom = new THREE.CylinderGeometry(0.4, 0.4, length, 10);
        const pipe = new THREE.Mesh(pipeGeom, pipeMat);
        pipe.position.set(x, baseY + length / 2, z);
        pipe.name = 'shibuya-pipe-' + pipeN;
        root.add(pipe);
        pipeN++;
      }
      // --- 5. ロゴ球 4 (象限ごと) ---
      const spheres = [
        { x:  60, z: -50, c: 0xff5252, name: 'shibuya-logo-red' },
        { x: -70, z:  40, c: 0x1a73e8, name: 'shibuya-logo-blue' },
        { x:  40, z:  70, c: 0xffd600, name: 'shibuya-logo-yellow' },
        { x: -55, z: -60, c: 0x00c853, name: 'shibuya-logo-green' },
      ];
      spheres.forEach((s) => {
        const gY = _hfMaxInRect(s.x - 5, s.x + 5, s.z - 5, s.z + 5, hfd);
        const centerY = (gY > -Infinity) ? gY + 8 : 10;
        const sphereMat = new THREE.MeshStandardMaterial({
          color: s.c, roughness: 0.4, metalness: 0.1,
          emissive: s.c, emissiveIntensity: 0.2,
        });
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(5, 16, 12), sphereMat);
        sphere.position.set(s.x, centerY, s.z);
        sphere.name = s.name;
        root.add(sphere);
      });
      log('[shibuya content] cubes=' + cubeN + ' panels=' + panelN + ' frames=' + frameTotal + ' pipes=' + pipeN + ' spheres=4', 'ok');
    }
    function _loadShibuyaIfNeeded() {
      if (_shibuyaLoaded) return;
      if (typeof THREE.OBJLoader !== 'function' || typeof THREE.MTLLoader !== 'function') {
        log('OBJLoader/MTLLoader not loaded, shibuya skipped', 'warn');
        return;
      }
      _shibuyaLoaded = true;
      // 案 L-1 (軽量化): 中央 1 タイルのみロード (プレイ範囲 ±100m はこの 1 タイルで完全被覆)
      //   ・元の 3×3 = 9 タイル (計 ~9.1 MB) → 中央 1 タイル (~0.95 MB) に削減
      //   ・水平線の切れ目は Shibuya skydome + Shibuya fog (後述) で隠蔽
      const tiles = [
        'Tile_173078_LD_011_018_L15',
      ];
      const basePath = '/assets/shibuya/';
      const tileRoot = new THREE.Group();
      tileRoot.name = 'shibuya-tiles-raw';
      // 案 X: タイルは専用グループに追加 (効果6 連動)
      _shibuyaTilesGroup.add(tileRoot);
      let loadedCount = 0;
      tiles.forEach((tileName) => {
        const mtlLoader = new THREE.MTLLoader();
        mtlLoader.setPath(basePath);
        mtlLoader.load(tileName + '.mtl', (materials) => {
          materials.preload();
          const objLoader = new THREE.OBJLoader();
          objLoader.setMaterials(materials);
          objLoader.setPath(basePath);
          objLoader.load(tileName + '.obj', (obj) => {
            // 案 W-2: 面を白化 + EdgesGeometry (20° 閾値) で黒エッジを重畳
            //   photo texture を破棄、材質を白に差し替え、各 Mesh に LineSegments 子を追加
            const _edgeLineMat = new THREE.LineBasicMaterial({ color: 0x000000 });
            obj.traverse((child) => {
              if (child.isMesh && child.material) {
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                mats.forEach((m) => {
                  if (m.map) { try { m.map.dispose(); } catch (_) {} m.map = null; }
                  if (m.color) m.color.setHex(0xffffff);
                  // 効果11: 街並みタイル material に radial wave 色伝播 shader を注入
                  if (typeof window.__patchShibuyaTileMaterial === 'function') {
                    window.__patchShibuyaTileMaterial(m);
                  }
                });
                child.userData.isShibuyaTile = true;   // 識別フラグ (将来の除外判定用)
                child.castShadow = false;
                child.receiveShadow = false;
                // エッジ重畳 (法線角度 20° 以上の境界のみ)
                try {
                  const edges = new THREE.EdgesGeometry(child.geometry, 20);
                  const lineSegs = new THREE.LineSegments(edges, _edgeLineMat);
                  lineSegs.name = child.name + '-edges';
                  child.add(lineSegs);
                } catch (_) { /* 退化ジオメトリ等で失敗した場合はスキップ */ }
              }
            });
            obj.name = tileName;
            tileRoot.add(obj);
            loadedCount++;
            if (loadedCount === tiles.length) {
              // 全タイル完了: Z-up → Y-up 回転、XZ 中心を原点・Y 最小を 0 に平行移動
              tileRoot.rotation.x = -Math.PI / 2;
              tileRoot.updateMatrixWorld(true);
              const bbox = new THREE.Box3().setFromObject(tileRoot);
              const center = new THREE.Vector3(); bbox.getCenter(center);
              tileRoot.position.set(-center.x, -bbox.min.y, -center.z);
              tileRoot.updateMatrixWorld(true);
              // 案 SH-A: 原点真下に対して raycast し、ヒット高を Y=0 に合わせて接地
              //   これで (0, 1.3, 0) のプレイヤー視点がモデルの地面に立つ形になる
              const _rayDown = new THREE.Raycaster(
                new THREE.Vector3(0, 1000, 0),
                new THREE.Vector3(0, -1, 0),
                0, 2000
              );
              const _hits = _rayDown.intersectObject(tileRoot, true);
              if (_hits.length > 0) {
                const groundY = _hits[0].point.y;
                tileRoot.position.y -= groundY;
                log('shibuya ground raycast hit Y=' + groundY.toFixed(2) + ' → shifted', 'ok');
              } else {
                log('shibuya ground raycast miss (原点真下にメッシュなし)', 'warn');
              }
              tileRoot.updateMatrixWorld(true);
              log('shibuya tiles loaded (' + tiles.length + ' tiles)', 'ok');
              // ─ 案 CL-1: Shibuya 周辺 (±100m) の Height Field 構築 ─
              const hfd = _buildShibuyaHF(tileRoot);
              // ─ 5 要素を追加 (建物と非衝突、MD3 UI 流用) ─
              _populateShibuyaContent(hfd);
            }
          }, undefined, (err) => log('shibuya tile ' + tileName + ' load err', 'err'));
        }, undefined, (err) => log('shibuya mtl ' + tileName + ' load err', 'err'));
      });
    }
    window.__loadShibuyaIfNeeded = _loadShibuyaIfNeeded;
    let _currentTheme = 'default';
    // 日中プリセット: Google テーマ有効時に適用する光源強度
    const _googleLightPreset = { ambient: 0.87, dir: 1.0, point: 0.0 };
    // default テーマの光源値を退避 (Google ON 前の値、OFF で復元)
    //   sceneAmbient/Dir/Point broadcast 受信時もこのキャッシュを更新する
    const _defaultLightCache = { ambient: null, dir: null, point: null };
    window.__defaultLightCache = _defaultLightCache;
    window.__applyTheme = function(name) {
      if (name !== 'default' && name !== 'google' && name !== 'shibuya') return;
      // 案 A (lazy): 各テーマ選択時に初回構築をトリガー
      if (name === 'shibuya') _loadShibuyaIfNeeded();
      if (name === 'google' && typeof window.__spawnGoogleCityOnce === 'function') {
        window.__spawnGoogleCityOnce();
      }
      // ancientTree は完全削除 (案 X)
      const prev = _currentTheme;
      // ライティングプリセットの配信は master のみが担当。
      //   master が emit → 全クライアントが sceneAmbient/Dir/Point handler で受信・適用。
      //   これにより master のスライダー変更も同じ経路で全端末に反映される。
      if (ROLE === 'master' && socket && socket.connected) {
        if (name === 'google' && prev !== 'google') {
          _defaultLightCache.ambient = sceneAmbient ? sceneAmbient.intensity : 0;
          _defaultLightCache.dir     = dirLight     ? dirLight.intensity     : 0;
          _defaultLightCache.point   = point        ? point.intensity        : 0;
          socket.emit('sceneAmbient',    { intensity: _googleLightPreset.ambient });
          socket.emit('sceneDirLight',   { intensity: _googleLightPreset.dir });
          socket.emit('scenePointLight', { intensity: _googleLightPreset.point });
        } else if (name === 'default' && prev === 'google') {
          if (_defaultLightCache.ambient !== null) {
            socket.emit('sceneAmbient',    { intensity: _defaultLightCache.ambient });
            socket.emit('sceneDirLight',   { intensity: _defaultLightCache.dir });
            socket.emit('scenePointLight', { intensity: _defaultLightCache.point });
          }
        }
      }
      _currentTheme = name;
      // Plan B: linear Fog ベースに統一。near / far で切替 (density は未使用)
      //   ・Shibuya baseline: cyan (#edf7fc) near=20, far=150 (遠景が自然に溶ける)
      //   ・default / google : white (#ffffff) near=100, far=300 (フォグほぼ無効化)
      try {
        if (scene.fog) {
          if (name === 'shibuya') {
            scene.fog.color.setHex(0xedf7fc);
            scene.fog.near = 20;
            scene.fog.far  = 150;
          } else {
            scene.fog.color.setHex(0xffffff);
            scene.fog.near = 100;
            scene.fog.far  = 300;
          }
          // master の UI スライダー表示値も同期 (linear Fog なので near の値で代用)
          const _fi = document.getElementById('m-fog-density');
          if (_fi && document.activeElement !== _fi) _fi.value = scene.fog.near.toFixed(0);
          const _fc = document.getElementById('m-fog-density-cur');
          if (_fc) _fc.textContent = 'near=' + scene.fog.near.toFixed(0) + ' far=' + scene.fog.far.toFixed(0);
        }
      } catch (_) {}
      scene.traverse((obj) => {
        if (obj.userData && obj.userData.themeRestrict) {
          obj.visible = (obj.userData.themeRestrict === name);
        }
      });
      // 現在の選択対象が非表示になったら選択解除
      //   (建物選択パネル #m-selected-building の残留表示を防ぐ)
      if (typeof selectObject === 'function' && typeof selectedObject !== 'undefined' && selectedObject) {
        let node = selectedObject;
        let hidden = false;
        while (node) {
          if (node.userData && node.userData.themeRestrict && node.userData.themeRestrict !== name) {
            hidden = true; break;
          }
          node = node.parent;
        }
        if (hidden) selectObject(null);
      }
      // 念のため建物選択パネルを明示的に閉じる (選択対象が非建物のケースでも安全)
      const _bldgBox = document.getElementById('m-selected-building');
      const _bldgTagEl = document.getElementById('m-selected-building-tag');
      if (_bldgBox && _bldgTagEl) {
        const _u = (typeof selectedObject !== 'undefined' && selectedObject) ? selectedObject.userData : null;
        if (!_u || !_u.__isBuilding || (_u.themeRestrict && _u.themeRestrict !== name)) {
          _bldgBox.style.display = 'none';
          _bldgTagEl.textContent = '';
        }
      }
    };
    window.__getCurrentTheme = () => _currentTheme;
    window.__themeGoogleGroup = _themeGoogleGroup;

    // ===== Google テーマ内容: 空 (スカイドーム + 仰角ベース 3 色グラデ) =====
    (function _buildGoogleTheme() {
      // MeshBasicMaterial + onBeforeCompile で gradient 注入
      //   変数名入替 (修正B):
      //     uTopColor    = #edf7fc (= 地平線色、t=0 側)
      //     uMidColor    = #d9effb
      //     uBottomColor = #87ceeb (= 天頂色、t=1 側)
      //   t = elevation / (π/2)、t=0 が地平線、t=1 が天頂
      //   最終表示: 天頂=青 (uBottomColor) / 地平線=白 (uTopColor) ← ご指示通り
      //   toneMapped=false でスカイドームは tone mapping の対象外
      const skyGeom = new THREE.SphereGeometry(500, 32, 16);
      const skyUniforms = {
        uTopColor:               { value: new THREE.Color(0x87ceeb) },   // 天頂色 (t=0、名前と意味が一致)
        uMidColor:               { value: new THREE.Color(0xd9effb) },
        uBottomColor:            { value: new THREE.Color(0xedf7fc) },   // 地平線色 (t=1、名前と意味が一致)
        uCameraWorldPosition:    { value: new THREE.Vector3(0, 0, 0) },
        // 遷移閾値 (master パネル UI から直接操作、ローカル専用)
        uG1Start:                { value: 0.65 },
        uG1End:                  { value: 0.85 },
        uG2Start:                { value: 0.85 },
        uG2End:                  { value: 1.00 },
      };
      // 診断用: マスターパネル UI からアクセスできるようグローバル公開
      window.__skyUniforms = skyUniforms;
      const skyMat = new THREE.MeshBasicMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      });
      skyMat.onBeforeCompile = (shader) => {
        shader.uniforms.uTopColor            = skyUniforms.uTopColor;
        shader.uniforms.uMidColor            = skyUniforms.uMidColor;
        shader.uniforms.uBottomColor         = skyUniforms.uBottomColor;
        shader.uniforms.uCameraWorldPosition = skyUniforms.uCameraWorldPosition;
        shader.uniforms.uG1Start             = skyUniforms.uG1Start;
        shader.uniforms.uG1End               = skyUniforms.uG1End;
        shader.uniforms.uG2Start             = skyUniforms.uG2Start;
        shader.uniforms.uG2End               = skyUniforms.uG2End;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>',
            '#include <common>\nvarying vec3 vSkyWorldPos;')
          .replace('#include <begin_vertex>',
            '#include <begin_vertex>\nvSkyWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
        // 閾値を uniform 化: マスター UI から動的に変更可能
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>',
            '#include <common>\n' +
            'uniform vec3 uTopColor;\nuniform vec3 uMidColor;\nuniform vec3 uBottomColor;\n' +
            'uniform vec3 uCameraWorldPosition;\nuniform float uG1Start;\nuniform float uG1End;\n' +
            'uniform float uG2Start;\nuniform float uG2End;\nvarying vec3 vSkyWorldPos;')
          .replace('#include <color_fragment>',
            '#include <color_fragment>\n' +
            '{\n' +
            '  vec3 _skyDir = normalize(vSkyWorldPos - uCameraWorldPosition);\n' +
            '  float _elev = asin(clamp(_skyDir.y, -1.0, 1.0));\n' +
            '  float _t = clamp(1.0 - _elev / 1.5707963, 0.0, 1.0);\n' +
            '  float _g1 = smoothstep(uG1Start, uG1End, _t);\n' +
            '  float _g2 = smoothstep(uG2Start, uG2End, _t);\n' +
            '  vec3 _lower = mix(uTopColor, uMidColor, _g1);\n' +
            '  diffuseColor.rgb = mix(_lower, uBottomColor, _g2);\n' +
            '}');
      };
      skyMat.customProgramCacheKey = () => 'google-skydome-elev';
      const skyDome = new THREE.Mesh(skyGeom, skyMat);
      skyDome.name = 'google-skydome';
      skyDome.userData.themeRestrict = 'google';
      skyDome.renderOrder = -1000;
      skyDome.frustumCulled = false;
      _themeGoogleGroup.add(skyDome);
      // Shibuya skydome: 案 X で常時表示 (themeRestrict 剥離)
      //   効果13 ON の時のみ外部制御で visible=false に (壁+天井が見える室内モード)
      const shibuyaSky = new THREE.Mesh(skyGeom, skyMat);
      shibuyaSky.name = 'shibuya-skydome';
      shibuyaSky.renderOrder = -1000;
      shibuyaSky.frustumCulled = false;
      _themeShibuyaGroup.add(shibuyaSky);
      window.__shibuyaSky = shibuyaSky;
      // 毎フレーム カメラの world 座標を uniform に同期
      const _skyCamPos = skyUniforms.uCameraWorldPosition.value;
      window.__skySyncUpdater = () => {
        camera.getWorldPosition(_skyCamPos);
      };

      // ===== Google 検索エンジンをモチーフにした街の生成 (案C: architectural 細部) =====
      //   立方体・直方体・球体のみで構成、全サイズ・位置は 1m 単位 (整数)
      //   床面に設置するオブジェクトの角は 1m グリッドに沿う
      //   原点中心 10m × 10m (|x|<5 && |z|<5) エリアは配置禁止
      //   各建物 = 基礎 + 中層 + 柱 + 梁 + 窓枠 + 出入口 + バルコニー + パイプ + 屋上
      //   小さな詳細パーツは InstancedMesh で集約し draw call を抑制
      // 案 A (lazy build): Google 街並みは __applyTheme('google') 初回呼出まで構築を遅延
      //   起動時コスト削減。効果 5 ON 時に初回のみ 500〜1000ms の同期ブロックが発生
      let _googleCitySpawned = false;
      function _spawnGoogleCityOnce() {
        if (_googleCitySpawned) return;
        _googleCitySpawned = true;
        if (typeof log === 'function') log('[google city] lazy build start', 'ok');
        const _tBuildStart = performance.now();
        let _seed = 20261110;   // 再配置 seed (街レイアウト全更新)
        const rand = () => {
          _seed = (_seed * 1664525 + 1013904223) >>> 0;
          return _seed / 4294967296;
        };
        // integer in [lo, hi] inclusive
        const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
        const googleHex = [0x4285F4, 0xEA4335, 0xFBBC04, 0x34A853];   // 青 / 赤 / 黄 / 緑
        const whiteMat   = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.05 });
        const lightMat   = new THREE.MeshStandardMaterial({ color: 0xe8ecef, roughness: 0.7, metalness: 0.02 });
        const grayMat    = new THREE.MeshStandardMaterial({ color: 0xc8cfd4, roughness: 0.8, metalness: 0.02 });
        const googleMats = googleHex.map((c) => new THREE.MeshStandardMaterial({
          color: c, roughness: 0.4, metalness: 0.1,
          emissive: c, emissiveIntensity: 0.06,
        }));
        const cityRoot = new THREE.Group();
        cityRoot.name = 'google-city';
        cityRoot.userData.themeRestrict = 'google';
        // 画像面の衝突判定用: 建物 AABB を蓄積
        const _buildingAABBs = [];

        // === InstancedMesh (小パーツを 1m 立方体で集約、draw call 削減) ===
        const _detailGeo = new THREE.BoxGeometry(1, 1, 1);
        const INST_CAP = 12000;
        const _dummy = new THREE.Object3D();
        function _makeInst(mat) {
          const m = new THREE.InstancedMesh(_detailGeo, mat, INST_CAP);
          m.count = 0;
          return m;
        }
        const instWhite = _makeInst(whiteMat);
        const instLight = _makeInst(lightMat);
        const instGray  = _makeInst(grayMat);
        const instG     = googleMats.map((m) => _makeInst(m));
        // 詳細パーツ追加ヘルパ (角座標 + サイズ、整数 m)
        function _addInst(inst, gx, gy, gz, w, h, d) {
          if (inst.count >= INST_CAP) return;
          _dummy.position.set(gx + w / 2, gy + h / 2, gz + d / 2);
          _dummy.scale.set(w, h, d);
          _dummy.rotation.set(0, 0, 0);
          _dummy.updateMatrix();
          inst.setMatrixAt(inst.count, _dummy.matrix);
          inst.count++;
        }
        function _pickNeutralInst() {
          const r = rand();
          if (r < 0.5) return instWhite;
          if (r < 0.85) return instLight;
          return instGray;
        }

        // === 複合建物の生成 (基礎 + 中層 + 柱 + 梁 + 窓枠 + 出入口 + バルコニー + パイプ + 屋上) ===
        //   各建物を THREE.Group にまとめ、命名タグ (bldg-NNN) を付与
        let _bldgIdCounter = 0;
        // 個別建物の z 方向シフト (m)。ユーザー指定による微調整
        //   生成時 gz 自体をずらすため、以降の柱/梁/窓/パイプ等すべての子パーツと
        //   AABB が追従。後段の画像面配置ループは更新後の AABB で衝突回避するため、
        //   建物に衝突しうる白い面は自動的に別位置に配置される。
        const _bldgZShiftTable = { 76: 3, 82: -1, 93: -2, 94: 2, 103: -2 };
        function _buildComplex(gx, gz, footW, footD, maxH) {
          // 建物グループ (以後 base/section/top はこの group の子にする)
          _bldgIdCounter++;
          const bldgTag = 'bldg-' + String(_bldgIdCounter).padStart(3, '0');
          // 指定された z シフトを適用 (この後のすべての gz 利用箇所に反映)
          const zShift = _bldgZShiftTable[_bldgIdCounter] || 0;
          if (zShift !== 0) gz += zShift;
          const bldgGroup = new THREE.Group();
          bldgGroup.name = bldgTag;
          bldgGroup.userData.buildingTag = bldgTag;
          bldgGroup.userData.__isBuilding = true;
          cityRoot.add(bldgGroup);
          // 衝突判定用 AABB (バルコニー・パイプの張り出し 1m + 屋上塔屋 +4m を加算)
          _buildingAABBs.push({
            minX: gx - 1, maxX: gx + footW + 1,
            minZ: gz - 1, maxZ: gz + footD + 1,
            minY: 0,      maxY: maxH + 4,
          });
          // ─ 基礎層: 床面接地、角が (gx, gz) の整数グリッド ─
          const baseH = randInt(2, 4);
          const baseMat = (rand() < 0.5) ? whiteMat : lightMat;
          const base = new THREE.Mesh(new THREE.BoxGeometry(footW, baseH, footD), baseMat);
          base.position.set(gx + footW / 2, baseH / 2, gz + footD / 2);
          bldgGroup.add(base);
          // 建物全体の有効最大高 (後段の中層計算で使用)
          let curY = baseH;
          let curW = footW, curD = footD;
          let curGx = gx, curGz = gz;
          // 各フロア境界 Y を記録 (梁・窓配置用)
          const floorYs = [baseH];
          // ─ 階段状の中層 ─
          const stacks = randInt(3, 6);
          for (let s = 0; s < stacks; s++) {
            if (curW <= 2 || curD <= 2 || curY >= maxH - 2) break;
            const shrinkX = 2 * randInt(0, 2);
            const shrinkZ = 2 * randInt(0, 2);
            const nextW = Math.max(2, curW - shrinkX);
            const nextD = Math.max(2, curD - shrinkZ);
            const sectH = randInt(3, 6);
            if (curY + sectH > maxH) break;
            const offX = Math.floor((curW - nextW) / 2);
            const offZ = Math.floor((curD - nextD) / 2);
            const nextGx = curGx + offX;
            const nextGz = curGz + offZ;
            const matRoll = rand();
            const sectMat = matRoll < 0.08 ? googleMats[randInt(0, 3)]
                          : matRoll < 0.55 ? whiteMat
                          : matRoll < 0.85 ? lightMat
                                            : grayMat;
            const section = new THREE.Mesh(new THREE.BoxGeometry(nextW, sectH, nextD), sectMat);
            section.position.set(nextGx + nextW / 2, curY + sectH / 2, nextGz + nextD / 2);
            bldgGroup.add(section);
            curY += sectH;
            curW = nextW;
            curD = nextD;
            curGx = nextGx;
            curGz = nextGz;
            floorYs.push(curY);
          }
          const totalH = curY;

          // ─ 四隅の柱 (縦長) ─ 基礎層の 4 角に 1m×totalH×1m の柱
          const pillarInst = _pickNeutralInst();
          _addInst(pillarInst, gx,              0, gz,              1, totalH, 1);
          _addInst(pillarInst, gx + footW - 1,  0, gz,              1, totalH, 1);
          _addInst(pillarInst, gx,              0, gz + footD - 1,  1, totalH, 1);
          _addInst(pillarInst, gx + footW - 1,  0, gz + footD - 1,  1, totalH, 1);

          // ─ 横梁: 各フロア境界 Y に 1m 高の horizontal band (4 面) ─
          for (let fi = 0; fi < floorYs.length - 1; fi++) {
            const fy = floorYs[fi];
            if (fy + 1 > totalH) break;
            const beamInst = _pickNeutralInst();
            // 下側セクションサイズをフットプリントとして梁を貼る
            const fw = (fi === 0) ? footW : footW;   // 基礎幅維持 (近似)
            const fd = (fi === 0) ? footD : footD;
            // 前面 (-Z): 幅 = footW、高さ 1、奥行き 1
            _addInst(beamInst, gx,              fy, gz,              fw, 1, 1);
            // 後面 (+Z)
            _addInst(beamInst, gx,              fy, gz + fd - 1,     fw, 1, 1);
            // 左面 (-X)
            _addInst(beamInst, gx,              fy, gz + 1,          1, 1, fd - 2);
            // 右面 (+X)
            _addInst(beamInst, gx + fw - 1,     fy, gz + 1,          1, 1, fd - 2);
          }

          // ─ 窓グリッド: 基礎 + 各中層の各 facade に 2m×2m 窓を並べる ─
          //   各窓 = 4 枚の 1m 枠 (枠: neutral、たまに中央に Google 色の窓タイル) ─
          function _addWindowFrame(fx, fy, fz, side) {
            // 窓 2m×2m の角 (x1,y1)〜(x2,y2) に 1m 立方体を 4 つ配置
            // side: 0=-Z (前), 1=+Z (後), 2=-X (左), 3=+X (右)
            const frameInst = _pickNeutralInst();
            if (side === 0 || side === 1) {
              // Z 面: 窓は XY 平面、1m 厚さ 1
              _addInst(frameInst, fx,     fy,     fz, 1, 1, 1);   // 左下
              _addInst(frameInst, fx + 1, fy,     fz, 1, 1, 1);   // 右下
              _addInst(frameInst, fx,     fy + 1, fz, 1, 1, 1);   // 左上
              _addInst(frameInst, fx + 1, fy + 1, fz, 1, 1, 1);   // 右上
              // 10% で中央に Google 色のタイル
              if (rand() < 0.1) {
                const tileInst = instG[randInt(0, 3)];
                _addInst(tileInst, fx + 0, fy + 0, fz, 2, 2, 1);
              }
            } else {
              // X 面: 窓は YZ 平面
              _addInst(frameInst, fx, fy,     fz,     1, 1, 1);
              _addInst(frameInst, fx, fy,     fz + 1, 1, 1, 1);
              _addInst(frameInst, fx, fy + 1, fz,     1, 1, 1);
              _addInst(frameInst, fx, fy + 1, fz + 1, 1, 1, 1);
              if (rand() < 0.1) {
                const tileInst = instG[randInt(0, 3)];
                _addInst(tileInst, fx, fy, fz, 1, 2, 2);
              }
            }
          }
          // 各フロアの中間 Y に 1 列の窓
          for (let fi = 0; fi < floorYs.length - 1; fi++) {
            const fy = floorYs[fi] + 1;
            const fh = floorYs[fi + 1] - floorYs[fi];
            if (fh < 4 || fy + 2 > totalH) continue;
            // 前面 (-Z): 窓は gx+1〜gx+footW-3 の範囲に 3m 間隔で
            for (let wx = gx + 2; wx <= gx + footW - 3; wx += 3) {
              _addWindowFrame(wx, fy, gz, 0);
            }
            // 後面 (+Z)
            for (let wx = gx + 2; wx <= gx + footW - 3; wx += 3) {
              _addWindowFrame(wx, fy, gz + footD - 1, 1);
            }
            // 左面 (-X)
            for (let wz = gz + 2; wz <= gz + footD - 3; wz += 3) {
              _addWindowFrame(gx, fy, wz, 2);
            }
            // 右面 (+X)
            for (let wz = gz + 2; wz <= gz + footD - 3; wz += 3) {
              _addWindowFrame(gx + footW - 1, fy, wz, 3);
            }
          }

          // ─ 出入口 (ground floor、1 facade 選択、3m 高 × 2m 幅の開口を枠で表現) ─
          const entranceSide = randInt(0, 3);
          {
            const frameInst = _pickNeutralInst();
            // 2m 幅の開口、両側に 1m 柱 (jamb)、上に 1m 梁 (lintel)
            if (entranceSide === 0) {
              // 前面 (-Z)
              const ex = gx + Math.floor((footW - 2) / 2);
              _addInst(frameInst, ex - 1, 0, gz,     1, 3, 1);
              _addInst(frameInst, ex + 2, 0, gz,     1, 3, 1);
              _addInst(frameInst, ex,     3, gz,     2, 1, 1);
            } else if (entranceSide === 1) {
              const ex = gx + Math.floor((footW - 2) / 2);
              _addInst(frameInst, ex - 1, 0, gz + footD - 1, 1, 3, 1);
              _addInst(frameInst, ex + 2, 0, gz + footD - 1, 1, 3, 1);
              _addInst(frameInst, ex,     3, gz + footD - 1, 2, 1, 1);
            } else if (entranceSide === 2) {
              const ez = gz + Math.floor((footD - 2) / 2);
              _addInst(frameInst, gx, 0, ez - 1, 1, 3, 1);
              _addInst(frameInst, gx, 0, ez + 2, 1, 3, 1);
              _addInst(frameInst, gx, 3, ez,     1, 1, 2);
            } else {
              const ez = gz + Math.floor((footD - 2) / 2);
              _addInst(frameInst, gx + footW - 1, 0, ez - 1, 1, 3, 1);
              _addInst(frameInst, gx + footW - 1, 0, ez + 2, 1, 3, 1);
              _addInst(frameInst, gx + footW - 1, 3, ez,     1, 1, 2);
            }
          }

          // ─ バルコニー (30% の建物、中層の 1 面に 3m× 1m の張り出し + 手摺り) ─
          if (totalH >= 10 && rand() < 0.3) {
            const balcSide = randInt(0, 3);
            const balcY = randInt(Math.floor(totalH * 0.3), Math.floor(totalH * 0.7));
            const balcW = 3;
            if (balcSide === 0) {
              const bx = gx + randInt(1, footW - balcW - 1);
              const balcInst = _pickNeutralInst();
              _addInst(balcInst, bx, balcY - 1, gz - 1,     balcW, 1, 1);        // deck
              _addInst(balcInst, bx, balcY,     gz - 1,     1,     1, 1);        // post L
              _addInst(balcInst, bx + balcW - 1, balcY, gz - 1, 1, 1, 1);        // post R
              _addInst(balcInst, bx, balcY + 1, gz - 1,     balcW, 1, 1);        // rail (top)
            } else if (balcSide === 1) {
              const bx = gx + randInt(1, footW - balcW - 1);
              const balcInst = _pickNeutralInst();
              _addInst(balcInst, bx, balcY - 1, gz + footD,     balcW, 1, 1);
              _addInst(balcInst, bx, balcY,     gz + footD,     1,     1, 1);
              _addInst(balcInst, bx + balcW - 1, balcY, gz + footD, 1, 1, 1);
              _addInst(balcInst, bx, balcY + 1, gz + footD,     balcW, 1, 1);
            } else if (balcSide === 2) {
              const bz = gz + randInt(1, footD - balcW - 1);
              const balcInst = _pickNeutralInst();
              _addInst(balcInst, gx - 1, balcY - 1, bz,     1, 1, balcW);
              _addInst(balcInst, gx - 1, balcY,     bz,     1, 1, 1);
              _addInst(balcInst, gx - 1, balcY, bz + balcW - 1, 1, 1, 1);
              _addInst(balcInst, gx - 1, balcY + 1, bz,     1, 1, balcW);
            } else {
              const bz = gz + randInt(1, footD - balcW - 1);
              const balcInst = _pickNeutralInst();
              _addInst(balcInst, gx + footW, balcY - 1, bz,     1, 1, balcW);
              _addInst(balcInst, gx + footW, balcY,     bz,     1, 1, 1);
              _addInst(balcInst, gx + footW, balcY, bz + balcW - 1, 1, 1, 1);
              _addInst(balcInst, gx + footW, balcY + 1, bz,     1, 1, balcW);
            }
          }

          // ─ 外付けパイプ (1〜2 本、1m × totalH × 1m の細い縦ライン、Google 色 or neutral) ─
          const pipeN = randInt(0, 2);
          for (let p = 0; p < pipeN; p++) {
            const useColor = rand() < 0.3;
            const pipeInst = useColor ? instG[randInt(0, 3)] : _pickNeutralInst();
            const pipeSide = randInt(0, 3);
            if (pipeSide === 0) {
              const px = gx + randInt(1, footW - 2);
              _addInst(pipeInst, px, 0, gz - 1,     1, totalH, 1);
            } else if (pipeSide === 1) {
              const px = gx + randInt(1, footW - 2);
              _addInst(pipeInst, px, 0, gz + footD, 1, totalH, 1);
            } else if (pipeSide === 2) {
              const pz = gz + randInt(1, footD - 2);
              _addInst(pipeInst, gx - 1, 0, pz, 1, totalH, 1);
            } else {
              const pz = gz + randInt(1, footD - 2);
              _addInst(pipeInst, gx + footW, 0, pz, 1, totalH, 1);
            }
          }

          // ─ 屋上ユニット (塔屋、50% で) ─
          if (curW >= 3 && curD >= 3 && rand() < 0.5) {
            const tw = Math.min(curW - 2, randInt(2, 3));
            const td = Math.min(curD - 2, randInt(2, 3));
            const th = randInt(2, 4);
            const tx = curGx + Math.floor((curW - tw) / 2);
            const tz = curGz + Math.floor((curD - td) / 2);
            const topMat = rand() < 0.3 ? googleMats[randInt(0, 3)] : lightMat;
            const top = new THREE.Mesh(new THREE.BoxGeometry(tw, th, td), topMat);
            top.position.set(tx + tw / 2, curY + th / 2, tz + td / 2);
            bldgGroup.add(top);
          }
          // ─ 建物選択用 hit mesh (透明・raycast のみ対象) ─
          //   建物の XZ フットプリント × 高さ totalH の AABB を内包する invisible Box
          const hitMat = new THREE.MeshBasicMaterial({
            transparent: true, opacity: 0, depthWrite: false,
          });
          const hitMesh = new THREE.Mesh(new THREE.BoxGeometry(footW, totalH, footD), hitMat);
          hitMesh.position.set(gx + footW / 2, totalH / 2, gz + footD / 2);
          hitMesh.name = bldgTag;
          hitMesh.userData.buildingTag = bldgTag;
          hitMesh.userData.__isBuilding = true;
          bldgGroup.add(hitMesh);
          _buildingHitMeshes.push(hitMesh);
        }

        // === グリッド配置 (角は 1m グリッドに整列) ===
        //   方針2: 禁止エリア (10m × 10m = [-5,5]×[-5,5]) に重なるセルは、
        //         セル矩形をクリップして残った "valid region" 内に建物を配置
        //         結果として空白はちょうど 10m × 10m に収まる
        const CELL = 15;
        const CELLS = 12;
        const HALF = CELLS / 2;
        const FORB = 5;   // 禁止エリア半径 (= 10m × 10m)
        // セル矩形から禁止エリアを除いた "valid region" を返す (なければ null)
        function _validRegionForCell(cellMinX, cellMinZ) {
          const cellMaxX = cellMinX + CELL;
          const cellMaxZ = cellMinZ + CELL;
          // セルが禁止エリアと重なるか?
          const overlapsX = (cellMinX < FORB && cellMaxX > -FORB);
          const overlapsZ = (cellMinZ < FORB && cellMaxZ > -FORB);
          if (!overlapsX || !overlapsZ) {
            // 禁止エリアと重ならない → セル全体が使える
            return { minX: cellMinX, maxX: cellMaxX, minZ: cellMinZ, maxZ: cellMaxZ };
          }
          // 両軸で重なる場合、セルを 1 象限に clip (禁止エリアから遠い側)
          let nMinX = cellMinX, nMaxX = cellMaxX;
          let nMinZ = cellMinZ, nMaxZ = cellMaxZ;
          // X 方向 clip: セル中心が原点より負側なら右端を -5 に、正側なら左端を 5 に
          const cxC = (cellMinX + cellMaxX) / 2;
          if (cxC < 0) nMaxX = Math.min(nMaxX, -FORB);
          else         nMinX = Math.max(nMinX,  FORB);
          const czC = (cellMinZ + cellMaxZ) / 2;
          if (czC < 0) nMaxZ = Math.min(nMaxZ, -FORB);
          else         nMinZ = Math.max(nMinZ,  FORB);
          const w = nMaxX - nMinX;
          const d = nMaxZ - nMinZ;
          if (w < 3 || d < 3) return null;   // valid region が小さすぎる
          return { minX: nMinX, maxX: nMaxX, minZ: nMinZ, maxZ: nMaxZ };
        }
        for (let gcx = 0; gcx < CELLS; gcx++) {
          for (let gcz = 0; gcz < CELLS; gcz++) {
            const cellGx = Math.round((gcx - HALF) * CELL);
            const cellGz = Math.round((gcz - HALF) * CELL);
            // (ancientTree は themeRestrict='default' で Google テーマでは非表示のため
            //  回避ロジックを削除: 右下象限に建物を配置して均一化)
            // 道路: 20% の確率でセルをスキップ
            if (rand() < 0.20) continue;
            // valid region を計算 (禁止エリアで clip 済)
            const vr = _validRegionForCell(cellGx, cellGz);
            if (!vr) continue;
            const availW = vr.maxX - vr.minX;
            const availD = vr.maxZ - vr.minZ;
            // フットプリント (1m 単位)、valid 領域に合わせて clip
            let footW = Math.min(randInt(8, 12), availW);
            let footD = Math.min(randInt(8, 12), availD);
            if (footW < 3 || footD < 3) continue;
            const offX = randInt(0, availW - footW);
            const offZ = randInt(0, availD - footD);
            const gx = vr.minX + offX;
            const gz = vr.minZ + offZ;
            const maxH = randInt(5, 50);
            _buildComplex(gx, gz, footW, footD, maxH);
          }
        }

        // === 空中浮遊キューブ (画像4、ドリーミーな要素) ===
        //   1m 単位サイズ、1m 単位位置
        for (let i = 0; i < 100; i++) {
          const s = randInt(1, 2);
          const x = randInt(-90, 90);
          const z = randInt(-90, 90);
          const y = randInt(30, 85);
          const useColor = rand() < 0.4;
          const mat = useColor ? googleMats[randInt(0, 3)] : whiteMat;
          const f = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), mat);
          f.position.set(x + s / 2, y + s / 2, z + s / 2);
          f.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
          cityRoot.add(f);
        }

        // === Google ロゴ 4 色の大球 (象限に配置) ===
        //   床面接地、XZ は 1m グリッド整数、半径も整数 m
        const logoSpheres = [
          { x:  35, z: -30, r: 3, c: 0 },   // 青
          { x: -45, z:  25, r: 3, c: 1 },   // 赤
          { x:  25, z:  45, r: 3, c: 2 },   // 黄
          { x: -30, z: -50, r: 3, c: 3 },   // 緑
        ];
        logoSpheres.forEach((s) => {
          const mesh = new THREE.Mesh(new THREE.SphereGeometry(s.r, 24, 16), googleMats[s.c]);
          mesh.position.set(s.x, s.r, s.z);
          cityRoot.add(mesh);
        });

        // === 小球をランダム散布 (画像2 の装飾要素、整数 m) ===
        for (let i = 0; i < 30; i++) {
          const r = randInt(1, 2);
          const x = randInt(-75, 75);
          const z = randInt(-75, 75);
          // 10m × 10m 禁止エリアを回避 (|x|<5 && |z|<5)
          if (Math.abs(x) < 5 && Math.abs(z) < 5) continue;
          const y = r + randInt(0, 20);
          const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(r, 16, 12),
            googleMats[randInt(0, 3)]
          );
          sphere.position.set(x, y, z);
          cityRoot.add(sphere);
        }

        // === 15 種類の Material Design 3 風 Web アプリ UI (CanvasTexture) ===
        //   MD3 フォーマット (丸角、elevated card、FAB、typography scale) を参照
        //   サービス名・ロゴはすべて架空、実在ブランドの再現なし
        // ─ MD3 helpers ─
        function _rr(g, x, y, w, h, r) {
          g.beginPath();
          g.moveTo(x + r, y);
          g.lineTo(x + w - r, y); g.arcTo(x + w, y, x + w, y + r, r);
          g.lineTo(x + w, y + h - r); g.arcTo(x + w, y + h, x + w - r, y + h, r);
          g.lineTo(x + r, y + h); g.arcTo(x, y + h, x, y + h - r, r);
          g.lineTo(x, y + r); g.arcTo(x, y, x + r, y, r);
          g.closePath();
        }
        function _sh(g, blur, dy, a) {
          g.shadowColor = 'rgba(0,0,0,' + a + ')';
          g.shadowBlur = blur; g.shadowOffsetX = 0; g.shadowOffsetY = dy;
        }
        function _nosh(g) {
          g.shadowColor = 'transparent';
          g.shadowBlur = 0; g.shadowOffsetY = 0;
        }
        function _bar(g, W, bg, on, title) {
          g.fillStyle = bg; g.fillRect(0, 0, W, 76);
          g.fillStyle = on; g.font = '500 24px Roboto, sans-serif';
          g.textAlign = 'left'; g.fillText(title, 28, 48);
        }
        function _fab(g, W, H, bg, on, icon) {
          _sh(g, 16, 6, 0.28);
          g.fillStyle = bg;
          _rr(g, W - 92, H - 92, 64, 64, 20); g.fill();
          _nosh(g);
          g.fillStyle = on; g.font = 'bold 30px sans-serif';
          g.textAlign = 'center'; g.fillText(icon, W - 60, H - 50);
          g.textAlign = 'left';
        }
        function _navbar(g, W, H, items, aIdx, surf, active, onAct, inAct) {
          g.fillStyle = surf; g.fillRect(0, H - 76, W, 76);
          const iw = W / items.length;
          items.forEach((it, i) => {
            const cx = iw * (i + 0.5);
            const act = (i === aIdx);
            if (act) { g.fillStyle = active; _rr(g, cx - 30, H - 66, 60, 32, 16); g.fill(); }
            g.fillStyle = act ? onAct : inAct;
            g.font = '18px sans-serif'; g.textAlign = 'center';
            g.fillText(it[0], cx, H - 44);
            g.fillStyle = act ? active : inAct;
            g.font = '500 11px sans-serif';
            g.fillText(it[1], cx, H - 14);
          });
          g.textAlign = 'left';
        }
        // 面サイズに合わせて個別キャンバスを生成 (案A: 歪みゼロ)
        //   1m = 128px、最小 128px (1m 面)、最大 768px (6m 面)
        function _makeUITexFor(drawFn, planeW, planeH) {
          const px = 128;
          const cv = document.createElement('canvas');
          cv.width = Math.round(planeW * px);
          cv.height = Math.round(planeH * px);
          const g = cv.getContext('2d');
          drawFn(g, cv.width, cv.height);
          const t = new THREE.CanvasTexture(cv);
          t.needsUpdate = true;
          return t;
        }
        // ── 各 UI drawer (MD3 スタイル) ──
        // 共通: _wrap helper
        function _wrap(g, text, maxW) {
          const words = text.split(' ');
          const out = []; let cur = '';
          for (const w of words) {
            const t = cur ? cur + ' ' + w : w;
            if (g.measureText(t).width > maxW) { out.push(cur); cur = w; }
            else cur = t;
          }
          if (cur) out.push(cur);
          return out;
        }
        // 1. MailBox — primary #6750A4
        function _ui_mail(g, W, H) {
          g.fillStyle = '#FFFBFE'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#EADDFF', '#21005E', 'Inbox');
          _sh(g, 6, 2, 0.06);
          g.fillStyle = '#E8DEF8';
          _rr(g, 20, 96, W - 40, 48, 24); g.fill();
          _nosh(g);
          g.fillStyle = '#625B71'; g.font = '14px sans-serif';
          g.fillText('🔍  Search mail', 56, 125);
          const items = [
            { n: 'Aiko Tanaka', s: 'Project kickoff tomorrow', p: 'A', c: '#6750A4' },
            { n: 'Noah Smith',  s: 'Design review notes',       p: 'N', c: '#B3261E' },
            { n: 'Hana Lee',    s: 'Lunch this Friday?',         p: 'H', c: '#386A20' },
            { n: 'Ren Watari',  s: 'Weekly report attached',     p: 'R', c: '#7D5260' },
            { n: 'Mia Park',    s: 'Thanks for the feedback',    p: 'M', c: '#006A6B' },
            { n: 'Jun Sato',    s: 'Draft ready for review',     p: 'J', c: '#9C4146' },
          ];
          for (let i = 0; i < items.length; i++) {
            const y = 164 + i * 50;
            g.fillStyle = items[i].c;
            g.beginPath(); g.arc(40, y + 20, 20, 0, 6.28); g.fill();
            g.fillStyle = '#fff'; g.font = 'bold 16px sans-serif';
            g.textAlign = 'center'; g.fillText(items[i].p, 40, y + 26);
            g.textAlign = 'left';
            g.fillStyle = '#1C1B1F'; g.font = '500 15px sans-serif';
            g.fillText(items[i].n, 72, y + 16);
            g.fillStyle = '#49454E'; g.font = '13px sans-serif';
            g.fillText(items[i].s, 72, y + 34);
          }
          _fab(g, W, H, '#6750A4', '#FFFFFF', '✎');
        }
        // 2. MonthPlanner — primary #006A6B (teal)
        function _ui_calendar(g, W, H) {
          g.fillStyle = '#F7FDFC'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#6FF7F7', '#002020', 'November');
          const dow = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
          const cw = (W - 32) / 7;
          g.fillStyle = '#49454E'; g.font = '500 12px sans-serif';
          g.textAlign = 'center';
          dow.forEach((d, i) => g.fillText(d, 16 + cw * (i + 0.5), 112));
          const ch = 44; let day = 1;
          for (let r = 0; r < 5; r++) {
            for (let c = 0; c < 7; c++) {
              const x = 16 + cw * c, y = 128 + ch * r;
              if (day > 30) continue;
              const isToday = (day === 9);
              if (isToday) { g.fillStyle = '#006A6B'; g.beginPath(); g.arc(x + cw / 2, y + 20, 18, 0, 6.28); g.fill(); }
              g.fillStyle = isToday ? '#FFFFFF' : '#1C1B1F';
              g.font = (isToday ? 'bold ' : '') + '15px sans-serif';
              g.fillText(String(day), x + cw / 2, y + 25);
              if (day % 3 === 0) { g.fillStyle = '#006A6B'; g.beginPath(); g.arc(x + cw / 2, y + 36, 3, 0, 6.28); g.fill(); }
              day++;
            }
          }
          g.textAlign = 'left';
          _sh(g, 10, 2, 0.08);
          g.fillStyle = '#FFFFFF';
          _rr(g, 16, 352, W - 32, 110, 24); g.fill();
          _nosh(g);
          g.fillStyle = '#1C1B1F'; g.font = '500 13px sans-serif';
          g.fillText('TODAY · NOV 9', 32, 378);
          g.fillStyle = '#006A6B'; _rr(g, 32, 390, 4, 54, 2); g.fill();
          g.fillStyle = '#1C1B1F'; g.font = '500 16px sans-serif';
          g.fillText('Design Sync', 48, 410);
          g.fillStyle = '#49454E'; g.font = '13px sans-serif';
          g.fillText('10:00 — 11:00  ·  Studio A', 48, 432);
          _fab(g, W, H, '#006A6B', '#FFFFFF', '+');
        }
        // 3. Atlas — primary #006E1C
        function _ui_map(g, W, H) {
          g.fillStyle = '#E6F4EA'; g.fillRect(0, 0, W, H);
          g.strokeStyle = '#FFFFFF'; g.lineWidth = 14; g.lineCap = 'round';
          g.beginPath();
          g.moveTo(0, H * 0.3); g.lineTo(W, H * 0.33);
          g.moveTo(0, H * 0.68); g.lineTo(W, H * 0.72);
          g.moveTo(W * 0.25, 0); g.lineTo(W * 0.22, H);
          g.moveTo(W * 0.72, 0); g.lineTo(W * 0.75, H);
          g.stroke();
          g.fillStyle = '#C3EAC6'; _rr(g, W * 0.76, H * 0.1, W * 0.2, H * 0.2, 16); g.fill();
          g.fillStyle = '#AADEF0';
          g.beginPath(); g.ellipse(W * 0.4, H * 0.82, 110, 55, 0, 0, 6.28); g.fill();
          const pins = [
            { x: 0.42, y: 0.42, c: '#B3261E', k: '★' },
            { x: 0.62, y: 0.55, c: '#006E1C', k: '◉' },
            { x: 0.82, y: 0.44, c: '#1A73E8', k: '●' },
          ];
          pins.forEach(p => {
            const px = W * p.x, py = H * p.y;
            _sh(g, 10, 4, 0.3); g.fillStyle = p.c;
            g.beginPath(); g.arc(px, py, 20, 0, 6.28); g.fill();
            _nosh(g);
            g.fillStyle = '#fff'; g.font = 'bold 16px sans-serif';
            g.textAlign = 'center'; g.fillText(p.k, px, py + 6);
            g.textAlign = 'left';
          });
          _sh(g, 12, 3, 0.15);
          g.fillStyle = '#FFFFFF'; _rr(g, 20, 20, W - 40, 56, 28); g.fill();
          _nosh(g);
          g.fillStyle = '#49454E'; g.font = '14px sans-serif';
          g.fillText('🔍  Search places', 56, 54);
          _sh(g, 14, 4, 0.12);
          g.fillStyle = '#FFFFFF';
          _rr(g, 0, H - 132, W, 160, 28); g.fill();
          _nosh(g);
          g.fillStyle = '#C8C5CA'; _rr(g, W / 2 - 18, H - 122, 36, 4, 2); g.fill();
          g.fillStyle = '#1C1B1F'; g.font = '500 18px sans-serif';
          g.fillText('Blue Hour Cafe', 24, H - 86);
          g.fillStyle = '#49454E'; g.font = '13px sans-serif';
          g.fillText('★ 4.6 (120)  ·  Open until 10pm', 24, H - 62);
          g.fillStyle = '#006E1C'; _rr(g, 24, H - 48, 130, 32, 16); g.fill();
          g.fillStyle = '#fff'; g.font = '500 13px sans-serif';
          g.textAlign = 'center'; g.fillText('DIRECTIONS', 89, H - 27);
          g.textAlign = 'left';
          g.strokeStyle = '#006E1C'; g.lineWidth = 2;
          _rr(g, 168, H - 48, 120, 32, 16); g.stroke();
          g.fillStyle = '#006E1C'; g.font = '500 13px sans-serif';
          g.textAlign = 'center'; g.fillText('SAVE', 228, H - 27);
          g.textAlign = 'left';
        }
        // 4. VideoReel — primary #B3261E
        function _ui_video(g, W, H) {
          g.fillStyle = '#FFFBFE'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#FFDAD4', '#410001', 'VideoReel');
          const chips = ['All', 'Music', 'Gaming', 'News', 'Live'];
          let cx = 20;
          g.font = '500 13px sans-serif';
          chips.forEach((c, i) => {
            const w = g.measureText(c).width + 28;
            g.fillStyle = i === 0 ? '#1C1B1F' : '#F7F2FA';
            _rr(g, cx, 92, w, 32, 16); g.fill();
            if (i !== 0) { g.strokeStyle = '#CAC4D0'; g.lineWidth = 1; _rr(g, cx, 92, w, 32, 16); g.stroke(); }
            g.fillStyle = i === 0 ? '#FFFFFF' : '#1C1B1F';
            g.textAlign = 'center'; g.fillText(c, cx + w / 2, 113);
            cx += w + 8;
          });
          g.textAlign = 'left';
          const vids = [
            { t: 'Journey Through the Alps', ch: 'Travel Nook', v: '128K views', d: '14:22', c: '#5C6BC0' },
            { t: 'Coding with Coffee',       ch: 'DevCast',     v: '42K views',  d: '08:10', c: '#8D6E63' },
            { t: 'Ambient Rain  2 hours',    ch: 'SoundScapes', v: '890K views', d: '2:00:00', c: '#37474F' },
          ];
          vids.forEach((v, i) => {
            const y = 148 + i * 120;
            g.fillStyle = v.c; _rr(g, 16, y, W - 32, 84, 16); g.fill();
            g.fillStyle = 'rgba(0,0,0,0.7)';
            _rr(g, W - 72, y + 60, 52, 20, 6); g.fill();
            g.fillStyle = '#fff'; g.font = '11px sans-serif';
            g.textAlign = 'center'; g.fillText(v.d, W - 46, y + 75);
            g.textAlign = 'left';
            g.fillStyle = 'rgba(255,255,255,0.95)';
            g.beginPath(); g.arc(W / 2, y + 42, 22, 0, 6.28); g.fill();
            g.fillStyle = v.c;
            g.beginPath();
            g.moveTo(W / 2 - 7, y + 32); g.lineTo(W / 2 - 7, y + 52);
            g.lineTo(W / 2 + 11, y + 42); g.closePath(); g.fill();
            g.fillStyle = '#1C1B1F'; g.font = '500 14px sans-serif';
            g.fillText(v.t, 16, y + 104);
            g.fillStyle = '#49454E'; g.font = '12px sans-serif';
            g.fillText(v.ch + '  ·  ' + v.v, 16, y + 121);
          });
        }
        // 5. ShopMart — primary #825500 (amber)
        function _ui_shop(g, W, H) {
          g.fillStyle = '#FFFBFF'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#FFDDAE', '#2A1800', 'ShopMart');
          const prods = [
            { n: 'Headphones',  p: '¥8,980',  c: '#5C6BC0', b: '#E8EAF6' },
            { n: 'Backpack',    p: '¥12,500', c: '#8D6E63', b: '#EFEBE9' },
            { n: 'Smart Watch', p: '¥24,800', c: '#424242', b: '#ECEFF1' },
            { n: 'Camera',      p: '¥48,000', c: '#616161', b: '#F5F5F5' },
            { n: 'Sneakers',    p: '¥6,500',  c: '#E53935', b: '#FFEBEE' },
            { n: 'Ceramic Mug', p: '¥1,980',  c: '#43A047', b: '#E8F5E9' },
          ];
          for (let i = 0; i < 6; i++) {
            const col = i % 2, row = Math.floor(i / 2);
            const cardW = (W - 48) / 2;
            const x = 16 + col * (cardW + 16);
            const y = 96 + row * 130;
            _sh(g, 6, 2, 0.08);
            g.fillStyle = '#FFFFFF'; _rr(g, x, y, cardW, 118, 20); g.fill();
            _nosh(g);
            g.fillStyle = prods[i].b; _rr(g, x + 8, y + 8, cardW - 16, 60, 14); g.fill();
            g.fillStyle = prods[i].c; _rr(g, x + cardW / 2 - 16, y + 20, 32, 36, 6); g.fill();
            g.fillStyle = '#1C1B1F'; g.font = '500 13px sans-serif';
            g.fillText(prods[i].n, x + 12, y + 86);
            g.fillStyle = '#825500'; g.font = 'bold 14px sans-serif';
            g.fillText(prods[i].p, x + 12, y + 106);
          }
          _fab(g, W, H, '#825500', '#FFFFFF', '🛒');
        }
        // 6. SkyWatch — primary #0061A4
        function _ui_weather(g, W, H) {
          const grad = g.createLinearGradient(0, 0, 0, H);
          grad.addColorStop(0, '#89CFF0'); grad.addColorStop(1, '#0061A4');
          g.fillStyle = grad; g.fillRect(0, 0, W, H);
          g.fillStyle = 'rgba(255,255,255,0.9)'; g.font = '500 20px sans-serif';
          g.textAlign = 'center';
          g.fillText('Tokyo', W / 2, 60);
          g.fillStyle = '#fff'; g.font = '90px sans-serif';
          g.fillText('☀', W / 2, 190);
          g.font = 'bold 72px sans-serif'; g.fillText('18°', W / 2, 272);
          g.font = '14px sans-serif'; g.fillStyle = 'rgba(255,255,255,0.85)';
          g.fillText('Clear  ·  Feels like 17°', W / 2, 300);
          g.textAlign = 'left';
          g.fillStyle = 'rgba(255,255,255,0.18)';
          _rr(g, 20, 332, W - 40, 128, 24); g.fill();
          const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
          const temps = ['19', '17', '15', '20', '22'];
          const icons = ['☀', '⛅', '☁', '🌦', '☀'];
          const cw = (W - 40) / 5;
          g.textAlign = 'center';
          for (let i = 0; i < 5; i++) {
            const cx2 = 20 + cw * (i + 0.5);
            g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = '500 13px sans-serif';
            g.fillText(days[i], cx2, 358);
            g.fillStyle = '#fff'; g.font = '30px sans-serif';
            g.fillText(icons[i], cx2, 400);
            g.font = 'bold 18px sans-serif';
            g.fillText(temps[i] + '°', cx2, 442);
          }
          g.textAlign = 'left';
        }
        // 7. NewsDaily — primary #904D00
        function _ui_news(g, W, H) {
          g.fillStyle = '#FFFBFE'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#FFDDB0', '#2D1700', 'NewsDaily');
          const heads = [
            { h: 'Economy shows signs of growth in Q4',     cat: 'BUSINESS', cc: '#004E60', bg: '#78909C' },
            { h: 'City opens new waterfront park',           cat: 'LOCAL',    cc: '#386A20', bg: '#AED581' },
            { h: 'Championship finals start this weekend',   cat: 'SPORTS',   cc: '#904D00', bg: '#FFB74D' },
            { h: 'Science: new findings on deep-sea life',   cat: 'SCIENCE',  cc: '#4B35A4', bg: '#9575CD' },
          ];
          heads.forEach((n, i) => {
            const y = 96 + i * 98;
            _sh(g, 6, 2, 0.08);
            g.fillStyle = '#FFFFFF';
            _rr(g, 16, y, W - 32, 86, 18); g.fill();
            _nosh(g);
            g.fillStyle = n.bg; _rr(g, 24, y + 8, 100, 70, 14); g.fill();
            const catW = g.measureText(n.cat).width + 16;
            g.fillStyle = n.cc; _rr(g, 140, y + 12, catW, 18, 9); g.fill();
            g.fillStyle = '#fff'; g.font = 'bold 10px sans-serif';
            g.textAlign = 'center';
            g.fillText(n.cat, 140 + catW / 2, y + 25);
            g.textAlign = 'left';
            g.fillStyle = '#1C1B1F'; g.font = '500 14px sans-serif';
            const lines = _wrap(g, n.h, W - 160);
            lines.slice(0, 2).forEach((ln, j) => g.fillText(ln, 140, y + 48 + j * 18));
            g.fillStyle = '#79747E'; g.font = '11px sans-serif';
            g.fillText('2h ago  ·  5 min read', 140, y + 78);
          });
        }
        // 8. SoundWave — dark, primary #D0BCFF
        function _ui_music(g, W, H) {
          g.fillStyle = '#141218'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#4F378B', '#EADDFF', 'SoundWave');
          const alb = [
            { t: 'Summer Nights',  a: 'The Lights',     c: '#F06292' },
            { t: 'Ocean Dreams',   a: 'Wave Riders',    c: '#64B5F6' },
            { t: 'Midnight Drive', a: 'Neon Pulse',     c: '#BA68C8' },
            { t: 'Sunrise Mix',    a: 'Daylight Crew',  c: '#FFB74D' },
          ];
          for (let i = 0; i < 4; i++) {
            const col = i % 2, row = Math.floor(i / 2);
            const cardW = (W - 48) / 2;
            const x = 16 + col * (cardW + 16);
            const y = 100 + row * (cardW + 48);
            g.fillStyle = alb[i].c; _rr(g, x, y, cardW, cardW, 20); g.fill();
            g.fillStyle = 'rgba(0,0,0,0.3)';
            g.beginPath(); g.arc(x + cardW / 2, y + cardW / 2, 28, 0, 6.28); g.fill();
            g.fillStyle = '#fff'; g.beginPath(); g.arc(x + cardW / 2, y + cardW / 2, 10, 0, 6.28); g.fill();
            g.fillStyle = '#E6E0E9'; g.font = '500 14px sans-serif';
            g.fillText(alb[i].t, x, y + cardW + 20);
            g.fillStyle = '#938F99'; g.font = '12px sans-serif';
            g.fillText(alb[i].a, x, y + cardW + 38);
          }
          g.fillStyle = '#1D1B20'; _rr(g, 0, H - 92, W, 92, 0); g.fill();
          g.fillStyle = '#D0BCFF'; g.fillRect(0, H - 92, W * 0.38, 3);
          g.fillStyle = '#4F378B'; g.fillRect(W * 0.38, H - 92, W * 0.62, 3);
          g.fillStyle = '#D0BCFF';
          g.beginPath(); g.arc(W / 2, H - 46, 24, 0, 6.28); g.fill();
          g.fillStyle = '#381E72';
          g.beginPath();
          g.moveTo(W / 2 - 7, H - 58); g.lineTo(W / 2 - 7, H - 34);
          g.lineTo(W / 2 + 11, H - 46); g.closePath(); g.fill();
          g.fillStyle = '#E6E0E9'; g.font = '500 13px sans-serif';
          g.fillText('Summer Nights', 16, H - 60);
          g.fillStyle = '#938F99'; g.font = '11px sans-serif';
          g.fillText('The Lights', 16, H - 42);
        }
        // 9. GallerySnap — primary #9C4146
        function _ui_photos(g, W, H) {
          g.fillStyle = '#FFFBFF'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#FFDAD8', '#410006', 'GallerySnap');
          const palette = ['#EF5350','#42A5F5','#66BB6A','#FFB74D','#AB47BC','#26A69A','#8D6E63','#78909C','#EC407A','#5C6BC0','#FF7043','#9CCC65'];
          const gridS = 3;
          const gap = 6;
          const cell = (W - 32 - gap * (gridS - 1)) / gridS;
          for (let r = 0; r < 4; r++) {
            for (let c = 0; c < gridS; c++) {
              const x = 16 + c * (cell + gap);
              const y = 96 + r * (cell + gap);
              g.fillStyle = palette[(r * gridS + c) % palette.length];
              _rr(g, x, y, cell, cell, 10); g.fill();
              g.fillStyle = 'rgba(255,255,255,0.45)';
              g.beginPath(); g.arc(x + cell * 0.72, y + cell * 0.32, cell * 0.12, 0, 6.28); g.fill();
              g.beginPath();
              g.moveTo(x + cell * 0.1, y + cell * 0.9);
              g.lineTo(x + cell * 0.5, y + cell * 0.45);
              g.lineTo(x + cell * 0.9, y + cell * 0.9);
              g.closePath(); g.fill();
            }
          }
          _fab(g, W, H, '#9C4146', '#FFFFFF', '📷');
        }
        // 10. Memo — primary #5D4037
        function _ui_notes(g, W, H) {
          g.fillStyle = '#FDF8F6'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#FFDBCA', '#2B1707', 'Memo');
          const notes = [
            { c: '#FFF59D', t: 'Grocery\n• Milk\n• Bread\n• Eggs' },
            { c: '#C5E1A5', t: 'Meeting\nagenda\n• Q4 plan' },
            { c: '#90CAF9', t: 'Ideas\nnew\nproject\nsketch' },
            { c: '#F48FB1', t: 'Reminder\nCall dentist' },
            { c: '#CE93D8', t: 'Books:\nreading list' },
            { c: '#FFCC80', t: 'Workout\nroutine' },
          ];
          for (let i = 0; i < 6; i++) {
            const col = i % 2, row = Math.floor(i / 2);
            const cardW = (W - 48) / 2;
            const x = 16 + col * (cardW + 16);
            const y = 96 + row * 124;
            _sh(g, 4, 2, 0.1);
            g.fillStyle = notes[i].c;
            _rr(g, x, y, cardW, 112, 14); g.fill();
            _nosh(g);
            g.fillStyle = '#5D4037'; g.font = '13px sans-serif';
            notes[i].t.split('\n').forEach((ln, j) => g.fillText(ln, x + 14, y + 24 + j * 18));
          }
          _fab(g, W, H, '#5D4037', '#FFFFFF', '+');
        }
        // 11. LangSwap — primary #4B35A4
        function _ui_translate(g, W, H) {
          g.fillStyle = '#FFFBFF'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#E4DEFF', '#17005D', 'LangSwap');
          _sh(g, 6, 2, 0.06);
          g.fillStyle = '#FFFFFF'; _rr(g, 20, 96, W - 40, 150, 20); g.fill();
          _nosh(g);
          g.fillStyle = '#4B35A4'; g.font = '500 11px sans-serif';
          g.fillText('ENGLISH', 36, 118);
          g.fillStyle = '#1C1B1F'; g.font = '20px sans-serif';
          const en = 'Hello, how are you today?';
          _wrap(g, en, W - 80).forEach((ln, j) => g.fillText(ln, 36, 148 + j * 28));
          g.fillStyle = '#4B35A4';
          g.beginPath(); g.arc(W - 48, 220, 20, 0, 6.28); g.fill();
          g.fillStyle = '#fff'; g.font = 'bold 18px sans-serif';
          g.textAlign = 'center'; g.fillText('🔊', W - 48, 227);
          g.textAlign = 'left';
          _sh(g, 10, 4, 0.2);
          g.fillStyle = '#4B35A4';
          g.beginPath(); g.arc(W / 2, 268, 26, 0, 6.28); g.fill();
          _nosh(g);
          g.fillStyle = '#fff'; g.font = 'bold 22px sans-serif';
          g.textAlign = 'center'; g.fillText('⇅', W / 2, 276);
          g.textAlign = 'left';
          _sh(g, 6, 2, 0.06);
          g.fillStyle = '#E4DEFF'; _rr(g, 20, 300, W - 40, 150, 20); g.fill();
          _nosh(g);
          g.fillStyle = '#4B35A4'; g.font = '500 11px sans-serif';
          g.fillText('日本語', 36, 322);
          g.fillStyle = '#1C1B1F'; g.font = '20px sans-serif';
          g.fillText('こんにちは、', 36, 356);
          g.fillText('今日はお元気ですか？', 36, 388);
          g.fillStyle = '#4B35A4';
          g.beginPath(); g.arc(W - 48, 424, 20, 0, 6.28); g.fill();
          g.fillStyle = '#fff'; g.font = 'bold 18px sans-serif';
          g.textAlign = 'center'; g.fillText('🔊', W - 48, 431);
          g.textAlign = 'left';
        }
        // 12. DocPages — primary #006874
        function _ui_doc(g, W, H) {
          g.fillStyle = '#F7FAFA'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#97F0FF', '#001F24', 'DocPages');
          _sh(g, 8, 2, 0.08);
          g.fillStyle = '#FFFFFF';
          _rr(g, 24, 96, W - 48, H - 112, 20); g.fill();
          _nosh(g);
          g.fillStyle = '#E0F7FA'; _rr(g, 24, 96, W - 48, 44, 20); g.fill();
          const btns = ['B', 'I', 'U', '•', '1.', '«', '»'];
          g.fillStyle = '#006874'; g.font = 'bold 14px sans-serif';
          btns.forEach((b, i) => g.fillText(b, 44 + i * 34, 124));
          g.fillStyle = '#1C1B1F'; g.font = 'bold 20px sans-serif';
          g.fillText('Weekly Report', 44, 170);
          g.fillStyle = '#49454E'; g.font = '13px sans-serif';
          const lines = [
            'This week we completed the initial design',
            'phase and started prototype development.',
            '',
            'Highlights',
            '  • Reviewed user research findings',
            '  • Finalized color palette and typography',
            '  • Set up repository and CI pipeline',
            '',
            'Next week we will begin usability',
            'testing with 5 participants.',
          ];
          lines.forEach((ln, j) => g.fillText(ln, 44, 200 + j * 22));
          _fab(g, W, H, '#006874', '#FFFFFF', '✎');
        }
        // 13. FindQuick — primary #1A73E8
        function _ui_search(g, W, H) {
          g.fillStyle = '#FFFBFE'; g.fillRect(0, 0, W, H);
          g.fillStyle = '#1C1B1F'; g.font = 'bold 36px sans-serif';
          g.textAlign = 'center';
          g.fillText('FindQuick', W / 2, 72);
          g.textAlign = 'left';
          _sh(g, 10, 2, 0.08);
          g.fillStyle = '#F7F2FA';
          _rr(g, 24, 96, W - 48, 52, 26); g.fill();
          _nosh(g);
          g.fillStyle = '#49454E'; g.font = '15px sans-serif';
          g.fillText('🔍  best cafe near me', 48, 127);
          const results = [
            { t: 'Cozy Corner Cafe',    u: 'cozycorner.example', d: 'Local coffee shop with breakfast menu and free wifi' },
            { t: 'Downtown Brew Lab',   u: 'brewlab.example',    d: 'Specialty coffee roasters, open 7am to 9pm daily' },
            { t: 'Riverside Espresso',  u: 'riverside.example',  d: 'Riverside seating, pastries and light meals' },
            { t: 'The Morning Grind',   u: 'morning.example',    d: 'Hand-brewed drip and seasonal blends' },
          ];
          results.forEach((r, i) => {
            const y = 180 + i * 78;
            g.fillStyle = '#79747E'; g.font = '12px sans-serif';
            g.fillText(r.u, 24, y);
            g.fillStyle = '#1A73E8'; g.font = '16px sans-serif';
            g.fillText(r.t, 24, y + 22);
            g.fillStyle = '#49454E'; g.font = '13px sans-serif';
            g.fillText(r.d, 24, y + 44);
          });
        }
        // 14. ChatBox — primary #386A20
        function _ui_chat(g, W, H) {
          g.fillStyle = '#F7FAF2'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#B6F2A1', '#002204', 'ChatBox  ·  Alex');
          const msgs = [
            { r: false, t: 'Hey! Are you free tomorrow?' },
            { r: true,  t: 'Yeah, what time?' },
            { r: false, t: 'Around 2pm works?' },
            { r: true,  t: 'Perfect, see you then!' },
            { r: false, t: 'Great! Meet at the cafe?' },
            { r: true,  t: 'Sounds good 👍' },
          ];
          g.font = '14px sans-serif';
          msgs.forEach((m, i) => {
            const y = 96 + i * 54;
            const bw = g.measureText(m.t).width + 32;
            if (m.r) {
              _sh(g, 4, 1, 0.08);
              g.fillStyle = '#386A20';
              _rr(g, W - bw - 16, y, bw, 40, 20); g.fill();
              _nosh(g);
              g.fillStyle = '#fff'; g.fillText(m.t, W - bw, y + 25);
            } else {
              _sh(g, 4, 1, 0.08);
              g.fillStyle = '#FFFFFF';
              _rr(g, 16, y, bw, 40, 20); g.fill();
              _nosh(g);
              g.fillStyle = '#1C1B1F'; g.fillText(m.t, 32, y + 25);
            }
          });
          _sh(g, 6, -2, 0.1);
          g.fillStyle = '#FFFFFF';
          _rr(g, 16, H - 68, W - 32, 52, 26); g.fill();
          _nosh(g);
          g.fillStyle = '#79747E'; g.font = '14px sans-serif';
          g.fillText('Type a message…', 36, H - 36);
          g.fillStyle = '#386A20';
          g.beginPath(); g.arc(W - 48, H - 42, 18, 0, 6.28); g.fill();
          g.fillStyle = '#fff'; g.font = 'bold 14px sans-serif';
          g.textAlign = 'center'; g.fillText('➤', W - 48, H - 37);
          g.textAlign = 'left';
        }
        // 15. FitPulse — dark, primary #4EAE8C
        function _ui_fit(g, W, H) {
          g.fillStyle = '#121714'; g.fillRect(0, 0, W, H);
          _bar(g, W, '#1F4A3A', '#A8F5CF', 'FitPulse');
          const cx = W / 2, cy = 196, r = 92;
          g.strokeStyle = '#2A332E'; g.lineWidth = 20; g.lineCap = 'round';
          g.beginPath(); g.arc(cx, cy, r, 0, 6.28); g.stroke();
          g.strokeStyle = '#4EAE8C'; g.beginPath();
          g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 6.28 * 0.72); g.stroke();
          g.fillStyle = '#FFFFFF'; g.font = 'bold 42px sans-serif';
          g.textAlign = 'center';
          g.fillText('72%', cx, cy + 12);
          g.fillStyle = '#A8F5CF'; g.font = '500 13px sans-serif';
          g.fillText('DAILY GOAL', cx, cy + 40);
          g.textAlign = 'left';
          const stats = [
            { l: 'STEPS',    v: '8,420', c: '#4EAE8C' },
            { l: 'CALORIES', v: '1,280', c: '#FFB4AB' },
            { l: 'DISTANCE', v: '6.2 km', c: '#A6C8FF' },
            { l: 'ACTIVE',   v: '58 min', c: '#FFD36B' },
          ];
          stats.forEach((s, i) => {
            const col = i % 2, row = Math.floor(i / 2);
            const cardW = (W - 48) / 2;
            const x = 16 + col * (cardW + 16);
            const y = 336 + row * 76;
            g.fillStyle = '#1F2622'; _rr(g, x, y, cardW, 64, 18); g.fill();
            g.fillStyle = s.c; g.font = '500 11px sans-serif';
            g.fillText(s.l, x + 14, y + 22);
            g.fillStyle = '#FFFFFF'; g.font = 'bold 22px sans-serif';
            g.fillText(s.v, x + 14, y + 50);
          });
        }
        // 全 15 の drawer をテクスチャ化
        const _uiDrawers = [
          _ui_mail, _ui_calendar, _ui_map, _ui_video, _ui_shop,
          _ui_weather, _ui_news, _ui_music, _ui_photos, _ui_notes,
          _ui_translate, _ui_doc, _ui_search, _ui_chat, _ui_fit,
        ];
        // Shibuya テーマ側から MD3 UI を流用できるようグローバル公開
        window.__uiDrawers = _uiDrawers;
        // 画像面の配置: 50m × 50m (スペース原点中心)、高さ上限 20m
        //   - 面ごとに個別キャンバスを生成 (アスペクト歪みゼロ)
        //   - サイズを 大 (5-6m) / 中 (3-4m) / 小 (1-2m) の 3 スケールに分けて 20 枚ずつ
        //   - 禁止エリア [-5,5]×[-5,5] (建物消失の中央 10m 枠) にも面を置かない
        //     → 原点集中を防止
        //   - 建物 AABB、古木、配置済み面との衝突を 3D AABB で判定
        function _planeEntersForbiddenXZ(x, z, w, yawIdx) {
          const extendsX = (yawIdx === 0 || yawIdx === 2);
          if (extendsX) {
            if (z > FORB || z < -FORB) return false;
            const x1 = x - w / 2, x2 = x + w / 2;
            return !(x2 <= -FORB || x1 >= FORB);
          } else {
            if (x > FORB || x < -FORB) return false;
            const z1 = z - w / 2, z2 = z + w / 2;
            return !(z2 <= -FORB || z1 >= FORB);
          }
        }
        function _planeAABB(x, z, w, h, yawIdx, bottomY) {
          const extendsX = (yawIdx === 0 || yawIdx === 2);
          const thin = 0.4;    // 面の厚み相当 (safety)
          if (extendsX) {
            return {
              minX: x - w / 2, maxX: x + w / 2,
              minZ: z - thin,  maxZ: z + thin,
              minY: bottomY,   maxY: bottomY + h,
            };
          }
          return {
            minX: x - thin,  maxX: x + thin,
            minZ: z - w / 2, maxZ: z + w / 2,
            minY: bottomY,   maxY: bottomY + h,
          };
        }
        function _aabbIntersect(a, b) {
          return a.minX < b.maxX && a.maxX > b.minX
              && a.minZ < b.maxZ && a.maxZ > b.minZ
              && a.minY < b.maxY && a.maxY > b.minY;
        }
        // (古木は Google テーマで非表示のため回避判定削除)
        // サイズ 3 スケール × 20 枚 = 60 枚目標
        const _sizeBuckets = [
          { lo: 5, hi: 6, target: 20, label: 'L' },
          { lo: 3, hi: 4, target: 20, label: 'M' },
          { lo: 1, hi: 2, target: 20, label: 'S' },
        ];
        const HALF_AREA = 25;   // 50m × 50m → ±25
        let _imgPlanesPlaced = 0;
        for (let sbi = 0; sbi < _sizeBuckets.length; sbi++) {
          const bk = _sizeBuckets[sbi];
          let placed = 0;
          let attempts = 0;
          while (placed < bk.target && attempts < 6000) {
            attempts++;
            const w = randInt(bk.lo, bk.hi);
            const h = randInt(bk.lo, bk.hi);
            const halfLong = Math.ceil(w / 2);
            // x, z は面の AABB が 50m × 50m 内に収まる範囲
            const x = randInt(-HALF_AREA + halfLong, HALF_AREA - halfLong);
            const z = randInt(-HALF_AREA + halfLong, HALF_AREA - halfLong);
            const yawIdx = randInt(0, 3);
            const bottomY = randInt(0, 20 - h);
            // 禁止エリア (中央 10×10 枠) に面が侵入しないこと (原点集中防止)
            if (_planeEntersForbiddenXZ(x, z, w, yawIdx)) continue;
            const aabb = _planeAABB(x, z, w, h, yawIdx, bottomY);
            if (aabb.minX < -HALF_AREA || aabb.maxX > HALF_AREA
             || aabb.minZ < -HALF_AREA || aabb.maxZ > HALF_AREA) continue;
            // 建物・既配置面との衝突チェック
            let hit = false;
            for (let bi = 0; bi < _buildingAABBs.length; bi++) {
              if (_aabbIntersect(aabb, _buildingAABBs[bi])) { hit = true; break; }
            }
            if (hit) continue;
            // 面専用キャンバス・マテリアル生成 (アスペクト = w:h 比率)
            const uiIdx = randInt(0, _uiDrawers.length - 1);
            const tex = _makeUITexFor(_uiDrawers[uiIdx], w, h);
            const mat = new THREE.MeshStandardMaterial({
              map: tex,
              color: 0xffffff,
              side: THREE.DoubleSide,
              roughness: 0.75,
              metalness: 0.0,
            });
            const planeGeom = new THREE.PlaneGeometry(w, h);
            const plane = new THREE.Mesh(planeGeom, mat);
            plane.position.set(x, bottomY + h / 2, z);
            plane.rotation.y = yawIdx * (Math.PI / 2);
            plane.name = 'image-plane-' + _imgPlanesPlaced;
            plane.userData.imageTarget = true;
            plane.userData.uiType = uiIdx;
            plane.userData.sizeBucket = bk.label;
            cityRoot.add(plane);
            _buildingAABBs.push(aabb);   // 以降のチェック対象に追加
            _imgPlanesPlaced++;
            placed++;
          }
          console.log('[space2] image-plane bucket', bk.label, 'placed=', placed, '/', bk.target, 'attempts=', attempts);
        }
        console.log('[space2] image planes total placed:', _imgPlanesPlaced, '/ 60');

        // === InstancedMesh (詳細パーツ) を cityRoot に追加して確定 ===
        [instWhite, instLight, instGray, ...instG].forEach((im) => {
          if (im.count > 0) {
            im.instanceMatrix.needsUpdate = true;
            im.frustumCulled = false;   // 広範囲カバーのため手動 culling 不要
            cityRoot.add(im);
          }
        });

        _themeGoogleGroup.add(cityRoot);
        if (typeof log === 'function') log('[google city] lazy build done in ' + (performance.now() - _tBuildStart).toFixed(0) + 'ms', 'ok');
      }
      window.__spawnGoogleCityOnce = _spawnGoogleCityOnce;
    })();

    // ===== パネル (plate1 / plate2): L 字配置のワイヤーフレーム + ペイント対応キャンバス =====
    //   位置 (0.5, 1, 0) を L の内角 (= 共有縦辺) として、plate1 が +X 方向、plate2 が +Z 方向に伸びる
    //   それぞれ縦長 (W=0.179 × H=0.286)、長辺 (0.286m) は Y 軸に沿った共有縦線で接する
    //   各 plate は独立 paintRT を持ち、タグ付きオブザーバーが居る間だけキャンバス面を可視化
    //   外側は L 字の凹角反対側 (plate1 の outer=-Z、plate2 の outer=-X)
    const PLATE_W = 0.179;
    const PLATE_H = 0.286;
    const PLATE_ORIGIN = new THREE.Vector3(0.9, 1, 0);
    const PLATE_APEX_OFFSET = 0.15;    // L 外側 15cm に apex を独自に持つ
    // L 全体の yaw: 旧 (0 → 共有縦辺中心で plate1 が +X / plate2 が +Z) から +45° 回転
    //   = ユーザー指定の "Yaw -90 → -45" に相当
    const PLATE_WRAPPER_YAW = Math.PI / 4;
    const _plateEdgeMat = new THREE.LineBasicMaterial({ color: 0xeaeded });
    const _platesWrapper = new THREE.Group();
    _platesWrapper.position.copy(PLATE_ORIGIN);
    _platesWrapper.rotation.y = PLATE_WRAPPER_YAW;
    scene.add(_platesWrapper);

    function _makePlate(tagId, offset, rotationY) {
      // offset: 共有縦辺 (wrapper 原点) からの相対オフセット
      // rotationY: plane のローカル Y 軸回転 (wrapper の yaw を上乗せ)
      const grp = new THREE.Group();
      grp.position.copy(offset);
      _platesWrapper.add(grp);
      // キャンバス面 (paint RT 対応、タグ付き時のみ可視化)
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(PLATE_W, PLATE_H),
        new THREE.MeshStandardMaterial({
          color: 0xffffff, side: THREE.DoubleSide, roughness: 1.0, metalness: 0.0,
        })
      );
      mesh.rotation.y = rotationY;
      mesh.name = tagId;
      mesh.visible = false;   // 初期非表示 (タグ付きオブザーバー出現で可視化)
      grp.add(mesh);
      _makePaintable(mesh, PLATE_W, 256);
      // 枠線 (常時可視)
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(mesh.geometry),
        _plateEdgeMat
      );
      edges.rotation.y = rotationY;
      grp.add(edges);
      // 外向き法線 (L 外側方向) = plane normal を反転した向き
      //   PlaneGeometry 標準法線は +Z。rotationY 適用後に world の outer 方向を記録
      const outerLocal = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(0, rotationY, 0));
      grp.userData.plateTag = tagId;
      grp.userData.plateMesh = mesh;
      grp.userData.plateCenter = mesh.position.clone().applyEuler(new THREE.Euler(0, 0, 0)).add(grp.position);
      grp.userData.plateOuter = outerLocal.clone();   // world 方向ベクトル (単位ベクトル)
      return grp;
    }
    // plate1: +X 側に PLATE_W/2 ずらし、normal = +Z (plane のまま)、outer = -Z
    const _plate1Grp = _makePlate('plate1', new THREE.Vector3(PLATE_W / 2, 0, 0), 0);
    // plate2: +Z 側に PLATE_W/2 ずらし、rotation.y=+π/2 で normal を L 字凹角側 (= +X 方向) に向ける
    //   旧 -π/2 だと normal が凸角側に向き、apex が内側にスナップされていた問題を修正
    const _plate2Grp = _makePlate('plate2', new THREE.Vector3(0, 0, PLATE_W / 2), Math.PI / 2);
    const _plates = { plate1: _plate1Grp, plate2: _plate2Grp };
    window.__plates = _plates;
    // プレートは専用レイヤー (= 2) に移動。master / camera のカメラだけこのレイヤーを enable し、
    //   observer のカメラは標準レイヤー 0 のみ → observer 視点では自他問わず全プレートが非表示に。
    const PLATE_LAYER = 2;
    (function _setPlateLayerRec(obj) {
      obj.layers.set(PLATE_LAYER);
      obj.children.forEach(_setPlateLayerRec);
    })(_plate1Grp);
    (function _setPlateLayerRec(obj) {
      obj.layers.set(PLATE_LAYER);
      obj.children.forEach(_setPlateLayerRec);
    })(_plate2Grp);
    if (ROLE === 'master' || ROLE === 'camera') {
      camera.layers.enable(PLATE_LAYER);
    }

    // タグ付きオブザーバーの存在チェック → plateMesh.visible を更新
    function _syncPlateVisibility() {
      for (const tag of ['plate1', 'plate2']) {
        const grp = _plates[tag]; if (!grp) continue;
        let hasOwner = false;
        avatars.forEach((a) => {
          if (a && a.customTags && a.customTags.indexOf(tag) >= 0) hasOwner = true;
        });
        grp.userData.plateMesh.visible = hasOwner;
      }
    }
    window.__syncPlateVisibility = _syncPlateVisibility;
    // 自分の plate タグ (観察者がオフアクシス ON 時の表示先に使う) を取得
    function _getMyPlateGrp() {
      if (ROLE !== 'observer') return null;
      const self = (myId != null) ? avatars.get(myId) : null;
      if (!self || !self.customTags) return null;
      for (const tag of ['plate1', 'plate2']) {
        if (self.customTags.indexOf(tag) >= 0) return _plates[tag];
      }
      return null;
    }
    window.__getMyPlateGrp = _getMyPlateGrp;

    // ===== 面スナップパネル (top / left / right) =====
    //   原点から外側に向く 15cm×15cm のワイヤーフレーム正方形パネル。
    //   タグ付与された observer は、自身の視錐台 base 中心がこの正方形中心にスナップする。
    //   outer 方向 = パネル local -Z (plate と同じ流儀) → eye はパネルの -Z 側に配置。
    const FACE_PANEL_SIZE = 0.15;
    const FACE_APEX_OFFSET = 0.15;    // パネル中心から eye までの距離 (m)
    //   回転指定 (ユーザー仕様): (yaw, pitch, roll) → それぞれ (Y軸, X軸, Z軸) 回転。
    //     Three.js の Euler を 'YXZ' 順 で定義することで yaw が先に適用される。
    //     left  (0,   0, 0) → identity (+Z normal 維持)
    //     top   (-90, 0, 0) → yaw -90°: +Z normal → -X 方向 (原点方向)
    //     right (180, 0, 0) → yaw 180°: +Z normal → -Z 方向 (原点方向)
    const FACE_PANELS_DEF = {
      left:  { pos: new THREE.Vector3(0,    2.0, -2.15), yaw: 0,             pitch: 0, roll: 0 },
      top:   { pos: new THREE.Vector3(2.15, 2.0,  0),    yaw: -Math.PI / 2,  pitch: 0, roll: 0 },
      right: { pos: new THREE.Vector3(0,    2.0,  2.15), yaw: Math.PI,       pitch: 0, roll: 0 },
    };
    const _facePanels = {};
    // ワイヤーフレーム枠線色: マゼンタ
    const _facePanelEdgeMat = new THREE.LineBasicMaterial({ color: 0xff00ff });
    // Observer から face panel を非表示にする専用レイヤー (master のみ enable)
    //   PLATE_LAYER=2 と区別するため FACE_LAYER=3 を使う
    const FACE_LAYER = 3;
    (function _buildFacePanels() {
      for (const [tag, def] of Object.entries(FACE_PANELS_DEF)) {
        const grp = new THREE.Group();
        grp.position.copy(def.pos);
        // YXZ 順: yaw (Y) → pitch (X) → roll (Z)。ユーザーの (yaw, pitch, roll) 仕様をマップ。
        grp.rotation.set(def.pitch, def.yaw, def.roll, 'YXZ');
        grp.updateMatrixWorld(true);   // 子生成前に matrix を同期
        grp.name = 'face-' + tag;
        // 不可視の面 mesh (スナップ基準として位置計算に使う)
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(FACE_PANEL_SIZE, FACE_PANEL_SIZE),
          new THREE.MeshBasicMaterial({ color: 0xffffff, visible: false })
        );
        mesh.name = 'face-mesh-' + tag;
        grp.add(mesh);
        // ワイヤーフレーム枠線
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), _facePanelEdgeMat);
        edges.name = 'face-edges-' + tag;
        grp.add(edges);
        // メタデータ
        grp.userData.faceTag = tag;
        grp.userData.faceMesh = mesh;
        scene.add(grp);
        _facePanels[tag] = grp;
        // FACE_LAYER へ再帰的に移動 → observer カメラ (layer 0 のみ) では非表示
        (function _toLayer(obj) {
          obj.layers.set(FACE_LAYER);
          obj.children.forEach(_toLayer);
        })(grp);
      }
    })();
    // master だけ FACE_LAYER を enable → wireframe が master 視点でのみ可視
    if (ROLE === 'master') camera.layers.enable(FACE_LAYER);
    window.__facePanels = _facePanels;
    // 自身のタグに対応する面パネルを返す
    function _getMyFacePanel() {
      if (ROLE !== 'observer') return null;
      const self = (myId != null) ? avatars.get(myId) : null;
      if (!self || !self.customTags) return null;
      for (const tag of ['top', 'left', 'right']) {
        if (self.customTags.indexOf(tag) >= 0) return _facePanels[tag];
      }
      return null;
    }
    window.__getMyFacePanel = _getMyFacePanel;

    // ===== ミニチュア塗り Box (20cm): 空間の塗り状況をライブ反映 =====
    //   位置 (1, 1, 0) 固定、各面に対応する壁/床/天井の paintRT.texture を map。
    //   塗っていない所 (alpha=0) は alphaTest で透過。
    //   回転は "最新入室 camera" の avatar.grp.quaternion を毎フレーム コピー
    //   (phone の前方傾きがそのまま cube の前方傾きになる direct mirror)。
    //   #eaeded の 2px 境界ラインを EdgesGeometry で付与。
    const MINI_SIZE = 0.08;   // 8cm × 8cm × 8cm
    let _miniCube = null;
    function _getPaintTex(name) {
      const m = _paintables.get(name);
      return (m && m.userData && m.userData.paintRT) ? m.userData.paintRT.texture : null;
    }
    function _miniFaceMat(name) {
      return new THREE.MeshBasicMaterial({
        map: _getPaintTex(name),
        transparent: true,
        alphaTest: 0.01,
        side: THREE.DoubleSide,
      });
    }
    {
      const geom = new THREE.BoxGeometry(MINI_SIZE, MINI_SIZE, MINI_SIZE);
      // BoxGeometry のマテリアル配列順: [+X, -X, +Y, -Y, +Z, -Z]
      //   内側 "mirror": observer が cube の +X 側から覗き込むと、空間を +X 方向 (= 壁 wall-E) 側へ
      //   実際に歩いて見るのと同じ内容が見える、という思想
      const mats = [
        _miniFaceMat('wall-E'),       // +X
        _miniFaceMat('wall-W'),       // -X
        _miniFaceMat('ceiling'),      // +Y
        _miniFaceMat('floor-paint'),  // -Y
        _miniFaceMat('wall-S'),       // +Z
        _miniFaceMat('wall-N'),       // -Z
      ];
      _miniCube = new THREE.Mesh(geom, mats);
      _miniCube.position.set(1, 1, 0);
      _miniCube.name = 'mini-paint-cube';
      scene.add(_miniCube);
      // #eaeded, 2px の境界
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geom),
        new THREE.LineBasicMaterial({ color: 0xeaeded, linewidth: 2 })
      );
      edges.name = 'mini-paint-cube-edges';
      _miniCube.add(edges);
    }
    // 最新入室 camera avatar の quaternion を毎フレーム cube に反映
    function _findLatestCameraAvatar() {
      let latest = null;
      // avatars は Map。挿入順で最後の camera-role を取る
      avatars.forEach((av) => { if (av && av.role === 'camera') latest = av; });
      return latest;
    }
    function _updateMiniCube() {
      if (!_miniCube) return;
      const av = _findLatestCameraAvatar();
      if (!av || !av.grp) return;
      _miniCube.quaternion.copy(av.grp.quaternion);
    }
    // updaters は後方で宣言されるため、ここでは window に保留。後で push される。
    window.__miniCubeUpdater = _updateMiniCube;

    // スプレー状態 (self): press-and-hold で発射開始、release で停止
    const _spraySelf = {
      pressStartT: 0,          // press 開始時刻 (ms)、0 = press 中でない
      armed: false,            // 4 秒経過して発射中か
      lastEmitT: 0,            // 直近送信時刻
    };
    const _sprayRay = new THREE.Raycaster();
    const _sprayOrigin = new THREE.Vector3();
    const _sprayDir    = new THREE.Vector3();

    // 効果2 (スマホ UI モード) + camera ロールの時 true。
    //   true の間、カメラ側ではローカル塗装 RT 書込み・受信 RT 書込み・mode spawn 全系を skip し、
    //   スプレー送信 (raycast + socket.emit) + スプレーボタン + pose 送信のみを維持する (案 X)。
    function _isCameraUIMode() {
      return ROLE === 'camera' && window.__effect && window.__effect[2];
    }

    // ===== 効果2 UI: スプレー缶シーン (camera ロール限定) =====
    //   効果2 ON の間、メインシーンの代わりに専用 UI シーンを描画。
    //   3 本のスプレー缶 (塗装 palette に対応) を 3D 表示。
    //   ロード時 lazy 初期化、効果2 ON のタイミングで scene を構築。
    let _ui2Scene = null, _ui2Camera = null, _ui2Slider = null, _ui2Label = null;
    const _ui2Cans = [];       // 3 本のスプレー缶
    const _ui2Shadows = [];    // 各缶に対応するスプライト影
    const SHADOW_W0 = 1.6;     // 影の初期幅
    const SHADOW_H0 = 0.65;    // 影の初期高さ
    const FLOAT_AMP = 0.12;    // 浮遊振幅
    const UI2_CAN_SPACING = 2.0;   // スライダー横間隔 (m)
    // 缶 ↔ モード対応 (配列インデックス順、固定):
    //   [0] wood (草)  : ラベル=深緑  / spray=#1b5e20
    //   [1] sky  (星)  : ラベル=藍    / spray=#002044
    //   [2] river(川)  : ラベル=群青  / spray=#008cdd
    // 本体色 (labelColor) と選択時拡大色、実際のスプレー色 (spawnColor) を全缶で統一
    const UI2_CANS_DEF = [
      { mode: 'wood',  labelColor: '#1b5e20', spawnColor: '#1b5e20' },
      { mode: 'sky',   labelColor: '#002044', spawnColor: '#002044' },
      { mode: 'river', labelColor: '#008cdd', spawnColor: '#008cdd' },
    ];
    let _ui2SliderOffsetX = 0;     // スライダーの横オフセット
    let _ui2SliderVelocity = 0;    // 慣性 (world unit / sec)
    const UI2_SLIDER_FRICTION = 3.0;  // 慣性減衰率 (指数: 大きいほど急停止)
    const UI2_SLIDER_MIN_V    = 0.02; // この速度未満で停止
    // ───────── 状態機械 ─────────
    //   'browse' : 一覧表示 (浮遊 + スライダー) / tap で選択へ
    //   'focus'  : 選択缶が中央へ移動 + 拡大中 or 完了状態
    //   'label'  : 画面全体にラベル色面展開中 or 完了状態
    let _ui2Mode = 'browse';
    let _ui2SelectedCan = null;
    let _ui2SelectedIdx = -1;
    // 缶の "元の transform" を復帰用に保存
    let _ui2CanStart = null;
    // ───────── 入室時 fade-in ─────────
    //   enterAsCamera() 直後に 2 秒かけてスプレー缶・影 Sprite が alpha 0 → 1 でフェード表示
    const UI2_FADEIN_MS = 1000;
    let _ui2FadeStart = null;   // null = fade 未開始 (= 入室前)、performance.now() 値 = fade 進行中/完了済
    const _ui2FadeMats = [];    // fade 対象マテリアル (can body/metal/cap/nozzle/hole + shadow sprite)
    function _ensureUi2Scene() {
      if (_ui2Scene) return;
      if (ROLE !== 'camera') return;
      _ui2Scene = new THREE.Scene();
      // background は null → canvas は透過、下の grid overlay (CSS) が背景として見える
      _ui2Scene.background = null;
      // カメラ: FOV 35°, distance 8 → 画面高さ = 2*8*tan(17.5°) ≒ 5m 相当。
      //   look-at Y = 2.5 → 画面中央=y2.5、画面下端=y0、画面上端=y5
      //   → 缶 (高さ約 4m) を y=0 開始にすれば画面高さ 80% (0 〜 4m) を占有、上 20% はスプレーボタン領域
      _ui2Camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 100);
      _ui2Camera.position.set(0, 2.5, 8);
      _ui2Camera.lookAt(0, 2.5, 0);
      // ライト
      _ui2Scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 2));
      const key = new THREE.DirectionalLight(0xffffff, 3);
      key.position.set(4, 6, 5);
      _ui2Scene.add(key);
      const fill = new THREE.DirectionalLight(0xffffff, 1.2);
      fill.position.set(-4, 2, -3);
      _ui2Scene.add(fill);
      // 共通マテリアル (本体色のみ缶毎に差替え) ─ 入室 fade-in のため transparent + 初期 opacity 0
      const metalMat = new THREE.MeshStandardMaterial({ color: 0xbfc5ca, metalness: 0.8, roughness: 0.25, transparent: true, opacity: 0 });
      const capMat   = new THREE.MeshStandardMaterial({ color: 0x242424, roughness: 0.48, transparent: true, opacity: 0 });
      const nozzleMat= new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.65, roughness: 0.28, transparent: true, opacity: 0 });
      const holeMat  = new THREE.MeshBasicMaterial({ color: 0x171717, transparent: true, opacity: 0 });
      _ui2FadeMats.push(metalMat, capMat, nozzleMat, holeMat);
      function _addCyl(parent, rt, rb, h, mat, y, seg) {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg || 64), mat);
        m.position.y = y;
        parent.add(m);
      }
      function _addRing(parent, r, t, y, mat) {
        const m = new THREE.Mesh(new THREE.TorusGeometry(r, t, 12, 64), mat);
        m.rotation.x = Math.PI / 2;
        m.position.y = y;
        parent.add(m);
      }
      // スライダーグループ (3 本の缶をまとめる、横ドラッグでループ)
      _ui2Slider = new THREE.Group();
      _ui2Slider.name = 'ui2-slider';
      _ui2Scene.add(_ui2Slider);
      function _makeCan(colorHex, xOffset) {
        const can = new THREE.Group();
        // 本体 (ラベル面) は colorHex (= 割り当てられた labelColor) を使用
        //   入室 fade-in のため transparent + 初期 opacity 0 で生成
        const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.35, roughness: 0.32, transparent: true, opacity: 0 });
        _ui2FadeMats.push(bodyMat);
        _addCyl(can, 0.5, 0.5, 2.4, bodyMat, 1.35);
        _addCyl(can, 0.25, 0.5, 0.32, metalMat, 2.71);
        _addCyl(can, 0.19, 0.25, 0.14, metalMat, 2.94);
        _addRing(can, 0.475, 0.025, 0.17, metalMat);
        _addRing(can, 0.48, 0.018, 2.53, metalMat);
        _addCyl(can, 0.31, 0.31, 0.52, capMat, 3.22);
        const capTop = new THREE.Mesh(new THREE.CircleGeometry(0.31, 64), capMat);
        capTop.rotation.x = -Math.PI / 2;
        capTop.position.y = 3.48;
        can.add(capTop);
        _addCyl(can, 0.13, 0.16, 0.12, nozzleMat, 3.56, 32);
        const nozzleHole = new THREE.Mesh(new THREE.CircleGeometry(0.035, 24), holeMat);
        nozzleHole.position.set(0, 3.625, 0.08);
        nozzleHole.rotation.x = -Math.PI / 2;
        can.add(nozzleHole);
        can.rotation.z = -0.04;
        can.position.set(xOffset, 0, 0);
        can.userData.colorHex = colorHex;
        can.userData.baseX = xOffset;        // ループ計算の基準値
        _ui2Slider.add(can);
        _ui2Cans.push(can);
      }
      // 3 本の缶を slider に配置 (local X = -s, 0, +s)
      //   本体の色 = 割り当てた labelColor (草の緑 / 星の藍 / 川の群青)
      UI2_CANS_DEF.forEach((def, i) => {
        _makeCan(def.labelColor, (i - 1) * UI2_CAN_SPACING);
        const can = _ui2Cans[i];
        can.userData.mode = def.mode;
        can.userData.labelColor = def.labelColor;
        can.userData.spawnColor = def.spawnColor;
      });
      // 画面下部スライダー全体を 5% 上に (画面高さ 5m の 5% = 0.25m)
      const UI2_LIFT = 5.0 * 0.05;
      _ui2Cans.forEach((can) => {
        can.position.y += UI2_LIFT;
        can.userData.baseY = can.position.y;
        can.userData.baseRotZ = can.rotation.z;
      });
      // ───────── 影 (Sprite = カメラ正対 → グリッド背景面に対して垂直に落ちる) ─────────
      //   各缶に 1 つずつ割当て、slider の子として一緒に横移動
      const shadowCanvas = document.createElement('canvas');
      shadowCanvas.width = 256;
      shadowCanvas.height = 256;
      const sctx = shadowCanvas.getContext('2d');
      const grad = sctx.createRadialGradient(128, 128, 8, 128, 128, 120);
      grad.addColorStop(0,    'rgba(15, 18, 24, 0.40)');
      grad.addColorStop(0.35, 'rgba(15, 18, 24, 0.24)');
      grad.addColorStop(0.7,  'rgba(15, 18, 24, 0.08)');
      grad.addColorStop(1,    'rgba(15, 18, 24, 0.00)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 256, 256);
      const shadowTex = new THREE.CanvasTexture(shadowCanvas);
      _ui2Cans.forEach((can) => {
        const sMat = new THREE.SpriteMaterial({
          map: shadowTex,
          transparent: true,
          opacity: 0,                 // 入室 fade-in: 初期 0 → target 0.8
          depthWrite: false,
          depthTest: true,
        });
        sMat.userData = { baseOpacity: 0.8 };
        _ui2FadeMats.push(sMat);
        const s = new THREE.Sprite(sMat);
        s.position.set(can.userData.baseX, 0.01, 0);   // 缶の真下
        s.scale.set(SHADOW_W0, SHADOW_H0, 1);
        s.userData.baseX = can.userData.baseX;
        _ui2Slider.add(s);
        _ui2Shadows.push(s);
      });
      // ───────── ラベル plane (色面のみ、camera 追従で画面覆い) ─────────
      const labelMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 1.0,
        depthTest: false, depthWrite: false,
      });
      _ui2Label = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), labelMat);
      _ui2Label.name = 'ui2-label';
      _ui2Label.renderOrder = 999;
      _ui2Label.scale.set(0, 0, 1);
      _ui2Label.visible = false;
      _ui2Label.frustumCulled = false;
      _ui2Scene.add(_ui2Label);
      // スライダー横ドラッグ + tap 選択 + 上スワイプ戻る
      _ui2AttachSliderDrag();
      log('ui2 scene ready (3 cans slider + label)', 'ok');
    }

    // ───────── トランジション共通 (easeInOutCubic 相当の smoothstep、並列実行可) ─────────
    //   progressCb/progressAt: 進捗が progressAt (0..1) に到達した時に 1 回だけ発火
    //   (focus の 80% で label 展開を overlap 開始する用途)
    const _ui2Transitions = [];
    function _ui2StartTransition(duration, updateFn, doneFn, progressCb, progressAt) {
      _ui2Transitions.push({
        duration, elapsed: 0, update: updateFn, done: doneFn,
        progressCb: progressCb || null, progressAt: progressAt || 0, progressFired: false,
      });
    }
    function _ui2UpdateTransition(dt) {
      if (_ui2Transitions.length === 0) return;
      for (let i = _ui2Transitions.length - 1; i >= 0; i--) {
        const tr = _ui2Transitions[i];
        tr.elapsed += dt;
        const raw = Math.min(tr.elapsed / tr.duration, 1);
        const t = raw * raw * (3 - 2 * raw);
        tr.update(t);
        if (tr.progressCb && !tr.progressFired && raw >= tr.progressAt) {
          tr.progressFired = true;
          tr.progressCb();
        }
        if (raw >= 1) {
          const done = tr.done;
          _ui2Transitions.splice(i, 1);
          if (done) done();
        }
      }
    }
    // ユーザー入力ガード: 進行中トランジションがあれば block
    function _ui2TransitionBusy() { return _ui2Transitions.length > 0; }

    // ───────── ラベル全画面サイズ算出 ─────────
    function _ui2LabelFullSize() {
      const distance = 1.5;
      const h = 2 * distance * Math.tan(THREE.MathUtils.degToRad(_ui2Camera.fov / 2));
      const w = h * _ui2Camera.aspect;
      return { w, h };
    }

    // ───────── ラベル位置更新 (毎フレーム、camera 前方 1.5m にクランプ) ─────────
    const _ui2LabelFwd = new THREE.Vector3();
    function _ui2UpdateLabelFollow() {
      if (!_ui2Label || !_ui2Label.visible) return;
      _ui2LabelFwd.set(0, 0, -1).applyQuaternion(_ui2Camera.quaternion);
      _ui2Label.position.copy(_ui2Camera.position).addScaledVector(_ui2LabelFwd, 1.5);
      _ui2Label.quaternion.copy(_ui2Camera.quaternion);
    }

    // ───────── 選択アクション: 缶中央移動 + 拡大 → ラベル展開まで自動連鎖 ─────────
    function _ui2SelectCan(idx) {
      if (_ui2Mode !== 'browse' || _ui2TransitionBusy()) return;
      const can = _ui2Cans[idx];
      if (!can) return;
      _ui2SelectedCan = can;
      _ui2SelectedIdx = idx;
      _ui2Mode = 'focus';
      // ① 即時: state.myColor + state.myRole を更新 (次 pose で全端末に伝播)
      //   ロール付与: マスターで行われていた paintMode と同じ役割を camera 自身で持つ。
      //   spray2 送信時に payload.role として送信され、受信側で該当 mode の spawn が発火される。
      state.myColor = can.userData.spawnColor;
      state.myRole  = can.userData.mode || null;
      log('spray color → ' + state.myColor + ' / role → ' + state.myRole, 'ok');
      // ② 元の transform を保存 (戻し用)
      _ui2CanStart = {
        pos: can.position.clone(),
        rot: can.rotation.clone(),
        scale: can.scale.clone(),
      };
      // ③ 目標 transform:
      //   X=0 中央、Y は画面を缶でいっぱいに (= 缶の垂直中心を画面中央 y=2.5 に揃える)
      //   缶モデル垂直中心 local y ≈ 1.9 (base 0.145 〜 top 3.68 の中間)
      //   scale 3x 時: target.y = 2.5 - 1.9*3 = -3.2 → 缶が画面上下にはみ出し、下部ギャップ消滅
      const CAN_ZOOM = 3.5;
      const CAN_MODEL_CENTER_Y = 1.9;
      const SCREEN_MID_Y = 2.5;
      const targetPos = can.position.clone();
      targetPos.x = 0;
      targetPos.y = SCREEN_MID_Y - CAN_MODEL_CENTER_Y * CAN_ZOOM;
      const targetScale = can.scale.clone().multiplyScalar(CAN_ZOOM);
      const startPos = _ui2CanStart.pos.clone();
      const startScale = _ui2CanStart.scale.clone();
      // ④ 対応する shadow を同期的にフェードアウト
      //    拡大アニメ 80% の時点で label 展開を発火 (overlap)、終了時に shadow を非表示
      const sh = _ui2Shadows[idx];
      _ui2StartTransition(0.55,
        (t) => {
          can.position.lerpVectors(startPos, targetPos, t);
          can.scale.lerpVectors(startScale, targetScale, t);
          if (sh && sh.material) sh.material.opacity = (1 - t) * 0.8;
        },
        () => { if (sh) sh.visible = false; },
        () => { _ui2OpenLabel(); },   // progressCb at 70%
        0.7                            // progressAt = 70%
      );
    }
    function _ui2OpenLabel() {
      if (_ui2Mode !== 'focus' || !_ui2SelectedCan) return;
      _ui2Mode = 'label';
      _ui2Label.material.color.set(_ui2SelectedCan.userData.labelColor);
      _ui2Label.visible = true;
      // 画面全体サイズに最初から拡大、opacity を 0→1 でフェードイン
      const full = _ui2LabelFullSize();
      _ui2Label.scale.set(full.w, full.h, 1);
      _ui2Label.material.opacity = 0;
      _ui2StartTransition(0.45,
        (t) => {
          _ui2Label.material.opacity = t;
        },
        () => {
          // 完全展開完了 → 他オブジェクトを隠して描画コスト削減
          if (_ui2Slider) _ui2Slider.visible = false;
        }
      );
    }
    // 戻る (swipe up): ラベル縮小 → 80% で缶復帰を overlap 開始 → browse
    function _ui2CloseLabelAndReturn() {
      if (_ui2Mode !== 'label' || _ui2TransitionBusy()) return;
      if (_ui2Slider) _ui2Slider.visible = true;
      // 缶復帰用の start/end を事前にキャプチャ
      const can = _ui2SelectedCan;
      const sh  = _ui2Shadows[_ui2SelectedIdx];
      const curPos = can.position.clone();
      const curScale = can.scale.clone();
      function _startCanReturn() {
        if (sh) sh.visible = true;
        _ui2StartTransition(0.55,
          (t) => {
            can.position.lerpVectors(curPos, _ui2CanStart.pos, t);
            can.scale.lerpVectors(curScale, _ui2CanStart.scale, t);
            if (sh && sh.material) sh.material.opacity = t * 0.8;
          },
          () => {
            can.rotation.copy(_ui2CanStart.rot);
            _ui2Mode = 'browse';
            _ui2SelectedCan = null;
            _ui2SelectedIdx = -1;
            _ui2CanStart = null;
          }
        );
      }
      // ラベル opacity フェードアウト、80% の時点で缶復帰を発火 (overlap)
      _ui2StartTransition(0.45,
        (t) => {
          _ui2Label.material.opacity = 1 - t;
        },
        () => {
          _ui2Label.visible = false;
          _ui2Label.material.opacity = 0;
        },
        _startCanReturn,
        0.8
      );
    }

    // ===== スライダー横ドラッグ (タッチ/マウス) =====
    //   pointerdown で start、pointermove で offset を更新、pointerup で終了。
    //   offset はループなので無限に増減してよいが、各缶の表示位置は modulo 計算でラップする。
    function _ui2AttachSliderDrag() {
      const el = renderer.domElement;
      if (!el || el.__ui2DragAttached) return;
      el.__ui2DragAttached = true;
      // Android Chrome 対策: canvas の touch-action を 'none' にして、ブラウザのスクロール/
      //   ズームジェスチャが pointer イベント列を中断しないようにする (pointermove が
      //   最後のみに潰されて慣性が計算できない問題を解消)
      el.style.touchAction = 'none';
      let dragging = false, lastX = 0;
      let startX = 0, startY = 0, startT = 0;
      // X 画面ピクセル → world 単位への変換係数 (perspective, distance ~8m 面で近似)
      function _pxToWorld(px) {
        const aspect = window.innerWidth / Math.max(1, window.innerHeight);
        const worldWidth = 5 * aspect;
        return (px / window.innerWidth) * worldWidth;
      }
      // 画面 X → world X (slider 平面上) で近い can を特定
      const _ui2Ray = new THREE.Raycaster();
      const _ui2Pointer = new THREE.Vector2();
      function _ui2FindTappedCan(clientX, clientY) {
        const rect = el.getBoundingClientRect();
        _ui2Pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _ui2Pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _ui2Ray.setFromCamera(_ui2Pointer, _ui2Camera);
        const hits = _ui2Ray.intersectObjects(_ui2Cans, true);
        if (hits.length === 0) return -1;
        // ヒットした mesh の最も浅い祖先 can を特定
        for (const h of hits) {
          let o = h.object;
          while (o && !_ui2Cans.includes(o)) o = o.parent;
          if (o) return _ui2Cans.indexOf(o);
        }
        return -1;
      }
      let lastMoveT = 0;   // 慣性算出用: 直近 pointermove の時刻
      el.addEventListener('pointerdown', (ev) => {
        if (!_isCameraUIMode()) return;
        if (_ui2TransitionBusy()) return;
        dragging = true;
        startX = ev.clientX; startY = ev.clientY;
        startT = performance.now();
        lastX = ev.clientX;
        lastMoveT = startT;
        _ui2SliderVelocity = 0;   // 新しいドラッグ開始時に慣性キャンセル
        try { el.setPointerCapture(ev.pointerId); } catch (_) {}
      });
      el.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        if (_ui2Mode === 'browse') {
          const nowT = performance.now();
          const dx = ev.clientX - lastX;
          const dtMs = Math.max(1, nowT - lastMoveT);
          const dxWorld = _pxToWorld(dx);
          _ui2SliderOffsetX += dxWorld;
          // 瞬間速度 (world unit / sec) を記録 → pointerup で慣性開始に使う
          _ui2SliderVelocity = dxWorld / (dtMs / 1000);
          lastX = ev.clientX;
          lastMoveT = nowT;
        }
      });
      function _endDrag(ev) {
        if (!dragging) return;
        dragging = false;
        try { el.releasePointerCapture(ev.pointerId); } catch (_) {}
        const dX = ev.clientX - startX;
        const dY = ev.clientY - startY;
        const dT = performance.now() - startT;
        const dist = Math.hypot(dX, dY);
        // ─── tap 判定: 短距離 (<10px) かつ短時間 (<400ms) ───
        if (dist < 10 && dT < 400) {
          _ui2SliderVelocity = 0;    // タップは慣性を発生させない
          if (_ui2Mode === 'browse') {
            const idx = _ui2FindTappedCan(ev.clientX, ev.clientY);
            if (idx >= 0) _ui2SelectCan(idx);
          }
          return;
        }
        // ─── 縦スワイプ (|dY| > 60px かつ |dY| > |dX|): label mode の "戻る"
        //      上→下 / 下→上 どちら方向でも発火
        if (Math.abs(dY) > 60 && Math.abs(dY) > Math.abs(dX)) {
          _ui2SliderVelocity = 0;
          if (_ui2Mode === 'label') _ui2CloseLabelAndReturn();
          return;
        }
        // 横ドラッグ完了 → _ui2SliderVelocity に最終速度が入っており、anim tick で慣性スライド継続
        // それ以外は browse mode の横ドラッグが incremental で既に適用済み
      }
      el.addEventListener('pointerup', _endDrag);
      el.addEventListener('pointercancel', _endDrag);
    }

    // ===== 効果2 UI の毎フレーム更新 (浮遊アニメ + 影連動) =====
    //   既存メインループ内の 'effect2 ON + camera' 分岐で呼ばれる。
    //   clock は tick 側のメインインスタンスを共有参照 (後方で定義されるので window 経由で参照可)。
    function _ui2AnimUpdate(elapsed, dt) {
      if (!_ui2Scene) return;
      const n = _ui2Cans.length;
      if (n === 0) return;
      // ─── 入室 fade-in (2 秒) ───
      //   _ui2FadeStart === null (未入室) の間は opacity 0 のまま。
      //   fade 中は alpha 補間、t >= 1 で完了フラグに切替えて tick 処理をスキップ。
      if (_ui2FadeStart !== null && _ui2FadeStart >= 0) {
        const t = Math.min(1, (performance.now() - _ui2FadeStart) / UI2_FADEIN_MS);
        for (const m of _ui2FadeMats) {
          const base = (m.userData && typeof m.userData.baseOpacity === 'number') ? m.userData.baseOpacity : 1.0;
          m.opacity = base * t;
        }
        if (t >= 1) _ui2FadeStart = -1;  // -1 = 完了済 (以降は tick で処理しない)
      }
      // ─── スライダー慣性 (指数減衰) ───
      if (_ui2Mode === 'browse' && Math.abs(_ui2SliderVelocity) > UI2_SLIDER_MIN_V) {
        _ui2SliderOffsetX += _ui2SliderVelocity * dt;
        _ui2SliderVelocity *= Math.exp(-UI2_SLIDER_FRICTION * dt);
        if (Math.abs(_ui2SliderVelocity) < UI2_SLIDER_MIN_V) _ui2SliderVelocity = 0;
      }
      // スライダーループ用の幅 (3 本の缶を無限に送れるよう modulo)
      const spanW = n * UI2_CAN_SPACING;
      const halfSpan = spanW / 2;
      // 全缶を同じ位相でふわふわ浮遊 + 横オフセット (ループ)
      for (let i = 0; i < n; i++) {
        const can = _ui2Cans[i];
        // 選択缶は browse 以外のモード中はトランジション/固定で位置管理されるのでスキップ
        if (can === _ui2SelectedCan && _ui2Mode !== 'browse') continue;
        // ─── 横ループ: baseX + sliderOffsetX を wrap して [-halfSpan, +halfSpan) に ───
        let x = can.userData.baseX + _ui2SliderOffsetX;
        while (x >  halfSpan) x -= spanW;
        while (x < -halfSpan) x += spanW;
        can.position.x = x;
        // ─── 浮遊 (phase を can 毎に少しずらして同期しすぎないように) ───
        const phase = elapsed * 1.5 + i * 0.5;
        const floatOffset = Math.sin(phase) * FLOAT_AMP;
        can.position.y = can.userData.baseY + floatOffset;
        can.rotation.z = can.userData.baseRotZ + Math.sin(elapsed * 0.8 + i * 0.4) * 0.035;
        can.rotation.x = Math.sin(elapsed * 0.6 + i * 0.3) * 0.025;
        // ─── 対応する影を同じ x に、浮遊で scale / opacity を連動 ───
        const s = _ui2Shadows[i];
        if (s) {
          s.position.x = x;
          const heightRatio = Math.max(0, Math.min(1, (floatOffset + FLOAT_AMP) / (FLOAT_AMP * 2)));
          const sFactor = 1.15 - heightRatio * 0.25;
          s.scale.set(SHADOW_W0 * sFactor, SHADOW_H0 * sFactor, 1);
          s.material.opacity = 0.9 - heightRatio * 0.4;
        }
      }
    }
    function _ui2Resize() {
      if (!_ui2Camera) return;
      _ui2Camera.aspect = window.innerWidth / window.innerHeight;
      _ui2Camera.updateProjectionMatrix();
    }
    window.addEventListener('resize', _ui2Resize);

    // ===== スプレー照準リング (observer / master 限定) =====
    //   各 camera avatar の視線方向にローカル raycast を打ち、衝突点に単位半径リングを配置。
    //   以前動作確認済みのロジックを復元: RingGeometry(0.9, 1.0, 48) + MeshBasicMaterial。
    //   半径 = sprayer と同じ式 (min(hit.distance × tan(20°), SPRAY_MAX_WORLD_R)) → 塗装範囲と一致。
    //   色は avatar.color (= ランダム割当の塗装色) と連動、camera 側では生成しない。
    const _aimIndicators = new Map();   // avatar id → { mesh, mat }
    const _aimRayAim = new THREE.Raycaster();
    const _aimAxisZ  = new THREE.Vector3(0, 0, 1);
    const _aimTmpFwd = new THREE.Vector3();
    const _aimTmpN   = new THREE.Vector3();
    const _aimTmpPos = new THREE.Vector3();
    const _aimTmpQ   = new THREE.Quaternion();
    const _aimTmpCol = new THREE.Color();
    function _ensureAimIndicator(av) {
      if (ROLE === 'camera') return null;    // camera 側では一切生成しない
      if (!av || av.role !== 'camera') return null;
      let rec = _aimIndicators.get(av.id);
      if (rec) return rec;
      // 単位半径のリング (inner 0.9, outer 1.0、48 セグメント)。後で scale で worldR に合わせる。
      const geom = new THREE.RingGeometry(0.9, 1.0, 48);
      const mat  = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0.85,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = 'aim-' + av.id;
      mesh.renderOrder = 20;
      mesh.frustumCulled = false;
      mesh.visible = false;
      scene.add(mesh);
      rec = { mesh, mat };
      _aimIndicators.set(av.id, rec);
      return rec;
    }
    function _removeAimIndicator(id) {
      const rec = _aimIndicators.get(id);
      if (!rec) return;
      if (rec.mesh.parent) rec.mesh.parent.remove(rec.mesh);
      if (rec.mesh.geometry) rec.mesh.geometry.dispose();
      if (rec.mat) rec.mat.dispose();
      _aimIndicators.delete(id);
    }
    function _aimIndicatorTick() {
      if (ROLE === 'camera') return;
      for (const av of avatars.values()) {
        if (!av || av.role !== 'camera' || !av.grp) continue;
        const rec = _ensureAimIndicator(av);
        if (!rec) continue;
        // avatar 前方 (local -Z) を world へ
        _aimTmpFwd.set(0, 0, -1).applyQuaternion(av.grp.quaternion).normalize();
        _aimTmpPos.copy(av.grp.position);
        _aimRayAim.set(_aimTmpPos, _aimTmpFwd);
        const hits = _aimRayAim.intersectObjects(_sprayables, false);
        let hit = null;
        for (const h of hits) {
          if (h && h.object && h.object.userData && h.object.userData.paintRT) {
            hit = h; break;
          }
        }
        if (!hit) { rec.mesh.visible = false; continue; }
        // world radius (sprayer と同じ式)
        const worldR = Math.min(hit.distance * Math.tan(SPRAY_HALF_ANGLE), SPRAY_MAX_WORLD_R);
        // 法線を world へ
        if (hit.face && hit.face.normal) {
          _aimTmpN.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
        } else {
          _aimTmpN.copy(_aimTmpFwd).multiplyScalar(-1);
        }
        // 法線がレイと同方向なら反転 (壁の裏側ヒット時のケア)
        if (_aimTmpN.dot(_aimTmpFwd) > 0) _aimTmpN.multiplyScalar(-1);
        // リングを面に合わせる
        _aimTmpQ.setFromUnitVectors(_aimAxisZ, _aimTmpN);
        rec.mesh.position.copy(hit.point).addScaledVector(_aimTmpN, 0.002);
        rec.mesh.quaternion.copy(_aimTmpQ);
        rec.mesh.scale.setScalar(worldR);
        // 色: avatar.color (塗装色) と連動
        if (typeof av.color === 'string') {
          _aimTmpCol.set(av.color);
          rec.mat.color.copy(_aimTmpCol);
        } else if (typeof av.color === 'number') {
          rec.mat.color.setHex(av.color);
        }
        rec.mesh.visible = true;
      }
    }

    // ===== Spray 同期最適化 (送信側バッチ化、100ms 窓) =====
    //   40Hz × カメラ数 の spray2 を 100ms 窓で 1 回の emit に集約。
    //   モード派生オブジェクト発生 (modeSpawn/modeOverwrite) は **分散生成** に移行したため
    //   ネット経路に乗せない。各クライアントが spray2 の world 情報から独立に再現。
    const SPRAY_BATCH_INTERVAL_MS = 100;
    const _sprayOutBuf = [];
    let _sprayOutLastFlushT = 0;
    function _sprayFlushTick() {
      const now = performance.now();
      if (now - _sprayOutLastFlushT < SPRAY_BATCH_INTERVAL_MS) return;
      _sprayOutLastFlushT = now;
      if (!(socket && socket.connected)) {
        _sprayOutBuf.length = 0;
        return;
      }
      if (_sprayOutBuf.length) socket.emit('spray2Batch', _sprayOutBuf.splice(0));
    }

    // ===== Spray 受信側 (P4: GPU 多点 1-pass 描画) =====
    //   受信した 1 frame 分の全 spray を target 別にグループ化し、各 target について
    //   1 draw call で全点を描画 (InstancedBufferGeometry)。
    //   バッチ内の件数に関わらず 1 target = 1 GPU render pass。受信ラグ発生源を根本除去。
    const _applyRemoteBuf = [];
    let _applyRemoteScheduled = false;
    function _scheduleApplyRemote(data) {
      if (!data || typeof data.u !== 'number' || typeof data.v !== 'number') return;
      if (!data.tgt) return;
      _applyRemoteBuf.push(data);
      if (_applyRemoteScheduled) return;
      _applyRemoteScheduled = true;
      requestAnimationFrame(() => {
        _applyRemoteScheduled = false;
        const batch = _applyRemoteBuf.splice(0);
        // target mesh (= paintRT) 別にグループ化
        const byRT = new Map();  // rt → [point...]
        for (const d of batch) {
          const mesh = _paintables.get(d.tgt);
          if (!mesh) continue;
          const rt = mesh.userData && mesh.userData.paintRT;
          if (!rt) continue;
          if (!byRT.has(rt)) byRT.set(rt, []);
          byRT.get(rt).push(d);
        }
        // 各 RT について 1 draw call (chunk 内) で描画
        for (const [rt, pts] of byRT) {
          _applyPaintBatch(rt, pts);
        }
      });
    }

    // ============ モード別ジオメトリ ============
    function _makeGrassGeometry() {
      const g = new THREE.BufferGeometry();
      const H = 0.06, W = 0.012;
      const positions = new Float32Array([
        -W / 2, 0, 0,   W / 2, 0, 0,   W / 2, H, 0,  -W / 2, H, 0,
         0, 0, -W / 2,  0, 0, W / 2,   0, H, W / 2,   0, H, -W / 2,
      ]);
      const indices = [0,1,2, 0,2,3, 4,5,6, 4,6,7];
      g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      g.setIndex(indices);
      g.computeVertexNormals();
      return g;
    }
    function _makeFlatTileGeometry(size) {
      const g = new THREE.PlaneGeometry(size, size);
      g.rotateX(-Math.PI / 2);  // 水平、normal は +Y
      return g;
    }

    // 川モード用: space3 の materialBox から低解像度ノイズ生成を流用 (bgRT & 頂点変位は廃止)
    //   32×32 の低周波ノイズを Linear filter で upscale → 大きな滑らかな blob 感を得る
    let _sharedRiverNoiseTex = null;
    function _ensureSharedRiverNoise() {
      if (_sharedRiverNoiseTex) return _sharedRiverNoiseTex;
      const SIZE = 32;
      const cv = document.createElement('canvas');
      cv.width = SIZE; cv.height = SIZE;
      const ctx = cv.getContext('2d');
      const img = ctx.createImageData(SIZE, SIZE);
      for (let i = 0; i < img.data.length; i += 4) {
        img.data[i    ] = (Math.random() * 255) | 0;
        img.data[i + 1] = (Math.random() * 255) | 0;
        img.data[i + 2] = (Math.random() * 255) | 0;
        img.data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      const tex = new THREE.CanvasTexture(cv);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      _sharedRiverNoiseTex = tex;
      return tex;
    }
    // 全 river チャンクで uTime を共有するための共通 uniforms (ShaderMaterial.uniforms を同一参照化)
    const _sharedRiverUniforms = {
      uNoise:     { value: null },
      uTime:      { value: 0 },
      uBaseColor: { value: null },
      uOpacity:   { value: 0.75 },
    };
    // ===== 改善案B: wood (草) 用 MeshBasicMaterial + onBeforeCompile fade injection =====
    //   per-instance aSpawnTime/aFadeOutTime 属性と u_modeTime uniform を元に scale を自律計算。
    //   CPU 側の毎フレーム setMatrixAt を廃止するためのマテリアル。
    const _woodShaderMats = [];
    function _makeWoodGrassMaterial() {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x2d8f3a, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
      });
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.u_modeTime = _modeTimeUniform;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>',
            '#include <common>\nattribute float aSpawnTime;\nattribute float aFadeOutTime;\nuniform float u_modeTime;\nvarying float vModeFade;')
          .replace('#include <begin_vertex>',
            '#include <begin_vertex>\n' +
            'float _fin  = (aSpawnTime  < 0.0) ? 0.0 : clamp((u_modeTime - aSpawnTime)  / ' + MODE_FADE_SEC.toFixed(3) + ', 0.0, 1.0);\n' +
            'float _fout = (aFadeOutTime < 0.0) ? 1.0 : (1.0 - clamp((u_modeTime - aFadeOutTime) / ' + MODE_FADE_SEC.toFixed(3) + ', 0.0, 1.0));\n' +
            'float _modeScale = _fin * _fout;\n' +
            'vModeFade = _modeScale;\n' +
            'transformed *= _modeScale;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vModeFade;')
          .replace('#include <output_fragment>',
            'gl_FragColor.a *= vModeFade;\n#include <output_fragment>')
          // 新 Three.js 版が <opaque_fragment> を使うケースに対応
          .replace('#include <opaque_fragment>',
            'gl_FragColor.a *= vModeFade;\n#include <opaque_fragment>');
        _woodShaderMats.push(shader);
      };
      return mat;
    }

    function _makeRiverShaderMaterial() {
      if (!_sharedRiverUniforms.uNoise.value) _sharedRiverUniforms.uNoise.value = _ensureSharedRiverNoise();
      if (!_sharedRiverUniforms.uBaseColor.value) _sharedRiverUniforms.uBaseColor.value = new THREE.Color(0x1aa0e8);
      // World-space UV サンプリング: 隣接タイル同士で位相連続 (格子感を消す)
      // 頂点変位・bgRT 廃止、fragment だけでさざ波 (ノイズ2枚スクロール + Fresnel 風ハイライト)
      // 改善案B: 共有時刻 uniform を追加 (fade 計算用)
      const _riverUni = Object.assign({ u_modeTime: _modeTimeUniform }, _sharedRiverUniforms);
      return new THREE.ShaderMaterial({
        uniforms: _riverUni,
        vertexShader: `
          attribute float aSpawnTime;
          attribute float aFadeOutTime;
          uniform float u_modeTime;
          varying vec2 vWxz;
          varying vec3 vViewDir;
          varying vec3 vNormal;
          varying float vModeFade;
          void main() {
            // 改善案B: per-instance fade 計算 (shader 内で scale 自律)
            float _fin  = (aSpawnTime  < 0.0) ? 0.0 : clamp((u_modeTime - aSpawnTime)  / ${MODE_FADE_SEC.toFixed(3)}, 0.0, 1.0);
            float _fout = (aFadeOutTime < 0.0) ? 1.0 : (1.0 - clamp((u_modeTime - aFadeOutTime) / ${MODE_FADE_SEC.toFixed(3)}, 0.0, 1.0));
            float _modeScale = _fin * _fout;
            vModeFade = _modeScale;
            vec3 scaledPos = position * _modeScale;
            // InstancedMesh: instanceMatrix を適用
            vec4 wPos = modelMatrix * instanceMatrix * vec4(scaledPos, 1.0);
            vWxz = wPos.xz;
            vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(scaledPos, 1.0);
            vViewDir = normalize(-mvPos.xyz);
            vNormal  = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform sampler2D uNoise;
          uniform float uTime;
          uniform vec3  uBaseColor;
          uniform float uOpacity;
          varying vec2 vWxz;
          varying vec3 vViewDir;
          varying vec3 vNormal;
          varying float vModeFade;
          void main() {
            vec2 n1 = texture2D(uNoise, vWxz * 1.2 + vec2(uTime * 0.07,  uTime * 0.04)).rg;
            vec2 n2 = texture2D(uNoise, vWxz * 0.8 - vec2(uTime * 0.05, -uTime * 0.06)).rg;
            float wave = (n1.r + n2.r - 1.0);
            float fres = pow(1.0 - max(dot(vNormal, vViewDir), 0.0), 2.5);
            float sparkle = pow(max(0.0, wave + 0.3), 4.0) * 0.6;
            vec3 col = uBaseColor + wave * 0.12 + vec3(sparkle);
            col = mix(col, vec3(1.0), fres * 0.25);
            gl_FragColor = vec4(col, uOpacity * vModeFade);   // 改善案B: fade を alpha に反映
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }
    function _makeBillboardStarGeometry(size) {
      const g = new THREE.PlaneGeometry(size, size);
      return g;
    }

    // ===== sky mode: pulsing star ShaderMaterial =====
    //   ・各 instance ごとに固有 phase (位置 hash) で位相をずらし、周期 2 秒で scale 0.6〜1.4 倍に脈動
    //   ・fragment: 中心ほど明るい radial gradient + additive blending で星状の輝きを表現
    //   ・ベース色は わずか青寄せ (#e8f4ff)
    //   ・毎フレーム u_time を更新 (sky チャンクが複数生成されても material は 1 個/チャンクなので配列管理)
    const _skyShaderMats = [];
    function _makeSkyStarShaderMaterial() {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          u_time:     { value: 0 },
          u_modeTime: _modeTimeUniform,
          u_color:    { value: new THREE.Color('#e8f4ff') },
        },
        // 注: Three.js ShaderMaterial は InstancedBufferGeometry 検出時に
        //   `attribute mat4 instanceMatrix;` を自動で prefix に挿入する。
        //   明示宣言すると duplicate でコンパイル失敗するため、宣言しないこと。
        vertexShader: `
          attribute float aSpawnTime;
          attribute float aFadeOutTime;
          uniform float u_time;
          uniform float u_modeTime;
          varying vec2 vUv;
          varying float vPulse;
          varying float vInstScale;
          void main() {
            vUv = uv;
            vec3 instancePos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            // 改善案B: per-instance fade (旧 instanceMatrix.scale 読取から置換)
            float _fin  = (aSpawnTime  < 0.0) ? 0.0 : clamp((u_modeTime - aSpawnTime)  / ${MODE_FADE_SEC.toFixed(3)}, 0.0, 1.0);
            float _fout = (aFadeOutTime < 0.0) ? 1.0 : (1.0 - clamp((u_modeTime - aFadeOutTime) / ${MODE_FADE_SEC.toFixed(3)}, 0.0, 1.0));
            float instScale = _fin * _fout;
            vInstScale = instScale;
            // 位置から擬似ランダム phase (0..2π) を導出 → instance ごとに位相ずらし
            float phase = fract(sin(dot(instancePos, vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
            // 周期 2 秒 → 角速度 π rad/s
            float pulse = 0.5 + 0.5 * sin(u_time * 3.14159265 + phase); // 0..1
            float pulseScale = 0.6 + 0.8 * pulse;                       // 0.6..1.4
            vPulse = pulse;
            // billboard: instance 中心を view 空間に変換 → position.xy を view 空間で加算 (常にカメラ正対)
            vec4 mvCenter = modelViewMatrix * vec4(instancePos, 1.0);
            vec2 offset   = position.xy * pulseScale * instScale;
            gl_Position   = projectionMatrix * (mvCenter + vec4(offset, 0.0, 0.0));
          }
        `,
        // 白背景 (0xffffff) 上での視認性を確保するため NormalBlending + alpha radial で描画。
        // AdditiveBlending は白背景だと加算が飽和して見えないため不採用。
        fragmentShader: `
          precision mediump float;
          uniform vec3 u_color;
          varying vec2 vUv;
          varying float vPulse;
          varying float vInstScale;
          void main() {
            vec2 d = vUv - 0.5;
            float r = length(d);
            float alpha = smoothstep(0.5, 0.0, r);              // 中心=1, 外周=0 の radial gradient
            float a     = alpha * (0.55 + 0.45 * vPulse) * clamp(vInstScale, 0.0, 1.0);
            gl_FragColor = vec4(u_color, a);
          }
        `,
        transparent: true,
        blending: THREE.NormalBlending,
        depthWrite: false,
      });
      _skyShaderMats.push(mat);
      return mat;
    }

    // ============ Union-Find ============
    function _modeFind(b) {
      while (b.parent !== b) { b.parent = b.parent.parent; b = b.parent; }
      return b;
    }
    function _modeUnion(a, b) {
      const ra = _modeFind(a), rb = _modeFind(b);
      if (ra === rb) return ra;
      if (ra.rank < rb.rank) {
        ra.parent = rb; rb.size += ra.size; rb.gateOpen = rb.gateOpen || ra.gateOpen; return rb;
      } else if (ra.rank > rb.rank) {
        rb.parent = ra; ra.size += rb.size; ra.gateOpen = ra.gateOpen || rb.gateOpen; return ra;
      } else {
        rb.parent = ra; ra.rank++; ra.size += rb.size; ra.gateOpen = ra.gateOpen || rb.gateOpen; return ra;
      }
    }

    // ============ チャンク管理 ============
    function _ensureChunkGroup() {
      if (_modeChunkGroup) return _modeChunkGroup;
      _modeChunkGroup = new THREE.Group();
      _modeChunkGroup.name = 'mode-spawn-root';
      scene.add(_modeChunkGroup);
      return _modeChunkGroup;
    }
    function _chunkKey(mode, cx, cy, cz) { return mode + '|' + cx + ',' + cy + ',' + cz; }
    function _ensureChunk(mode, cx, cy, cz) {
      const key = _chunkKey(mode, cx, cy, cz);
      let ch = _modeChunks.get(key);
      if (ch) return ch;
      const rule = MODE_RULES[mode]; if (!rule) return null;
      const group = _ensureChunkGroup();
      const geom = rule.makeGeometry();
      const mat  = rule.makeMaterial();
      const mesh = new THREE.InstancedMesh(geom, mat, rule.maxPerChunk);
      mesh.count = 0;
      mesh.name = 'chunk-' + key;
      mesh.frustumCulled = false;  // カリングは手動 (距離ベース)
      // チャンク中心にメッシュを置くわけではない: 各 instance は world 座標で配置する
      // 位置リセットは group の 0,0,0 のまま。(mesh.position = 0,0,0)
      group.add(mesh);
      ch = { mode, cx, cy, cz, mesh, count: 0, lodActive: false,
             cxWorld: (cx + 0.5) * MODE_CHUNK_SIZE,
             cyWorld: (cy + 0.5) * MODE_CHUNK_SIZE, czWorld: (cz + 0.5) * MODE_CHUNK_SIZE,
             instanceMeta: [] };  // index 対応: 各 instance の { ix, iy, iz, pos, quat, scaleTarget, fadingOut }
      _modeChunks.set(key, ch);
      // 改善案B: per-instance fade 属性を付与
      _attachModeInstanceAttrs(ch);
      return ch;
    }
    function _chunkOfWorld(mode, wx, wy, wz) {
      const cx = Math.floor(wx / MODE_CHUNK_SIZE);
      const cy = Math.floor(wy / MODE_CHUNK_SIZE);
      const cz = Math.floor(wz / MODE_CHUNK_SIZE);
      return _ensureChunk(mode, cx, cy, cz);
    }

    // カメラカリング + 距離 LOD:
    //   d <= FAR_LOD_START              → 可視, full count
    //   FAR_LOD_START < d <= CULL_DIST  → 可視, count = full × FAR_LOD_RATIO (間引き)
    //   d > CULL_DIST                   → 不可視
    // 発火順はランダム散布なので、末尾を間引く形でも空間的に均等に残る。
    const _modeCullCamPos = (window.THREE ? new THREE.Vector3() : null);
    function _modeCullTick() {
      const nowT = performance.now();
      if (nowT - _modeLastCullT < MODE_CULL_INTERVAL_MS) return;
      _modeLastCullT = nowT;
      if (!camera || !_modeChunkGroup) return;
      camera.getWorldPosition(_modeCullCamPos);
      const cullD2 = MODE_CULL_DIST * MODE_CULL_DIST;
      const lodD2  = MODE_FAR_LOD_START * MODE_FAR_LOD_START;
      for (const ch of _modeChunks.values()) {
        const dx = ch.cxWorld - _modeCullCamPos.x;
        const dy = ch.cyWorld - _modeCullCamPos.y;
        const dz = ch.czWorld - _modeCullCamPos.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > cullD2) {
          if (ch.mesh.visible) ch.mesh.visible = false;
          ch.lodActive = false;
          continue;
        }
        if (!ch.mesh.visible) ch.mesh.visible = true;
        if (d2 > lodD2) {
          // 遠距離 LOD: count を間引く
          const lodCount = Math.floor(ch.count * MODE_FAR_LOD_RATIO);
          if (ch.mesh.count !== lodCount) ch.mesh.count = lodCount;
          ch.lodActive = true;
        } else {
          // 近距離: full
          if (ch.mesh.count !== ch.count) ch.mesh.count = ch.count;
          ch.lodActive = false;
        }
      }
    }

    // ============ ジオメトリ補助 (法線→quaternion) ============
    const _modeAxisY = new THREE.Vector3(0, 1, 0);
    const _modeTmpV1 = new THREE.Vector3();
    const _modeTmpV2 = new THREE.Vector3();
    const _modeTmpQ  = new THREE.Quaternion();
    function _modeOrientQuat(nx, ny, nz, outQ) {
      _modeTmpV1.set(nx, ny, nz);
      if (_modeTmpV1.lengthSq() < 1e-6) { outQ.identity(); return; }
      _modeTmpV1.normalize();
      outQ.setFromUnitVectors(_modeAxisY, _modeTmpV1);
    }

    // ============ 発火 (ボクセル → チャンクの InstancedMesh へ) ============
    //   data: { mode, x, y, z, nx, ny, nz, r }
    //   戻り値: true=少なくとも1本描画成功 / false=チャンク cap で失敗 (呼び出し側で再試行可)
    //   history batch (初期ロード) 専用: フェードなしで即座にフル描画
    function _renderModeSpawnImmediate(data) {
      return _renderModeSpawnCore(data, 1.0, null);
    }
    // アニメーション用: 初期スケール 0 でスロット確保しつつ per-blade メタを返す
    //   collected: push 先の配列。各 blade は { chunk, idx, pos, quat, scaleTarget }
    function _allocateAnimatedBlades(data, collected) {
      return _renderModeSpawnCore(data, 0.0, collected);
    }
    // 内部実装: initialScaleFactor で描画スケールを制御、collected 非null時は per-blade メタ収集
    function _renderModeSpawnCore(data, initialScaleFactor, collected) {
      if (!data || !data.mode) return false;
      const rule = MODE_RULES[data.mode]; if (!rule) return false;
      const ch = _chunkOfWorld(data.mode, data.x, data.y, data.z);
      if (!ch) return false;
      if (ch.count >= rule.maxPerChunk) return false;
      const startCount = ch.count;
      // ペイロードは voxel 中心座標 (surface offset は render 側で後付け)。
      // _modeFireVoxel で `cx = (b.ix + 0.5) * VOXEL` と書いているので、逆算は
      //   ix = round(data.x / VOXEL - 0.5)
      // これで overwrite fade-out が instanceMeta.ix と確実に一致する。
      const vIx = Math.round(data.x / MODE_VOXEL - 0.5);
      const vIy = Math.round(data.y / MODE_VOXEL - 0.5);
      const vIz = Math.round(data.z / MODE_VOXEL - 0.5);
      const r = Math.max(0.01, Math.min(0.5, data.r || MODE_VOXEL * 0.5));
      const n = rule.perVoxel;
      _modeOrientQuat(data.nx || 0, data.ny || 1, data.nz || 0, _modeTmpQ);
      const nrm = _modeTmpV1.set(data.nx || 0, data.ny || 1, data.nz || 0);
      if (nrm.lengthSq() < 1e-6) nrm.set(0, 1, 0);
      nrm.normalize();
      const t1 = _modeTmpV2.set(1, 0, 0);
      if (Math.abs(nrm.dot(t1)) > 0.9) t1.set(0, 0, 1);
      t1.sub(nrm.clone().multiplyScalar(nrm.dot(t1))).normalize();
      const t2 = new THREE.Vector3().crossVectors(nrm, t1).normalize();
      const [sMin, sMax] = rule.scaleJitter;
      for (let i = 0; i < n; i++) {
        if (ch.count >= rule.maxPerChunk) break;
        const rr = Math.sqrt(Math.random()) * r;
        const th = Math.random() * Math.PI * 2;
        const dx = Math.cos(th) * rr, dy = Math.sin(th) * rr;
        // 配置オフセット: 法線方向に (半ボクセル + 1mm) ずらすことで、ボクセル中心が
        // 面の反対側に落ちた時でも必ずサーフェスの表側 (+normal 側) に配置される。
        // (例: 床 Y=0 でヒット Y が ±1e-9 の精度誤差により voxel iy が 0 / -1 に揺れても
        //  面の上に水面タイルを置ける)
        const surfOff = rule.orientUpWithNormal ? (MODE_VOXEL * 0.5 + 0.001) : 0;
        const px = data.x + t1.x * dx + t2.x * dy + nrm.x * surfOff;
        const py = data.y + t1.y * dx + t2.y * dy + nrm.y * surfOff;
        const pz = data.z + t1.z * dx + t2.z * dy + nrm.z * surfOff;
        _modeChunkDummy.position.set(px, py, pz);
        if (rule.orientUpWithNormal) {
          _modeChunkDummy.quaternion.copy(_modeTmpQ);
          _modeChunkDummy.rotateY(Math.random() * Math.PI);
        } else {
          _modeChunkDummy.quaternion.identity();
        }
        const sTarget = sMin + Math.random() * (sMax - sMin);
        // 改善案B: scale は常に target 固定で設定 (CPU 側で縮小しない)。shader が時刻ベースで fade。
        _modeChunkDummy.scale.setScalar(sTarget);
        _modeChunkDummy.updateMatrix();
        ch.mesh.setMatrixAt(ch.count, _modeChunkDummy.matrix);
        // 改善案B: per-instance 時刻属性を書込
        //   - initialScaleFactor=0.0 (= fade-in 経由) → aSpawnTime = 現在時刻
        //   - initialScaleFactor=1.0 (= 即時表示: history replay) → aSpawnTime = 遠い過去 (= 既に fade 完了済み扱い)
        if (ch._aSpawn && ch._aFade) {
          const nowSec = _modeTimeUniform.value;
          ch._aSpawn.array[ch.count] = (initialScaleFactor >= 1.0) ? (nowSec - 1000.0) : nowSec;
          ch._aFade.array[ch.count]  = -1;   // fade-out 未発火
          ch._aSpawn.needsUpdate = true;
          ch._aFade.needsUpdate  = true;
        }
        const posClone  = _modeChunkDummy.position.clone();
        const quatClone = _modeChunkDummy.quaternion.clone();
        // 全 instance にメタ記録 (overwrite fade-out で検索に使う)
        ch.instanceMeta[ch.count] = {
          ix: vIx, iy: vIy, iz: vIz,
          pos: posClone, quat: quatClone, scaleTarget: sTarget,
          fadingOut: false,
        };
        if (collected) {
          collected.push({
            chunk: ch,
            idx: ch.count,
            pos: posClone,
            quat: quatClone,
            scaleTarget: sTarget,
          });
        }
        ch.count++;
      }
      // LOD 中のチャンクに追加された場合は間引き count を保つ (次 cull tick で正確化)
      ch.mesh.count = ch.lodActive
        ? Math.floor(ch.count * MODE_FAR_LOD_RATIO)
        : ch.count;
      ch.mesh.instanceMatrix.needsUpdate = true;
      return ch.count > startCount;
    }

    function _clearAllModeSpawn() {
      for (const ch of _modeChunks.values()) {
        ch.count = 0;
        ch.mesh.count = 0;
        ch.instanceMeta.length = 0;
        ch.mesh.instanceMatrix.needsUpdate = true;
        // 改善案B: fade 属性もリセット (全 instance を "未スポーン" に戻す)
        if (ch._aSpawn && ch._aFade) {
          ch._aSpawn.array.fill(-1);
          ch._aFade.array.fill(-1);
          ch._aSpawn.needsUpdate = true;
          ch._aFade.needsUpdate  = true;
        }
      }
      _modeVoxels.clear();
      _modePendingLocal.length = 0;
      _modeAnimEntries.length = 0;
    }

    // ============ 発生アニメーション ============
    //   遅延 MODE_SPAWN_DELAY_MS 後に allocate、以降 MODE_SPAWN_FADE_MS でスケール 0→1 補間
    //   戻り値: スケジュール成功 (true) / 不正データ (false)
    function _renderModeSpawnAt(data) {
      if (!data || !data.mode) return false;
      if (!MODE_RULES[data.mode]) return false;
      const now = performance.now();
      _modeAnimEntries.push({
        data,
        appearAt: now + MODE_SPAWN_DELAY_MS,
        fadeEnd:  now + MODE_SPAWN_DELAY_MS + MODE_SPAWN_FADE_MS,
        blades: null,
        done: false,
        retryCount: 0,
      });
      return true;
    }

    // ============ Overwrite fade-out ============
    //   改善案B: shader 側で aFadeOutTime 読取 → 1 秒で alpha/scale 0 補間。CPU は属性書込のみ。
    function _tryFadeOutModeAt(mode, ix, iy, iz) {
      if (!MODE_RULES[mode]) return;
      const wx = (ix + 0.5) * MODE_VOXEL;
      const wy = (iy + 0.5) * MODE_VOXEL;
      const wz = (iz + 0.5) * MODE_VOXEL;
      const cx = Math.floor(wx / MODE_CHUNK_SIZE);
      const cy = Math.floor(wy / MODE_CHUNK_SIZE);
      const cz = Math.floor(wz / MODE_CHUNK_SIZE);
      const ch = _modeChunks.get(_chunkKey(mode, cx, cy, cz));
      if (!ch) return;
      if (!ch._aFade) return;
      const nowSec = _modeTimeUniform.value;
      let hits = 0;
      for (let i = 0; i < ch.instanceMeta.length; i++) {
        const m = ch.instanceMeta[i];
        if (!m) continue;
        if (m.fadingOut) continue;
        if (m.ix === ix && m.iy === iy && m.iz === iz) {
          m.fadingOut = true;
          ch._aFade.array[i] = nowSec;   // shader が u_modeTime と比較して scale 0 に向かう
          hits++;
        }
      }
      if (hits > 0) {
        ch._aFade.needsUpdate = true;
      }
    }

    function _modeAnimTick() {
      if (_modeAnimEntries.length === 0) return;
      // 改善案B: entry は "allocate scheduler" のみに縮退。
      //   - delay 経過後に _allocateAnimatedBlades で一度 instance を確保 (aSpawnTime 書込済)
      //   - allocate 以降は shader が fade を担うため CPU 側 per-frame 書換なし
      //   - entry は fadeEnd 時刻で done 扱いにして配列から除去
      const now = performance.now();
      let hasDone = false;
      for (let i = 0; i < _modeAnimEntries.length; i++) {
        const e = _modeAnimEntries[i];
        if (e.done) { hasDone = true; continue; }
        if (now < e.appearAt) continue;
        // allocate (chunk cap 失敗時は retry)。fade-out entry は改善案Bで廃止したので data 必須
        if (!e.blades) {
          const list = [];
          const ok = _allocateAnimatedBlades(e.data, list);
          if (!ok || list.length === 0) {
            e.retryCount++;
            if (e.retryCount > MODE_FIRE_RETRY_LIMIT) {
              _modeDbgDropped++;
              e.done = true;
              hasDone = true;
            }
            continue;
          }
          e.blades = list;
        }
        // fadeEnd 到達で done 扱い (shader 側は u_modeTime で既に fade 完了)
        if (now >= e.fadeEnd) { e.done = true; hasDone = true; }
      }
      // Cleanup: 済みエントリ除去
      if (hasDone) {
        let w = 0;
        for (let i = 0; i < _modeAnimEntries.length; i++) {
          if (!_modeAnimEntries[i].done) _modeAnimEntries[w++] = _modeAnimEntries[i];
        }
        _modeAnimEntries.length = w;
      }
    }

    // sprayer 自身用: 1 ボクセル発火 (スケジュールのみ、実描画は anim tick 側で 2s 後に allocate)
    function _modeFireVoxel(b) {
      if (b.spawned) return;
      const cx = (b.ix + 0.5) * MODE_VOXEL;
      const cy = (b.iy + 0.5) * MODE_VOXEL;
      const cz = (b.iz + 0.5) * MODE_VOXEL;
      const nlen = Math.hypot(b.nSumX, b.nSumY, b.nSumZ) || 1;
      const nx = b.nSumX / nlen, ny = b.nSumY / nlen, nz = b.nSumZ / nlen;
      const payload = {
        mode: b.mode,
        x: +cx.toFixed(4), y: +cy.toFixed(4), z: +cz.toFixed(4),
        nx: +nx.toFixed(4), ny: +ny.toFixed(4), nz: +nz.toFixed(4),
        r: +(MODE_VOXEL * 0.5).toFixed(4),
      };
      // スケジュールしてフェード付き描画 (chunk cap リトライは anim tick 側で処理)
      _renderModeSpawnAt(payload);
      b.spawned = true;
      // 分散生成: 各クライアントが独立に _pushPaintHit を走らせるので emit 不要
      //   (sprayer のローカル描画と、他端末の独自生成が spray2 の world 情報から同期)
    }
    function _modeEnqueueBurst(root) {
      let n = 0;
      for (const b of _modeVoxels.values()) {
        if (b.mode !== root.mode) continue;
        if (_modeFind(b) !== root) continue;
        if (b.spawned) continue;
        _modePendingLocal.push(b);
        n++;
      }
      log('[mode] gate open: ' + root.mode + ' (voxels=' + root.size + ', burst=' + n + ')', 'ok');
    }
    function _modeBurstTick() {
      if (_modePendingLocal.length === 0) return;
      const take = Math.min(MODE_OPEN_BURST_PER_TICK, _modePendingLocal.length);
      for (let i = 0; i < take; i++) {
        const b = _modePendingLocal.shift();
        if (!b || b.spawned) continue;
        _modeFireVoxel(b);
      }
    }
    function _modeOccupyVoxel(mode, ix, iy, iz, nx, ny, nz) {
      const key = mode + '|' + ix + ',' + iy + ',' + iz;
      let bucket = _modeVoxels.get(key);
      if (!bucket) {
        bucket = {
          mode, ix, iy, iz,
          pts: 0,
          parent: null, rank: 0, size: 1,
          gateOpen: false, spawned: false,
          nSumX: 0, nSumY: 0, nSumZ: 0, nCount: 0,
        };
        bucket.parent = bucket;
        _modeVoxels.set(key, bucket);
      }
      bucket.pts++;
      bucket.nSumX += nx; bucket.nSumY += ny; bucket.nSumZ += nz;
      bucket.nCount++;
      if (bucket.pts < MODE_VOXEL_MIN_POINTS) return null;
      // 26 近傍マージ (同一モードのみ)
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        if (!dx && !dy && !dz) continue;
        const nk = mode + '|' + (ix + dx) + ',' + (iy + dy) + ',' + (iz + dz);
        const nb = _modeVoxels.get(nk);
        if (!nb) continue;
        if (nb.pts < MODE_VOXEL_MIN_POINTS) continue;
        _modeUnion(bucket, nb);
      }
      return bucket;
    }

    // sprayer のヒット → 色から mode 解決 → tangent disk で各ボクセルを占有化
    const _tmpT1 = new THREE.Vector3();
    const _tmpT2 = new THREE.Vector3();
    const _tmpNrm = new THREE.Vector3();
    function _pushPaintHit(worldPt, normal, worldR, colorHex, explicitRole) {
      if (!worldPt || !normal || !colorHex) return;
      // 旧 効果1 ゲートは撤廃 (モード派生オブジェクト発生機能を恒常 ON 化)
      //   マスターパネルの効果1 トグルは残置するが、本関数の挙動には影響しない。
      // ロール判定: 明示 role があればそれを優先、無ければ色から逆引き (後方互換)
      const mode = (explicitRole && MODE_RULES[explicitRole])
        ? explicitRole
        : _modeByColor.get(colorHex.toLowerCase());
      if (!mode || !MODE_SPRAY_ACTIVE.has(mode)) return;
      const r = Math.min(MODE_HIT_FILL_MAX_R, Math.max(MODE_VOXEL, worldR || MODE_VOXEL));
      _tmpNrm.set(normal.x, normal.y, normal.z);
      if (_tmpNrm.lengthSq() < 1e-6) _tmpNrm.set(0, 1, 0);
      _tmpNrm.normalize();
      _tmpT1.set(1, 0, 0);
      if (Math.abs(_tmpNrm.dot(_tmpT1)) > 0.9) _tmpT1.set(0, 0, 1);
      _tmpT1.sub(_tmpNrm.clone().multiplyScalar(_tmpNrm.dot(_tmpT1))).normalize();
      _tmpT2.copy(_tmpNrm).cross(_tmpT1).normalize();
      const openRoots = new Set();
      const touchedBuckets = [];
      const step = MODE_VOXEL;
      const rr = r * r;
      for (let a = -r; a <= r + 1e-6; a += step) {
        for (let b = -r; b <= r + 1e-6; b += step) {
          if (a * a + b * b > rr) continue;
          const px = worldPt.x + _tmpT1.x * a + _tmpT2.x * b;
          const py = worldPt.y + _tmpT1.y * a + _tmpT2.y * b;
          const pz = worldPt.z + _tmpT1.z * a + _tmpT2.z * b;
          const ix = Math.floor(px / MODE_VOXEL);
          const iy = Math.floor(py / MODE_VOXEL);
          const iz = Math.floor(pz / MODE_VOXEL);
          const bucket = _modeOccupyVoxel(mode, ix, iy, iz, _tmpNrm.x, _tmpNrm.y, _tmpNrm.z);
          if (bucket) {
            touchedBuckets.push(bucket);
            // 塗り替え: 同じ voxel に属する他モードの instance をフェードアウト
            // 分散生成: 各クライアントが独立に _pushPaintHit を走らせるので emit 不要
            for (const otherMode of Object.keys(MODE_RULES)) {
              if (otherMode === mode) continue;
              _tryFadeOutModeAt(otherMode, ix, iy, iz);
            }
          }
        }
      }
      for (const bucket of touchedBuckets) {
        const root = _modeFind(bucket);
        if (!root.gateOpen) {
          if (root.size >= MODE_OPEN_VOXELS && !openRoots.has(root)) {
            root.gateOpen = true;
            openRoots.add(root);
            _modeEnqueueBurst(root);
          }
          continue;
        }
        _modeFireVoxel(bucket);
      }
    }
    // mode spawn の chunk cap 到達で諦めた本数カウンタ (ログ廃止後も内部計測だけ保持)
    let _modeDbgDropped = 0;
    // tick から呼ばれる (updaters 経由)。_spraySelf.pressStartT > 0 の間動く。
    function _sprayTick() {
      if (!_spraySelf.pressStartT) return;
      const now = performance.now();
      const held = now - _spraySelf.pressStartT;
      if (held < SPRAY_HOLD_MS) return;
      if (!_spraySelf.armed) {
        _spraySelf.armed = true;
        log('spray armed (4s hold)', 'ok');
      }
      // 送信スロットル
      if (now - _spraySelf.lastEmitT < 1000 / SPRAY_EMIT_HZ) return;
      _spraySelf.lastEmitT = now;
      // カメラ前方レイで paintable 対象にヒット → UV 取得 → 塗る + emit
      camera.getWorldPosition(_sprayOrigin);
      camera.getWorldDirection(_sprayDir);
      _sprayRay.set(_sprayOrigin, _sprayDir);
      const hits = _sprayRay.intersectObjects(_sprayables, false);
      // paintRT を持つ最初のヒットを採用 (非 paintable は skip)
      let hit = null;
      for (const h of hits) {
        if (h && h.uv && h.object && h.object.userData && h.object.userData.paintRT) {
          hit = h;
          break;
        }
      }
      if (!hit) return;
      const uv = hit.uv;
      const target = hit.object;
      const tgtName = (target && target.name) || '';
      const rt = target.userData.paintRT;
      const colorHex = (state.myColor || '#ffffff').replace('#', '');
      // 世界半径 → この面の worldSpan で UV 半径に変換
      const worldR = Math.min(hit.distance * Math.tan(SPRAY_HALF_ANGLE), SPRAY_MAX_WORLD_R);
      const worldSpan = (target.userData.worldSpanM) || 1.0;
      const uvR = Math.max(SPRAY_MIN_UV_R, worldR / worldSpan);
      const seed = (Date.now() & 0xFFFFF);
      // 案 X: camera + 効果2 中はローカル RT 書込みを skip (送信は継続)
      if (!_isCameraUIMode()) {
        _applyPaintTo(rt, uv.x, uv.y, uvR, '#' + colorHex, seed);
      }
      // 面法線 world 変換 (ペイロードに乗せる + ローカルの mode spawn にも渡す)
      let wnx = 0, wny = 1, wnz = 0;
      if (hit.face && hit.face.normal && target) {
        const nLocal = hit.face.normal.clone();
        nLocal.transformDirection(target.matrixWorld);
        wnx = nLocal.x; wny = nLocal.y; wnz = nLocal.z;
      }
      // 送信: 731c679 の即時 emit パターンを復元 (バッチ化を廃止)。
      //       mode spawn 分散生成用に world 座標 (wx,wy,wz) + 法線 (nx,ny,nz) + world radius (wr) を同梱。
      if (socket && socket.connected) {
        socket.emit('spray2', {
          tgt: tgtName,
          u: +uv.x.toFixed(3),
          v: +uv.y.toFixed(3),
          c: colorHex,
          r: +uvR.toFixed(3),
          s: seed,
          wx: +hit.point.x.toFixed(3), wy: +hit.point.y.toFixed(3), wz: +hit.point.z.toFixed(3),
          nx: +wnx.toFixed(3), ny: +wny.toFixed(3), nz: +wnz.toFixed(3),
          wr: +worldR.toFixed(3),
          // ペイントロール (per-camera): 受信側は role を優先し、無い場合は色から逆引き
          role: state.myRole || null,
        });
      }
      // sprayer 側ローカルの mode spawn (他クライアントは spray2Batch 受信後に自分で発火)
      //   案 X: camera + 効果2 中は自身の mode spawn 処理も skip (観測不要、CPU 削減)
      if (!_isCameraUIMode()) {
        _pushPaintHit(hit.point, { x: wnx, y: wny, z: wnz }, worldR, colorHex, state.myRole || null);
      }
    }

    // selectables: raycast 対象。movable cube + 建物 hit mesh を含める。
    const selectables = [...movableCubes, ..._buildingHitMeshes];
    let selectedObject = null;
    // Box 表示 (observer avatar の box オブジェクト + 格子 + 選択ハイライト) の ON/OFF フラグ。
    //   ・false: box.visible = false + avatar 選択枠 (apex/base edges) も強制非表示
    //   ・true : box.visible = true + 選択枠は選択状態に応じて表示
    //   ・light オブジェクトの選択枠 (__isAvatarEdge を持たない) は影響を受けない
    //   ・入室時は OFF にして、必要に応じて obs-box-toggle で手動 ON する運用。
    let boxVisibilityEnabled = false;

    // ============================================================
    // シーンオブジェクト (master が右クリックメニューで生成する光源等)
    //   sceneLightObjects: id → { obj, sphere, light, config, tags, edgesLine }
    //   ・sphere : 選択可能な 2cm 透明球体 (marker)、selectables に登録
    //   ・light  : タグに 'light' があれば AmbientLight を scene に配置 (position は無関係)
    //   ・edges  : 選択時のオレンジ枠 (isLineSegments 子として sphere に付ける)
    // ============================================================
    const sceneLightObjects = new Map();
    function makeSceneObject(o) {
      // o: { id, type, tags, x, y, z, config: { intensity } }
      const id = o.id;
      const tags = (o.tags || []).slice();
      const cfg = Object.assign({ intensity: 0.5 }, o.config || {});
      const grp = new THREE.Group();
      grp.name = 'scene-' + id;
      grp.position.set(o.x || 0, o.y || 0, o.z || 0);
      // 直径 2cm = 半径 0.01m、透明 (opacity 0.15 で微かに視認可能)
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(0.01, 20, 12),
        new THREE.MeshBasicMaterial({
          color: 0xffffff, transparent: true, opacity: 0.15,
          depthWrite: false, fog: false,
        })
      );
      sphere.name = 'light-' + id;
      sphere.userData.sceneObjectId = id;
      sphere.userData.tags = tags.slice();
      grp.add(sphere);
      // オレンジ選択枠: isLineSegments 子として付けると selectObject が可視/不可視を toggle する。
      //   ・sphere 本体 (2cm) は小さいので、球ラップと大円リング (直径 6cm) の両方を用意し
      //     近距離/遠距離のどちらでも明確に見えるようにする。
      //   ・depthTest:false + renderOrder:999 で他オブジェクトの手前に常に描画。
      const orangeMat = new THREE.LineBasicMaterial({
        color: 0xff8c00, transparent: true, opacity: 1.0,
        depthTest: false, fog: false, linewidth: 2,
      });
      // 内側の wireframe ラップ (球体本体を包む)
      const edges = new THREE.LineSegments(
        new THREE.WireframeGeometry(new THREE.SphereGeometry(0.013, 12, 8)),
        orangeMat
      );
      edges.renderOrder = 999;
      edges.visible = false;
      sphere.add(edges);
      // 大きめの選択オーラ (3 本の大円: XY / XZ / YZ)、半径 3cm
      const RING_R = 0.03;
      const RING_SEG = 64;
      function makeRing(planeNormal) {
        const pts = [];
        for (let i = 0; i < RING_SEG; i++) {
          const a0 = (i     / RING_SEG) * Math.PI * 2;
          const a1 = ((i+1) / RING_SEG) * Math.PI * 2;
          let p0, p1;
          if (planeNormal === 'z') {           // XY 平面
            p0 = [Math.cos(a0)*RING_R, Math.sin(a0)*RING_R, 0];
            p1 = [Math.cos(a1)*RING_R, Math.sin(a1)*RING_R, 0];
          } else if (planeNormal === 'y') {    // XZ 平面
            p0 = [Math.cos(a0)*RING_R, 0, Math.sin(a0)*RING_R];
            p1 = [Math.cos(a1)*RING_R, 0, Math.sin(a1)*RING_R];
          } else {                              // YZ 平面
            p0 = [0, Math.cos(a0)*RING_R, Math.sin(a0)*RING_R];
            p1 = [0, Math.cos(a1)*RING_R, Math.sin(a1)*RING_R];
          }
          pts.push(...p0, ...p1);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        return new THREE.LineSegments(g, orangeMat);
      }
      const ringXY = makeRing('z');
      const ringXZ = makeRing('y');
      const ringYZ = makeRing('x');
      [ringXY, ringXZ, ringYZ].forEach((r) => {
        r.renderOrder = 999;
        r.visible = false;
        sphere.add(r);
      });
      // PointLight (light タグ付きの時のみ、オブジェクト位置から放射する光源)
      //   ・grp の子として付けるので grp.position の移動に追従
      //   ・distance=20m (床全体をカバー)、decay=1 (線形減衰、扱いやすい)
      let light = null;
      if (tags.indexOf('light') >= 0) {
        light = new THREE.PointLight(0xffffff, cfg.intensity, 20, 1);
        light.position.set(0, 0, 0); // grp のローカル原点 = sphere と同位置
        grp.add(light);
      }
      // master は常時 border を表示 (light オブジェクトの位置を常に把握できるように)
      //   ・edges + 3 リングを visible=true にし、__alwaysVisible フラグ付けで
      //     selectObject の deselect 時にも非表示にならないようマーク。
      if (ROLE === 'master' && tags.indexOf('light') >= 0) {
        [edges, ringXY, ringXZ, ringYZ].forEach((ls) => {
          ls.visible = true;
          ls.userData.__alwaysVisible = true;
        });
      }
      scene.add(grp);
      selectables.push(sphere);
      const rec = { id, tags, config: cfg, grp, sphere, light };
      sceneLightObjects.set(id, rec);
      return rec;
    }
    function updateSceneObjectConfig(id, config) {
      const rec = sceneLightObjects.get(id);
      if (!rec) return;
      if (config && typeof config.intensity === 'number') {
        rec.config.intensity = Math.max(0, Math.min(1, config.intensity));
        if (rec.light) rec.light.intensity = rec.config.intensity;
      }
    }
    function removeSceneObject(id) {
      const rec = sceneLightObjects.get(id);
      if (!rec) return;
      const idx = selectables.indexOf(rec.sphere);
      if (idx >= 0) selectables.splice(idx, 1);
      if (selectedObject === rec.sphere) selectObject(null);
      if (rec.light) scene.remove(rec.light);
      scene.remove(rec.grp);
      sceneLightObjects.delete(id);
    }
    const CUBE_STEP = 1.0;
    const CUBE_HALF = 0.5;   // 1m キューブ半分 = 床上面までの距離
    // ドラッグ移動感度 (px / 1m)。master が変更 → server 経由で全クライアントへ配信される
    let moveSensitivity = 10;
    // ===== Master 専用: TransformControls (移動ギズモ + 回転リング) =====
    //   選択オブジェクトに translate + rotate の 2 ギズモを装着する。
    //   drag 終了時に対応する socket イベント (controlPose / sceneObjectPose) で全クライアント反映。
    let _tcTranslate = null;
    let _tcRotate    = null;
    window.__tcDragging = false;
    function _getTransformTarget(obj) {
      if (!obj) return null;
      const u = obj.userData || {};
      if ((u.selectType === 'apex' || u.selectType === 'base') && u.avatarId) {
        const av = avatars.get(u.avatarId);
        return av && av.grp;
      }
      if (u.sceneObjectId) {
        const rec = sceneLightObjects.get(u.sceneObjectId);
        return rec && rec.grp;
      }
      return obj;
    }
    function _emitSelectedPose() {
      if (!selectedObject) return;
      const target = _getTransformTarget(selectedObject);
      if (!target) return;
      const u = selectedObject.userData || {};
      if ((u.selectType === 'apex' || u.selectType === 'base') && u.avatarId) {
        if (socket && socket.connected) {
          const p = target.position; const q = target.quaternion;
          socket.emit('controlPose', {
            targetId: u.avatarId,
            x: p.x, y: p.y, z: p.z,
            qx: q.x, qy: q.y, qz: q.z, qw: q.w,
          });
        }
      } else if (u.sceneObjectId) {
        if (socket && socket.connected) {
          const p = target.position;
          socket.emit('sceneObjectPose', { id: u.sceneObjectId, x: p.x, y: p.y, z: p.z });
        }
      }
    }
    function _initMasterGizmos() {
      if (ROLE !== 'master') return;
      if (_tcTranslate) return;
      if (typeof THREE.TransformControls !== 'function') {
        log('TransformControls 未ロード — ギズモ無効', 'err');
        return;
      }
      _tcTranslate = new THREE.TransformControls(camera, renderer.domElement);
      _tcTranslate.setMode('translate');
      _tcTranslate.setSize(0.8);
      _tcTranslate.setSpace('world');
      scene.add(_tcTranslate);
      _tcRotate = new THREE.TransformControls(camera, renderer.domElement);
      _tcRotate.setMode('rotate');
      _tcRotate.setSize(1.1);
      _tcRotate.setSpace('local');
      scene.add(_tcRotate);
      // 感度を 1/3 に抑制: ドラッグ開始時の pos/quat を保存し、
      //   objectChange で TC が設定した "期待値" から 1/3 の変化だけ採用
      const GIZMO_GAIN = 1 / 3;
      let _tDragStart = null;   // translate 開始時の position
      let _rDragStart = null;   // rotate 開始時の quaternion
      _tcTranslate.addEventListener('dragging-changed', (e) => {
        window.__tcDragging = !!e.value;
        _tDragStart = (e.value && _tcTranslate.object) ? _tcTranslate.object.position.clone() : null;
      });
      _tcRotate.addEventListener('dragging-changed', (e) => {
        window.__tcDragging = !!e.value;
        _rDragStart = (e.value && _tcRotate.object) ? _tcRotate.object.quaternion.clone() : null;
      });
      _tcTranslate.addEventListener('objectChange', () => {
        if (_tDragStart && _tcTranslate.object) {
          // 現在 TC が設定した位置 → start + full_offset
          //   scaled = start + full_offset * GAIN
          const obj = _tcTranslate.object;
          const _delta = obj.position.clone().sub(_tDragStart);
          obj.position.copy(_tDragStart).addScaledVector(_delta, GIZMO_GAIN);
        }
        _emitSelectedPose();
      });
      _tcRotate.addEventListener('objectChange', () => {
        if (_rDragStart && _tcRotate.object) {
          // 現在 quat (= start * full rotation) に向かって start から GAIN だけ slerp
          const obj = _tcRotate.object;
          const _qFull = obj.quaternion.clone();
          obj.quaternion.copy(_rDragStart).slerp(_qFull, GIZMO_GAIN);
        }
        _emitSelectedPose();
      });
    }
    function _attachGizmosTo(obj) {
      if (!_tcTranslate) return;
      const target = _getTransformTarget(obj);
      if (target) { _tcTranslate.attach(target); _tcRotate.attach(target); }
      else        { _tcTranslate.detach();      _tcRotate.detach(); }
    }
    window.__initMasterGizmos = _initMasterGizmos;

    function selectObject(obj) {
      if (selectedObject === obj) return;
      // 選択枠は子孫の LineSegments (isLineSegments===true) 全てを対象。
      //   ・apex/base hit は 1 個の LineSegments、light sphere は 4 個
      //   ・traverse で全 descendant を toggle
      function _toggleEdges(target, on) {
        if (!target) return;
        target.traverse((n) => {
          if (!n.isLineSegments) return;
          // __alwaysVisible フラグ (master の light border 等) は選択解除で消さない
          if (n.userData && n.userData.__alwaysVisible) { n.visible = true; return; }
          // Box表示 OFF の間は avatar 選択枠 (__isAvatarEdge) を出さない
          if (n.userData && n.userData.__isAvatarEdge && !boxVisibilityEnabled) {
            n.visible = false; return;
          }
          n.visible = on;
        });
      }
      _toggleEdges(selectedObject, false);
      selectedObject = obj;
      // 建物は選択枠非表示 + ギズモ装着なし (回転・移動操作不可)
      const isBuilding = !!(obj && obj.userData && obj.userData.__isBuilding);
      if (obj) {
        if (!isBuilding) _toggleEdges(obj, true);
        log('select: ' + (obj.name || '(unnamed)'), 'ok');
      } else {
        log('deselect', 'ok');
      }
      // master: TransformControls (建物はスキップ、null を渡して detach)
      if (ROLE === 'master') _attachGizmosTo(isBuilding ? null : obj);
      updateSelectionHint();
    }
    function updateSelectionHint() {
      const el = document.getElementById('obs-sel-info');
      if (el) el.textContent = selectedObject ? selectedObject.name : '--';
      // master 接続確認パネルの建物タグ表示
      const bldgBox = document.getElementById('m-selected-building');
      const bldgTag = document.getElementById('m-selected-building-tag');
      if (bldgBox && bldgTag) {
        const u = selectedObject && selectedObject.userData;
        if (u && u.__isBuilding) {
          bldgTag.textContent = u.buildingTag || selectedObject.name || '(unnamed)';
          bldgBox.style.display = 'block';
        } else {
          bldgBox.style.display = 'none';
          bldgTag.textContent = '';
        }
      }
    }

    // ========================================================
    // 物理シミュレーション (cube1..4 の重力/床反発/摩擦)
    //   ・全ロール共通で tick 毎に更新
    //   ・held=true (掴まれ中) はスキップ (位置は grabber が制御)
    //   ・cube 底面 y = center.y - 0.5 が床 (y=0) に触れる時: 反発 + 摩擦
    //   ・object の外周が field を越えたら弾性壁で戻す
    // ========================================================
    const GRAVITY = 9.81;
    const REST_COEFF = 0.35;   // 床反発
    const CUBE_HALF_Y = 0.5;
    // 空気抵抗係数 (kg/m): 抵抗力 F = k · |v|·v、加速度 = F/m
    //   ・軽い (mass 小) → 抵抗の効きが強く落下ゆっくり (羽のようにフラフラ)
    //   ・重い (mass 大) → 抵抗の効きが弱く落下速い (鉛玉のように直落)
    //   終端速度 v_term = sqrt(g · m / k):
    //     m=0.1: ~4.4 m/s   m=1: ~14 m/s   m=10: ~44 m/s
    const AIR_DRAG = 0.05;
    // 簡易剛体力学パラメータ:
    //   ・CUBE_INERTIA_FACTOR = L²/6 (1m 立方体の慣性モーメント係数)
    //     → 実効 I = mass × 1/6
    //   ・FRICTION_COEFF = Coulomb 摩擦係数 (接触点の tangent 方向の impulse 上限)
    //     ・前回の velocity 減衰 0.90 → 実効 μ ~0.3 相当 → 倍増して μ = 0.6
    //   ・ANGULAR_DAMP = 空気抵抗 (回転)、1 frame 毎
    const CUBE_INERTIA_FACTOR = 1 / 6;
    const FRICTION_COEFF = 0.25;   // 球体や cube が自然に転がる/滑るよう弱めに (旧 0.6)
    const ANGULAR_DAMP = 0.995;
    // 掴み中 (held) の Spring-Damper 係数 (質量比例)
    //   ・k_eff = SPRING_K_PER_KG × mass, d_eff = SPRING_DAMPING_PER_KG × mass
    //   ・加速度 a = (k·(target-pos) - d·v) / m = SPRING_K_PER_KG·x - SPRING_DAMPING_PER_KG·v
    //     → 質量が変わっても追従感・振り感は一定 (ω = sqrt(k/m) = sqrt(SPRING_K_PER_KG) ≈ 5.5 rad/s、周期 ~1.1s)
    //   ・ζ = SPRING_DAMPING_PER_KG / (2·sqrt(SPRING_K_PER_KG)) ≈ 0.55 (弱振動 = ほどよい振り返し)
    const SPRING_K_PER_KG = 120;  // 強化: 選択オブジェクトを手前へ素早く引き寄せられるよう K を増大
    const SPRING_DAMPING_PER_KG = 10;  // ダンピングも増やして振動を抑制 (ζ = 10/(2√120) ≈ 0.46)
    const SPRING_VEL_CAP = 20;    // 速度上限 m/s (発散防止)
    const _phys_lastEmit = new Map();   // name → last emit ms
    function _emitCubePoseThrottled(cube, forceMs) {
      if (!socket || !socket.connected) return;
      // Ownership guard: 自分がオーナーの時のみ emit (未所有 null でも emit しない)
      //   → 初期状態 (ownerId=null、誰も掴んでいない) では一切 emit されず、
      //     複数クライアントが同じ cube の位置を競合送信して往復する問題が消滅。
      //     cubes は決定論的な初期物理 (同じ初期条件 → 同じ settling) でローカル一致。
      if (cube.userData.ownerId !== myId) return;
      const now = performance.now();
      const last = _phys_lastEmit.get(cube.name) || 0;
      const interval = (typeof forceMs === 'number') ? forceMs : 33; // 30Hz
      if (now - last < interval) return;
      _phys_lastEmit.set(cube.name, now);
      socket.emit('objectPose', {
        name: cube.name,
        x: cube.position.x, y: cube.position.y, z: cube.position.z,
        qx: cube.quaternion.x, qy: cube.quaternion.y, qz: cube.quaternion.z, qw: cube.quaternion.w,
      });
    }
    // 剛体力学用の一時変数 (allocation 削減)
    const _phTmpV1 = new THREE.Vector3();
    const _phTmpV2 = new THREE.Vector3();
    const _phTmpMat = new THREE.Matrix4();
    const _phUpY   = new THREE.Vector3(0, 1, 0);
    const _phZero  = new THREE.Vector3(0, 0, 0);
    const _phTmpV3 = new THREE.Vector3();
    const _phTmpV4 = new THREE.Vector3();
    const _phTmpQ  = new THREE.Quaternion();
    const _phNormal = new THREE.Vector3(0, 1, 0);
    // 1m 立方体の 8 頂点 (local coord) と world 回転済みキャッシュ
    const _cubeCorners = [
      new THREE.Vector3(-0.5,-0.5,-0.5), new THREE.Vector3(+0.5,-0.5,-0.5),
      new THREE.Vector3(-0.5,+0.5,-0.5), new THREE.Vector3(+0.5,+0.5,-0.5),
      new THREE.Vector3(-0.5,-0.5,+0.5), new THREE.Vector3(+0.5,-0.5,+0.5),
      new THREE.Vector3(-0.5,+0.5,+0.5), new THREE.Vector3(+0.5,+0.5,+0.5),
    ];
    // 任意寸法 (halfExt) に対応した 8 隅配列を再利用用に書き出す。
    //   cube の userData.halfExt (Vector3) があればその値、無ければ (0.5,0.5,0.5)。
    const _cornerScratch = [];
    for (let i = 0; i < 8; i++) _cornerScratch.push(new THREE.Vector3());
    function _getCornersFor(cube) {
      const he = cube.userData && cube.userData.halfExt;
      const hx = he ? he.x : 0.5;
      const hy = he ? he.y : 0.5;
      const hz = he ? he.z : 0.5;
      _cornerScratch[0].set(-hx,-hy,-hz); _cornerScratch[1].set(+hx,-hy,-hz);
      _cornerScratch[2].set(-hx,+hy,-hz); _cornerScratch[3].set(+hx,+hy,-hz);
      _cornerScratch[4].set(-hx,-hy,+hz); _cornerScratch[5].set(+hx,-hy,+hz);
      _cornerScratch[6].set(-hx,+hy,+hz); _cornerScratch[7].set(+hx,+hy,+hz);
      return _cornerScratch;
    }
    const _rotatedCorners = [];
    for (let i = 0; i < 8; i++) _rotatedCorners.push(new THREE.Vector3());
    const _phCentroid = new THREE.Vector3();

    // 入力 quaternion に最も近い軸整列 (24 cardinal rotations) を見つけて outQuat に書き込む。
    //   立方体の対称性から 24 通りの rotation が同じ外見 (面着地)。
    //   実装簡略化: 現在の rotation 行列から各 face 法線が world ±Y に最も近いペアを選び、
    //   そこから最も近い yaw 90° stepping で spin を snap。
    const _snapM = new THREE.Matrix4();
    const _snapE = new THREE.Euler();
    function _snapToNearestCardinal(curQuat, outQuat) {
      _snapM.makeRotationFromQuaternion(curQuat);
      _snapE.setFromRotationMatrix(_snapM, 'YXZ');
      // Yaw/Pitch/Roll を π/2 単位にスナップ
      const q = Math.PI / 2;
      const snap = (x) => Math.round(x / q) * q;
      _snapE.y = snap(_snapE.y);
      _snapE.x = snap(_snapE.x);
      _snapE.z = snap(_snapE.z);
      outQuat.setFromEuler(_snapE);
    }

    // 微振動抑制 (sleep) 閾値
    //   ・resting-contact の short-circuit で v.y がゼロ化された後、
    //     水平摩擦と角速度減衰で全成分が小さくなった時 sleep へ遷移。
    //   ・閾値は "重力 1 フレーム分の v.y 累積 (~0.16 m/s)" を少し超える値に設定し、
    //     resting 中は毎フレーム法線成分がゼロ化されるので余裕を持って sleep に乗る。
    // 停止閾値を厳しめに (閾値以上の緩やかな減速中に突然 sleep して "ピッタリ停止" するのを防ぐ)
    const SLEEP_LIN2 = 0.003;     // |v|² < 0.003 → |v| < 0.055 m/s
    const SLEEP_ANG2 = 0.003;     // |ω|² < 0.003 → |ω| < 0.055 rad/s
    const SLEEP_HOLD_FRAMES = 45; // 連続安定フレーム数 (~0.75 秒 @60fps)
    function _wakeCube(c) {
      if (c && c.userData) {
        c.userData.sleeping = false;
        c.userData.restFrames = 0;
      }
    }
    function _physicsTick(dt) {
      // 早期 return: 全 cube が sleep かつ held/pinned でもない時は for ループ全スキップ
      let _anyAwake = false;
      for (const c of movableCubes) {
        const o = c.userData;
        if (o.held || (o.__isCanvasBox && !o.pinned) || !o.sleeping || (o.ownerId === myId && !o.sleeping)) {
          _anyAwake = true;
          break;
        }
        if (!o.sleeping) { _anyAwake = true; break; }
      }
      if (!_anyAwake) return;
      for (const c of movableCubes) {
        // Ownership チェック: 他クライアントが所有している cube の物理はスキップ
        //   (受信した位置を描画するだけ、ローカルシミュレーションしない → 競合消失)
        const owner = c.userData.ownerId;
        if (owner && owner !== myId) continue;
        // canvasBox が Base にピン留めされている間は物理をスキップ
        //   (位置は _canvasBoxFollowTick 側で avatar の base world transform に追従)
        if (c.userData.__isCanvasBox && c.userData.pinned) continue;
        const v  = c.userData.vel;
        const av = c.userData.angVel;
        const mass = c.userData.mass || 1.0;
        const _he = c.userData.halfExt;
        const _hx = _he ? _he.x : CUBE_HALF_Y;
        const _hz = _he ? _he.z : CUBE_HALF_Y;
        // held: Spring-Damper で targetPos へ引っ張る (アームの先端 → バネ紐 → 物体)
        //   ・v += ((k·x - d·v) / m) · dt、ただし k/m と d/m は定数化
        //   ・gravity は加え続ける (紐で吊るされてわずかに垂れる)
        //   ・float しないよう速度上限クランプ
        //   ・床衝突は held でも実行 (下にぶつかればゴリゴリこする)
        if (c.userData.held) {
          const t = c.userData.targetPos;
          if (t) {
            // 直結 Spring-Damper (K=45): targetPos へ加速度 (k·x - d·v) / m
            _phTmpV1.copy(t).sub(c.position).multiplyScalar(SPRING_K_PER_KG);  // k/m · x
            _phTmpV2.copy(v).multiplyScalar(-SPRING_DAMPING_PER_KG);           // -d/m · v
            _phTmpV1.add(_phTmpV2);                                            // 加速度 (m/s²)
            v.addScaledVector(_phTmpV1, dt);
          }
          v.y -= GRAVITY * dt;
          // 発散防止: 速度上限
          if (v.length() > SPRING_VEL_CAP) v.setLength(SPRING_VEL_CAP);
          c.position.addScaledVector(v, dt);
          _resolveFloorContactRigid(c, dt);
          // 壁反発 (halfExt 対応)
          if (c.position.x >  FIELD_HALF - _hx) { c.position.x =  FIELD_HALF - _hx; v.x = -v.x * 0.5; }
          if (c.position.x < -FIELD_HALF + _hx) { c.position.x = -FIELD_HALF + _hx; v.x = -v.x * 0.5; }
          if (c.position.z >  FIELD_HALF - _hz) { c.position.z =  FIELD_HALF - _hz; v.z = -v.z * 0.5; }
          if (c.position.z < -FIELD_HALF + _hz) { c.position.z = -FIELD_HALF + _hz; v.z = -v.z * 0.5; }
          continue;
        }
        if (c.userData.sleeping) continue;   // sleep 中は tick 全スキップ
        // 重力
        v.y -= GRAVITY * dt;
        // 空気抵抗 (質量が大きいほど効きが弱い)
        const sp = v.length();
        if (sp > 0.01) {
          const dragMag = AIR_DRAG * sp * sp / mass;
          _phTmpV1.copy(v).normalize().multiplyScalar(-dragMag * dt);
          v.add(_phTmpV1);
        }
        // 位置更新
        c.position.addScaledVector(v, dt);
        // 回転更新 (quaternion integration、world 軸基準角速度)
        if (av.lengthSq() > 1e-6) {
          const angSp = av.length();
          _phTmpV1.copy(av).divideScalar(angSp);
          _phTmpQ.setFromAxisAngle(_phTmpV1, angSp * dt);
          c.quaternion.premultiply(_phTmpQ).normalize();
          av.multiplyScalar(ANGULAR_DAMP);   // 空気抵抗
        }
        // 床接地 (簡易剛体: 最下頂点検出 + 法線反力 + Coulomb 摩擦 + トルク)
        _resolveFloorContactRigid(c, dt);
        // 場所範囲: FIELD_HALF 壁で反発 (halfExt 対応、center ベース簡易)
        if (c.position.x >  FIELD_HALF - _hx) { c.position.x =  FIELD_HALF - _hx; v.x = -v.x * 0.5; }
        if (c.position.x < -FIELD_HALF + _hx) { c.position.x = -FIELD_HALF + _hx; v.x = -v.x * 0.5; }
        if (c.position.z >  FIELD_HALF - _hz) { c.position.z =  FIELD_HALF - _hz; v.z = -v.z * 0.5; }
        if (c.position.z < -FIELD_HALF + _hz) { c.position.z = -FIELD_HALF + _hz; v.z = -v.z * 0.5; }
        // Sleep 判定: ほぼ静止が連続した時 sleep フラグ ON → tick 全スキップ
        if (v.lengthSq() < SLEEP_LIN2 && av.lengthSq() < SLEEP_ANG2) {
          c.userData.restFrames++;
          if (c.userData.restFrames >= SLEEP_HOLD_FRAMES) {
            c.userData.sleeping = true;
            v.set(0, 0, 0);
            av.set(0, 0, 0);
          }
        } else {
          c.userData.restFrames = 0;
        }
      }
      // Box-Box 衝突判定 + 分離
      _resolveCubeCollisions();
      // 動いていれば objectPose emit (throttle 30Hz)
      for (const c of movableCubes) {
        if (c.userData.vel.lengthSq() > 0.0001 || c.userData.angVel.lengthSq() > 1e-4) {
          _emitCubePoseThrottled(c);
        }
      }
    }

    // 床接地 (剛体力学): 回転 cube が床に当たった時、
    //   ・8 頂点の worldY を計算 → min y に近い (0.01m 以内) 頂点全ての centroid を
    //     "有効 pivot" とすることで、面接触=4corners→centroid が面中央 (0,-0.5,0) で安定、
    //     辺接触=2corners→辺中央で一軸トルク→面に倒れる、角接触=1corner→強トルクで倒れる。
    //   ・最下点を 0 まで押し戻し + 法線反力 + Coulomb 摩擦 + 重力 couple トルクを適用
    //   ・θ ≈ 面水平 で angVel ≈ 0 の時は orientation snap で axis-aligned にスナップ
    function _resolveFloorContactRigid(cube, dt) {
      const mass = cube.userData.mass || 1.0;
      const iFactor = (typeof cube.userData.inertiaFactor === 'number')
        ? cube.userData.inertiaFactor : CUBE_INERTIA_FACTOR;
      const I = mass * iFactor;
      const v  = cube.userData.vel;
      const av = cube.userData.angVel;
      const CONTACT_TOL = 0.01;
      // 8 頂点を world 回転適用、キャッシュに保存。最下点 minY を記録。
      //   halfExt (userData) があれば任意サイズ、無ければ 1m 立方体 (default)
      const CORNERS = _getCornersFor(cube);
      let minY = Infinity;
      for (let k = 0; k < 8; k++) {
        _rotatedCorners[k].copy(CORNERS[k]).applyQuaternion(cube.quaternion);
        const worldY = cube.position.y + _rotatedCorners[k].y;
        if (worldY < minY) minY = worldY;
      }
      if (minY >= 0) return;
      // 床突き抜け補正: 最下点が y=0 になるよう center を押し上げ
      cube.position.y -= minY;
      // 接触する頂点 (minY + CONTACT_TOL 以内) の centroid を有効 pivot とする
      _phCentroid.set(0, 0, 0);
      let contactCount = 0;
      for (let k = 0; k < 8; k++) {
        const worldY = cube.position.y + _rotatedCorners[k].y;
        if (worldY <= (0 + CONTACT_TOL)) {
          _phCentroid.add(_rotatedCorners[k]);
          contactCount++;
        }
      }
      if (contactCount === 0) return;
      _phCentroid.divideScalar(contactCount);
      const r = _phCentroid;   // 接触点 - center のオフセット (world 座標)
      // 接触点速度 = v_center + ω × r
      _phTmpV2.copy(av).cross(r);
      _phTmpV3.copy(v).add(_phTmpV2);
      const vn = _phTmpV3.dot(_phNormal);
      if (vn >= 0) return;   // 既に離れる方向
      // ====== 静止接触 short-circuit (微振動抑制 + 角立ち転倒) ======
      //   ・centroid pivot により face 接触では r.x=r.z=0 → couple トルク=0 → 振動なし
      //   ・edge/corner 接触では r.x または r.z ≠ 0 → couple トルクで面着地へ転倒
      if (minY > -0.01 && vn > -0.5) {
        // 法線成分ゼロ化 (重力累積キャンセル)
        _phTmpV2.copy(_phNormal).multiplyScalar(vn);
        v.sub(_phTmpV2);
        // held 中は水平減衰しない (Spring-Damper が target へ引き寄せる動きを殺さない)
        if (!cube.userData.held) v.multiplyScalar(0.80);
        // 重力 couple トルク Δω = (r × F_up) / I · dt
        _phTmpV2.set(0, mass * GRAVITY, 0);
        _phTmpV4.copy(r).cross(_phTmpV2);
        av.addScaledVector(_phTmpV4, dt / I);   // ← dt 掛け忘れを修正 (以前 60× overdrive)
        if (!cube.userData.held) av.multiplyScalar(0.90);
        // ★ Orientation snap: contact が複数 corners (面 or 辺) で角速度ほぼ 0 の時、
        //   最寄の axis-aligned 向きへゆっくり補間 → 傾いた固定を解消
        if (contactCount >= 2 && av.lengthSq() < 0.05) {
          _phTmpQ.copy(cube.quaternion);
          // 最寄 cardinal (XYZ 軸整列) quaternion を探し、slerp で近づける
          _snapToNearestCardinal(cube.quaternion, _phTmpQ);
          cube.quaternion.slerp(_phTmpQ, Math.min(1.0, dt * 6.0));
        }
        return;
      }
      // 法線 impulse
      _phTmpV2.copy(r).cross(_phNormal);        // r × n
      const inertialN = _phTmpV2.dot(_phTmpV2) / I;
      const j = -(1 + REST_COEFF) * vn / (1 / mass + inertialN);
      _phTmpV4.copy(_phNormal).multiplyScalar(j);  // normal impulse
      v.addScaledVector(_phTmpV4, 1 / mass);
      _phTmpV2.copy(r).cross(_phTmpV4);
      av.addScaledVector(_phTmpV2, 1 / I);
      // 摩擦 (tangent 方向、Coulomb)
      //   選択/把持中 (held=true) の cube は摩擦ゼロ: Spring-Damper の目標位置へ滑らかに追従できる
      _phTmpV2.copy(_phNormal).multiplyScalar(vn);
      _phTmpV3.sub(_phTmpV2);                     // v_tangential
      const vtLen = _phTmpV3.length();
      if (vtLen > 0.001 && !cube.userData.held) {
        _phTmpV3.divideScalar(vtLen).negate();     // tangent unit (opposing)
        _phTmpV2.copy(r).cross(_phTmpV3);
        const inertialT = _phTmpV2.dot(_phTmpV2) / I;
        const jtMax = FRICTION_COEFF * j;
        const jtNeeded = vtLen / (1 / mass + inertialT);
        const jt = Math.min(jtMax, jtNeeded);
        _phTmpV4.copy(_phTmpV3).multiplyScalar(jt);
        v.addScaledVector(_phTmpV4, 1 / mass);
        _phTmpV2.copy(r).cross(_phTmpV4);
        av.addScaledVector(_phTmpV2, 1 / I);
      }
      // 微小振動抑制 (静止判定)
      if (v.lengthSq() < 0.001 && av.lengthSq() < 0.01) {
        v.set(0, 0, 0);
        av.set(0, 0, 0);
      }
    }
    // AABB (軸整列) 衝突判定 — cube1..4 は 1×1×1 の立方体で回転なし
    //   ・重なりが 3 軸すべてにある時、最小侵入軸で押し離す
    //   ・両方 free: 半分ずつ押し離し + 速度弾性反射 (係数 0.7)
    //   ・片方 held: held を動かさず、free 側を全量押し離し + 速度反転で跳ね返す
    function _resolveCubeCollisions() {
      for (let i = 0; i < movableCubes.length; i++) {
        for (let j = i + 1; j < movableCubes.length; j++) {
          const a = movableCubes[i], b = movableCubes[j];
          // canvasBox は非立方寸法 (W×H×0.02) のため AABB=1 を仮定した本判定から除外
          //   他の cube とは "すり抜ける" 挙動になるが、床接地と壁反発は _physicsTick で処理される
          if (a.userData.__isCanvasBox || b.userData.__isCanvasBox) continue;
          const dx = b.position.x - a.position.x;
          const dy = b.position.y - a.position.y;
          const dz = b.position.z - a.position.z;
          const ox = 1 - Math.abs(dx);
          const oy = 1 - Math.abs(dy);
          const oz = 1 - Math.abs(dz);
          if (ox <= 0 || oy <= 0 || oz <= 0) continue;
          // 最小侵入軸を選択
          let ax = 'x', min = ox, d = dx;
          if (oy < min) { ax = 'y'; min = oy; d = dy; }
          if (oz < min) { ax = 'z'; min = oz; d = dz; }
          const sign = d >= 0 ? 1 : -1;
          const va = a.userData.vel, vb = b.userData.vel;
          const aHeld = a.userData.held, bHeld = b.userData.held;
          if (aHeld && bHeld) continue;   // 両方保持中は無視
          if (aHeld && !bHeld) {
            b.position[ax] += min * sign;
            vb[ax] = Math.abs(vb[ax]) * sign * 0.5;
            _wakeCube(b);
          } else if (!aHeld && bHeld) {
            a.position[ax] -= min * sign;
            va[ax] = -Math.abs(va[ax]) * sign * 0.5;
            _wakeCube(a);
          } else {
            const half = (min / 2) * sign;
            a.position[ax] -= half;
            b.position[ax] += half;
            // 弾性: 相対速度を反射 (係数 0.7)
            const tmp = va[ax];
            va[ax] = vb[ax] * 0.7;
            vb[ax] = tmp * 0.7;
            _wakeCube(a); _wakeCube(b);
          }
          // ★ 対策 1 + 3: 垂直積み重ね時の摩擦 + 重力累積キャンセル
          //   ・ax === 'y' = 垂直衝突 (積み重ね)
          //   ・top/bottom を dy の符号で判定 (dy > 0 なら b が上)
          //   ・top cube の v.y を 0 寄せ (重力累積で下方向に加速してしまうのを抑制)
          //   ・両 cube の XZ 速度を減衰 (タンジェント摩擦) → 横滑りを防ぐ
          //   ・角速度も減衰
          if (ax === 'y') {
            const STACK_FRICTION = 0.80;
            const STACK_ANG_DAMP = 0.85;
            va.x *= STACK_FRICTION; va.z *= STACK_FRICTION;
            vb.x *= STACK_FRICTION; vb.z *= STACK_FRICTION;
            a.userData.angVel.multiplyScalar(STACK_ANG_DAMP);
            b.userData.angVel.multiplyScalar(STACK_ANG_DAMP);
            // 重力累積キャンセル: top cube の下方向 v.y をゼロに近づける
            //   (床の resting-contact short-circuit と同等の効果を cube-cube で実現)
            if (dy > 0) {
              // b が上 → b の下方向 v.y をキャンセル
              if (vb.y < 0) vb.y = 0;
            } else {
              // a が上 → a の下方向 v.y をキャンセル
              if (va.y < 0) va.y = 0;
            }
          }
        }
      }
    }

    // ========================================================
    // Grab / Release (camera role: スマホでタップして掴む・離す)
    //   ・_heldCube: 現在掴んでいる cube (最大 1 個)
    //   ・held 中は毎フレーム camera.position + forward * GRAB_DIST に位置更新
    //   ・release 時に直前フレームからの Δpos/Δt で初速を計算 (1.4倍で投げる感)
    //   ・emit は throttle 30Hz、release 時は force emit
    // ========================================================
    const GRAB_DIST = 1.5;      // 掴んだ物を保持するデフォルト距離 (m)
    const GRAB_DIST_MIN = 0.5;  // スワイプ調整の下限 (m)
    const GRAB_DIST_MAX = 10;   // スワイプ調整の上限 (m)
    const GRAB_DIST_SENS = 0.015; // スワイプの Δy (px) → 距離 (m) の変換係数
    // 勢いスワイプ投擲の閾値と倍率
    //   ・|swipeVel| (px/s) がこの値を超えたら touchend 時に奥 (camera forward) へ投げる
    //   ・|swipeVel| × SWIPE_THROW_SCALE_M_PER_PX が初速 (m/s)、上限 SPRING_VEL_CAP
    const SWIPE_THROW_THRESHOLD_PX_PER_S = 1200;
    const SWIPE_THROW_SCALE_M_PER_PX = 0.005;
    const RELEASE_BOOST = 1.4;
    let _heldCube = null;
    function grabCube(cube) {
      if (!cube || cube.userData.held) return;
      // canvasBox が pinned (avatar grp の子) 状態なら detach → world transform を保持したまま scene 直下へ
      //   以後は普通の物理オブジェクトとして振る舞う
      if (cube.userData.__isCanvasBox && cube.userData.pinned) {
        const wp = new THREE.Vector3();
        const wq = new THREE.Quaternion();
        const ws = new THREE.Vector3();
        cube.getWorldPosition(wp);
        cube.getWorldQuaternion(wq);
        cube.getWorldScale(ws);
        if (cube.parent) cube.parent.remove(cube);
        cube.position.copy(wp);
        cube.quaternion.copy(wq);
        cube.scale.copy(ws);
        scene.add(cube);
        cube.userData.pinned = false;
        log('canvasBox detach: ' + cube.name, 'ok');
      }
      cube.userData.held = true;
      // Ownership を自分に設定 (他クライアントに emit で伝達 → 二重シミュを防ぐ)
      cube.userData.ownerId = myId;
      cube.userData.vel.set(0, 0, 0);
      cube.userData.angVel.set(0, 0, 0);
      // targetPos を現在位置で seed (grab 瞬間の "引っ張り" を 0 からスタート、テレポ防止)
      if (!cube.userData.targetPos) cube.userData.targetPos = new THREE.Vector3();
      cube.userData.targetPos.copy(cube.position);
      // アーム長 = 掴んだ瞬間のアバターからの距離を保持 (clamp)。以後 _heldTick で
      //   target = camera + forward · grabDist に設定され、cube はこの距離を維持。
      //   camera role は後からスワイプで距離を変更可能 (cubeAdjust 内で grabDist を更新)。
      const d = cube.position.distanceTo(camera.position);
      cube.userData.grabDist = Math.max(GRAB_DIST_MIN, Math.min(GRAB_DIST_MAX, d));
      cube.userData._prevPos  = cube.position.clone();
      cube.userData._prevQuat = cube.quaternion.clone();
      cube.userData._prevTime = performance.now();
      _wakeCube(cube);   // sleep 解除
      _heldCube = cube;
      // Ownership transfer を即時 broadcast (専用イベント cubeOwnership)
      //   他クライアントが受信 → ownerId を自分以外に設定 → 物理+emit 停止
      if (socket && socket.connected) {
        socket.emit('cubeOwnership', { name: cube.name, owner: myId });
      }
      // rope 可視化用に "actively held by me" を全視点同期
      cube.userData.heldBy = myId;
      if (socket && socket.connected) {
        socket.emit('cubeHold', { name: cube.name, heldBy: myId });
      }
      // 掴み後の初回 pose を force emit (遅延なく位置同期)
      _emitCubePoseThrottled(cube, 0);
      log('grab: ' + cube.name + ' dist=' + cube.userData.grabDist.toFixed(2) + 'm', 'ok');
    }
    // quaternion 差分 → 角速度 (Vector3, XYZ 軸周り rad/s) を近似
    function _quatDeltaToAngVel(qFrom, qTo, dt) {
      const qInv = qFrom.clone().invert();
      const qDelta = qTo.clone().multiply(qInv);   // = qTo * qFrom^-1
      // Euler XYZ で近似
      const e = new THREE.Euler().setFromQuaternion(qDelta, 'XYZ');
      return new THREE.Vector3(e.x, e.y, e.z).divideScalar(Math.max(0.001, dt));
    }
    function releaseCube(cube) {
      if (!cube || !cube.userData.held) return;
      const now = performance.now();
      const prevQ = cube.userData._prevQuat;
      const dt = Math.max(0.001, (now - (cube.userData._prevTime || now)) / 1000);
      // vel は Spring-Damper で既に自然な速度が積分されているのでそのまま継続。
      //   釣竿を振って離すような動作で vel が大きければそのまま飛ぶ。
      //   極端値だけクランプ。
      if (cube.userData.vel.length() > SPRING_VEL_CAP) cube.userData.vel.setLength(SPRING_VEL_CAP);
      // angVel は spring 対象外 (quaternion を rigid に camera 追従していたため)。
      //   quaternion delta から計算 → RELEASE_BOOST 倍 (手首フリック)
      if (prevQ) {
        const av = _quatDeltaToAngVel(prevQ, cube.quaternion, dt);
        av.multiplyScalar(RELEASE_BOOST);
        if (av.length() > 15) av.setLength(15);
        cube.userData.angVel.copy(av);
      }
      cube.userData.held = false;
      cube.userData.targetPos = null;    // spring 目標解除
      _wakeCube(cube);
      _heldCube = null;
      // rope の全視点同期: release を broadcast → 全員の heldBy をクリア → rope 消去
      cube.userData.heldBy = null;
      if (socket && socket.connected) {
        socket.emit('cubeHold', { name: cube.name, heldBy: null });
      }
      _emitCubePoseThrottled(cube, 0);
      log('release: ' + cube.name +
          ' vel=' + cube.userData.vel.length().toFixed(2) + 'm/s' +
          ' angVel=' + cube.userData.angVel.length().toFixed(2) + 'rad/s', 'ok');
    }
    function _heldTick(dt) {
      // 旧 camera 専用の "camera 前方へ cube を固定追従" 機能は廃止。
      //   camera (スマホ) も observer/master と同じく _pressCheck 内で
      //   レイヒット点を targetPos に設定する方式に統一。
      //   関数は updaters から呼ばれるため no-op として残置。
      return;
    }
    // space3: 移動機能撤去 (選択のみ)。以下 snapAndClamp/moveSelected/emitObjectPose は
    //   関数定義は残すが呼び出しは削除済み。参照は起きないので事実上デッドコード。
    function snapAndClamp(p) {
      p.x = Math.round(p.x - CUBE_HALF) + CUBE_HALF;
      p.z = Math.round(p.z - CUBE_HALF) + CUBE_HALF;
      p.y = Math.round(p.y - CUBE_HALF) + CUBE_HALF;
      // 床貫通防止: cube 下面 = center.y - CUBE_HALF >= 0 → center.y >= CUBE_HALF
      if (p.y < CUBE_HALF) p.y = CUBE_HALF;
    }
    // 選択中オブジェクトの現在位置をサーバーに送信 (他クライアントで同期される)
    //   スロットル: 直前送信から 40ms 以内は連続送信抑制 (10 回/秒 程度)
    let _lastObjSent = 0;
    function emitObjectPose(obj, force) {
      if (!obj || !socket || !socket.connected) return;
      const now = performance.now();
      if (!force && now - _lastObjSent < 40) return;
      _lastObjSent = now;
      socket.emit('objectPose', {
        name: obj.name,
        x: obj.position.x, y: obj.position.y, z: obj.position.z,
      });
    }
    function moveSelected(dx, dy, dz) {
      if (!selectedObject) return;
      const p = selectedObject.position;
      p.x += dx * CUBE_STEP;
      p.y += dy * CUBE_STEP;
      p.z += dz * CUBE_STEP;
      snapAndClamp(p);
      log('move ' + selectedObject.name + ' → (' + p.x + ',' + p.y + ',' + p.z + ')', 'ok');
      emitObjectPose(selectedObject, true);
    }
    // space3: 移動機能は撤去。Escape で選択解除のみ。
    //   + Enter で全画面化 (親 window フォーカス時の共通挙動、URL プリセット非依存)
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Escape') {
        selectObject(null);
        e.preventDefault();
      }
      // Enter / NumpadEnter で全画面化 (trusted event = 親 window フォーカス時のみ受付)
      if ((e.code === 'Enter' || e.code === 'NumpadEnter') && e.isTrusted && !document.fullscreenElement) {
        try {
          const el = document.documentElement;
          if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
          else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
        } catch (_) {}
      }
    });

    // ========== 他クライアントのアバター管理 ==========
    // avatars: id → { grp, mesh, color, role }
    //   space3: observer ロールのアバターは "視錐台" ワイヤ (apex→base 4 隅 + base 矩形)
    //     ・入室時 (avatar 生成時) の myDisplay.width/height を「描画領域」として参照
    //     ・apex = 頭 (avatar 位置)、base = 視線 forward 方向に FRUSTUM_DEPTH m 先、W×H の矩形
    //     ・他ロール (camera / master) は従来の色付き球体 (直径 15cm)
    //     ・視錐台は color で塗り、fog: false で遠くでも見える
    const FRUSTUM_DEPTH = 0.5;   // apex ↔ 矩形 の距離 (m) — depthOverride/FOV が未指定時のフォールバック
    // self 用 apex 距離 override (FOV 由来): null = computeApexDepth を使用
    let SELF_FRUSTUM_DEPTH = null;
    // 矩形 (W×H) が垂直/水平 FOV に収まる距離を camera.fov から算出
    //   d = min( H/(2 tan(vfov/2)), W/(2 tan(hfov/2)) )
    //   camera 未初期化時は FRUSTUM_DEPTH にフォールバック
    function computeApexDepth(W, H) {
      try {
        const vfov = (camera.fov || 60) * Math.PI / 180;
        const asp  = camera.aspect || (window.innerWidth / Math.max(1, window.innerHeight));
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * asp);
        const dV = H / (2 * Math.tan(vfov / 2));
        const dH = W / (2 * Math.tan(hfov / 2));
        const d = Math.min(dV, dH);
        return (isFinite(d) && d > 0.02) ? d : FRUSTUM_DEPTH;
      } catch (_) {
        return FRUSTUM_DEPTH;
      }
    }
    // 視錐台レイアウト計算 (効果2 で切替):
    //   mode OFF (既定、Canvas-plane モード):
    //     ・base (= Canvas 相当の矩形、物理 W×H) at Z=0 (= avatar 位置)
    //     ・apex at Z=+d (背後、仮想観測点、d = FOV で base を内接させる距離)
    //   mode ON (案 A、実視点モード):
    //     ・apex at Z=0 (= avatar 位置 = 実際の camera.position)
    //     ・base at Z=-D (forward 方向、D m 前方)
    //     ・base サイズは camera.fov と camera.aspect から導出: 2D·tan(hfov/2) × 2D·tan(vfov/2)
    //       → Canvas の縦横比に一致し、実レンダリングの視錐台と apex・形状が揃う
    function _computeFrustumLayout(W, H, depthOverride) {
      // 効果2 が smartphone pointer に再割当されたため、frustum レイアウトは常に default モード (Canvas-plane)
      const modeA = false;
      if (modeA) {
        const vfov = (camera.fov || 60) * Math.PI / 180;
        const asp  = camera.aspect || (window.innerWidth / Math.max(1, window.innerHeight));
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * asp);
        const D = (typeof depthOverride === 'number' && depthOverride > 0)
          ? depthOverride : computeApexDepth(W, H);
        const bhw = D * Math.tan(hfov / 2);
        const bhh = D * Math.tan(vfov / 2);
        return {
          modeA: true,
          apexZ: 0,
          baseZ: -D,
          baseHW: bhw,
          baseHH: bhh,
          baseW: bhw * 2,
          baseH: bhh * 2,
          D,
        };
      }
      const d = (typeof depthOverride === 'number' && depthOverride > 0)
        ? depthOverride : computeApexDepth(W, H);
      return {
        modeA: false,
        apexZ: +d,
        baseZ: 0,
        baseHW: W * 0.5,
        baseHH: H * 0.5,
        baseW: W,
        baseH: H,
        D: d,
      };
    }
    function makeAvatarFrustum(color, W, H, depthOverride) {
      const c = new THREE.Color(color || '#fbbf24');
      const L = _computeFrustumLayout(W, H, depthOverride);
      const bl = [-L.baseHW, -L.baseHH, L.baseZ];
      const br = [+L.baseHW, -L.baseHH, L.baseZ];
      const tl = [-L.baseHW, +L.baseHH, L.baseZ];
      const tr = [+L.baseHW, +L.baseHH, L.baseZ];
      const apex = [0, 0, L.apexZ];
      const p = [];
      // apex → 各矩形 隅 (4 稜線)
      p.push(...apex, ...bl);   p.push(...apex, ...br);
      p.push(...apex, ...tl);   p.push(...apex, ...tr);
      // 矩形の 4 辺 (= Canvas 枠)
      p.push(...bl, ...br);   p.push(...br, ...tr);
      p.push(...tr, ...tl);   p.push(...tl, ...bl);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      const mat = new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.9, fog: false });
      const lines = new THREE.LineSegments(geom, mat);
      lines.frustumCulled = false;
      lines.userData.__frustumParams = { W, H, D: L.D, modeA: L.modeA };
      return lines;
    }
    const APEX_CUBE_SIZE = 0.01;   // 1cm 立方体 = apex 選択判定域

    // observer avatar の box 生成
    //   ・寸法: W × H × D  (D = W/2)
    //   ・前壁 (z = -FRUSTUM_DEPTH、apex 側)  = 視錐台底面と重複 → 生成しない (透過)
    //   ・後壁 + 上下左右壁 = 実体オブジェクト (白 MeshBasicMaterial、DoubleSide、不透明)
    //   ・全内面に 3cm × 3cm の格子 LineSegments を貼付 (壁より僅かに内側にオフセット)
    //   ・12 稜線 (別壁との接辺) に border LineSegments (黒)
    function makeAvatarBox(color, W, H, depthOverride, hasHole) {
      const grp = new THREE.Group();
      grp.name = 'avatar-box';
      const D = W / 2;
      const frontDist = (typeof depthOverride === 'number' && depthOverride > 0) ? depthOverride : FRUSTUM_DEPTH;
      // hole_test タグが付いた時、奥壁中心に半径 = H/4 (=直径 H/2) の円形穴を開ける
      const HOLE_RADIUS = hasHole ? (H * 0.25) : 0;
      const CELL = 0.03;   // 3cm 格子

      // 壁: 白の不透明面 (両面描画 = 内外どちらから見ても白い実体)
      //   MeshLambertMaterial に変更: 拡散光 (Ambient + Directional + 各 light 球) の
      //   影響を受けるので、環境光スライダー / 光源球の intensity 変化に応じて明暗が変わる。
      //   ・ambient=1.0 → ほぼ真っ白  ・ambient=0.0 → 真っ黒
      //   ・DirectionalLight (10,20,10) により上壁と下壁で自然な明るさの違い (陰影) が付く
      const wallMat = new THREE.MeshLambertMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        fog: false,
      });
      // 内面格子: 中グレー
      const GRID_COLOR   = 0x6b7280;
      const BORDER_COLOR = 0x111827;

      // 2D 格子生成 (原点中心 XY 平面、局所座標)
      //   holeR > 0 の時は中心の半径 holeR 円内部を除外
      //   ・垂直線 (x = const): |x| >= holeR → 全部描画
      //                          |x| <  holeR → y ∈ [-√(r²-x²), +√(r²-x²)] を除外
      //   ・水平線 (y = const): 同様
      function makeGridLines(w, h, cell, colorHex, holeR) {
        const positions = [];
        const HR = (holeR > 0) ? holeR : 0;
        const HR2 = HR * HR;
        function addSeg(x0, y0, x1, y1) {
          positions.push(x0, y0, 0,  x1, y1, 0);
        }
        // 垂直線 (x = const, y から -h/2 ..+h/2)
        const nx = Math.max(1, Math.round(w / cell));
        for (let i = 0; i <= nx; i++) {
          const x = -w/2 + i * cell;
          if (HR > 0 && Math.abs(x) < HR) {
            const yh = Math.sqrt(HR2 - x * x);
            // 上 (+): +yh から +h/2
            if (+yh < +h/2) addSeg(x, +yh, x, +h/2);
            // 下 (-): -h/2 から -yh
            if (-yh > -h/2) addSeg(x, -h/2, x, -yh);
          } else {
            addSeg(x, -h/2, x, +h/2);
          }
        }
        // 水平線 (y = const)
        const ny = Math.max(1, Math.round(h / cell));
        for (let j = 0; j <= ny; j++) {
          const y = -h/2 + j * cell;
          if (HR > 0 && Math.abs(y) < HR) {
            const xh = Math.sqrt(HR2 - y * y);
            if (+xh < +w/2) addSeg(+xh, y, +w/2, y);
            if (-xh > -w/2) addSeg(-w/2, y, -xh, y);
          } else {
            addSeg(-w/2, y, +w/2, y);
          }
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        return new THREE.LineSegments(
          geom,
          new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.75, fog: false })
        );
      }

      // ShapeGeometry で長方形壁 (オプション: 中心に円形穴)。
      //   ・hole=0 なら通常の矩形 (PlaneGeometry と同等)
      //   ・hole>0 なら中心に穴 → 穴の向こう側は透過して背景が見える
      function makeWallGeom(pw, ph, holeRadius) {
        const shape = new THREE.Shape();
        shape.moveTo(-pw / 2, -ph / 2);
        shape.lineTo(+pw / 2, -ph / 2);
        shape.lineTo(+pw / 2, +ph / 2);
        shape.lineTo(-pw / 2, +ph / 2);
        shape.lineTo(-pw / 2, -ph / 2);
        if (holeRadius > 0 && holeRadius < Math.min(pw, ph) * 0.5) {
          const hole = new THREE.Path();
          hole.absarc(0, 0, holeRadius, 0, Math.PI * 2, false);
          shape.holes.push(hole);
        }
        return new THREE.ShapeGeometry(shape, 64);
      }

      // 1 面 (壁 + 内面格子) を作って grp に加える
      //   pw × ph: 面のローカル寸法
      //   pos:     面中心の box-local 位置
      //   rot:     面の姿勢 (ローカル +Z が box の内側を向くように設定)
      //   opt.holeRadius: 面中心の円形穴半径 (0 = 穴なし)
      //   opt.isBack:     稜線 border に穴の輪郭を追加するか
      function addWall(pw, ph, pos, rot, opt) {
        const holeR = (opt && opt.holeRadius) || 0;
        const g = new THREE.Group();
        // 壁 mesh (ShapeGeometry で穴対応)
        const wall = new THREE.Mesh(makeWallGeom(pw, ph, holeR), wallMat);
        g.add(wall);
        // 内面格子 (壁の +Z 方向 = 内側へ 0.5mm オフセット → z-fighting 回避)
        //   holeR > 0 の時は格子線も円内部で除外
        const grid = makeGridLines(pw, ph, CELL, GRID_COLOR, holeR);
        grid.position.z = 0.0005;
        g.add(grid);
        // 穴の輪郭 (border color) を面の内側にも描いておく (視覚的な明示)
        if (holeR > 0) {
          const seg = 64;
          const pts = [];
          for (let i = 0; i < seg; i++) {
            const a0 = (i     / seg) * Math.PI * 2;
            const a1 = ((i+1) / seg) * Math.PI * 2;
            pts.push(Math.cos(a0)*holeR, Math.sin(a0)*holeR, 0.0005);
            pts.push(Math.cos(a1)*holeR, Math.sin(a1)*holeR, 0.0005);
          }
          const ring = new THREE.LineSegments(
            new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
            new THREE.LineBasicMaterial({ color: BORDER_COLOR, fog: false })
          );
          g.add(ring);
        }
        g.position.copy(pos);
        g.rotation.copy(rot);
        grp.add(g);
      }

      // 新コード: 矩形 (= avatar 位置、Z=0 の前壁相当) から -Z (forward) 方向へ D m 延びる箱
      //   前壁 (Z=0) = 矩形 → 透過。後壁 Z=-D、側壁は zMid = -D/2 中心。
      //   frontDist パラメータは API 互換のため受け付けるが、新規配置では使用しない。
      void frontDist;
      const zBack = -D;
      const zMid  = -D * 0.5;

      // 5 面 (前壁を除く)。すべて「ローカル +Z が box 内側」になるよう rotation を選択:
      //   ・後壁: rot=(0,0,0)      → +Z 内側 = +Z 世界 (=apex 側)
      //   ・上壁: rot.x=+π/2       → +Z 内側 = -Y 世界 (=下へ)
      //   ・下壁: rot.x=-π/2       → +Z 内側 = +Y 世界 (=上へ)
      //   ・左壁: rot.y=+π/2       → +Z 内側 = +X 世界 (=右へ)
      //   ・右壁: rot.y=-π/2       → +Z 内側 = -X 世界 (=左へ)
      // 後壁は hasHole 時のみ穴付き ShapeGeometry。
      addWall(W, H, new THREE.Vector3(0,      0,     zBack), new THREE.Euler( 0,             0, 0), { holeRadius: HOLE_RADIUS, isBack: true }); // 後壁
      addWall(W, D, new THREE.Vector3(0,   +H/2,     zMid),  new THREE.Euler( +Math.PI/2,    0, 0));     // 上壁
      addWall(W, D, new THREE.Vector3(0,   -H/2,     zMid),  new THREE.Euler( -Math.PI/2,    0, 0));     // 下壁
      addWall(D, H, new THREE.Vector3(-W/2,   0,     zMid),  new THREE.Euler( 0,   +Math.PI/2, 0));      // 左壁
      addWall(D, H, new THREE.Vector3(+W/2,   0,     zMid),  new THREE.Euler( 0,   -Math.PI/2, 0));      // 右壁
      // 前壁 (zFront) は視錐台底面と重複するため生成しない (透過)

      // 12 稜線 border (別壁との接辺、box 全体の輪郭)
      const borderGeom = new THREE.EdgesGeometry(new THREE.BoxGeometry(W, H, D));
      const borderMat  = new THREE.LineBasicMaterial({ color: BORDER_COLOR, fog: false });
      const borders    = new THREE.LineSegments(borderGeom, borderMat);
      borders.position.set(0, 0, zMid);
      grp.add(borders);
      // 奥壁の穴の輪郭 (box 外側から見た時の縁取り)
      if (HOLE_RADIUS > 0) {
        const seg = 64;
        const pts = [];
        for (let i = 0; i < seg; i++) {
          const a0 = (i     / seg) * Math.PI * 2;
          const a1 = ((i+1) / seg) * Math.PI * 2;
          pts.push(Math.cos(a0)*HOLE_RADIUS, Math.sin(a0)*HOLE_RADIUS, 0);
          pts.push(Math.cos(a1)*HOLE_RADIUS, Math.sin(a1)*HOLE_RADIUS, 0);
        }
        const ring = new THREE.LineSegments(
          new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
          new THREE.LineBasicMaterial({ color: BORDER_COLOR, fog: false })
        );
        ring.position.set(0, 0, zBack);
        grp.add(ring);
      }

      grp.userData.__boxDims = { W, H, D, CELL };
      return grp;
    }

    // observer avatar の全構成要素を作る: frustum ワイヤ + apex/base hit mesh + 各 highlight edges + box
    //   ・apex hit: 1cm 立方体、透明 (raycast 用)、子に橙 edges を持ち選択時のみ visible
    //   ・base hit: W×H 平面、透明 (raycast 用)、子に黄 edges を持ち選択時のみ visible
    //   ・box: W×H×(W/2) の 5 面 (前壁=frustum base を透過)
    //   ・userData: {selectType: 'apex'|'base', avatarId, avatarObj}
    function makeObserverFrustumMeshes(color, W, H, id, depthOverride, hasHole, omitBox, targetRole) {
      const L = _computeFrustumLayout(W, H, depthOverride);
      const frustumLines = makeAvatarFrustum(color, W, H, depthOverride);

      // apex hit (raycast 用透明立方体)
      //   mode OFF: avatar 位置から +Z (背後) 方向 d m
      //   mode A  : avatar 位置そのもの (= 実視点)
      const apexHit = new THREE.Mesh(
        new THREE.BoxGeometry(APEX_CUBE_SIZE, APEX_CUBE_SIZE, APEX_CUBE_SIZE),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
      );
      apexHit.position.set(0, 0, L.apexZ);
      apexHit.name = 'avatar-apex-hit';
      apexHit.userData.selectType = 'apex';
      apexHit.userData.avatarId = id;
      const apexEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(APEX_CUBE_SIZE, APEX_CUBE_SIZE, APEX_CUBE_SIZE)),
        new THREE.LineBasicMaterial({ color: 0xff8c00, transparent: true, opacity: 1.0, depthTest: false, fog: false, linewidth: 2 })
      );
      apexEdges.renderOrder = 999;
      apexEdges.visible = false;
      apexEdges.userData.__isAvatarEdge = true;
      apexHit.add(apexEdges);

      // base hit (raycast 用透明平面)
      //   mode OFF: W×H (物理ディスプレイサイズ) at Z=0
      //   mode A  : fov 由来のサイズ at Z=-D (前方)
      const baseHit = new THREE.Mesh(
        new THREE.PlaneGeometry(L.baseW, L.baseH),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })
      );
      baseHit.position.set(0, 0, L.baseZ);
      baseHit.name = 'avatar-base-hit';
      baseHit.userData.selectType = 'base';
      baseHit.userData.avatarId = id;
      const baseEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(L.baseW, L.baseH)),
        new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 1.0, depthTest: false, fog: false, linewidth: 2 })
      );
      baseEdges.renderOrder = 999;
      baseEdges.visible = false;
      baseEdges.userData.__isAvatarEdge = true;
      baseHit.add(baseEdges);

      // box は「アバターのロール」が camera (スマホ) の時のみ生成しない。
      //   mode A では apex が avatar 位置なので従来の box 配置 (base 前方) と自然に整合する。
      //   box geometry 自体は mode に関わらず W×H×W/2 のまま (modeA でも物理サイズを維持)。
      const box = omitBox ? null : makeAvatarBox(color, W, H, L.D, !!hasHole);

      // Canvas Box (observer 専用、物理オブジェクト):
      //   ・寸法: base W×H × 0.02m (奥行き 2cm)
      //   ・Base 平面を "前面" とし -Z (= forward) 方向へ 2cm 延長 (格子つき avatarBox と同じ配置)
      //   ・初期は pinned=true: avatar grp の子として追従 (base と同じ姿勢)
      //   ・選択/grab されると pinned=false になり、grp から scene へ付け替え → 重力+物理+衝突
      //   ・物理用 userData: __movable, __isCanvasBox, halfExt, inertiaFactor, 初期位置
      //   ・base の "ローカル" 位置に対して配置 (grp の子として追加される前提)
      let canvasBox = null;
      // 効果1 は廃止したため canvasBox 生成は無効化 (plate1/plate2 タグに移行)
      if (false && !omitBox && targetRole === 'observer') {
        // 6 面マテリアル配列: BoxGeometry のインデックスは
        //   0=+X 右, 1=-X 左, 2=+Y 上, 3=-Y 下, 4=+Z (Base と接する前面), 5=-Z (奥面)
        //   effect2 OFF ではカメラが +Z 面と同じ平面にあり +Z 面は edge-on で見えないため、
        //   奥面 (-Z, idx 5) にも同じテクスチャを貼る。カメラは奥面を内側から見ることで画像が full-screen で見える。
        //   残り 4 側面 (0..3) はグレー基調 (アバター本体色の面)。
        const _grayHex = 0x9ca3af;
        const matGray  = new THREE.MeshBasicMaterial({ color: _grayHex, side: THREE.DoubleSide, fog: true });
        const matImage = new THREE.MeshBasicMaterial({ map: _canvasBoxTex, color: 0xffffff, side: THREE.DoubleSide, fog: true });
        canvasBox = new THREE.Mesh(
          new THREE.BoxGeometry(L.baseW, L.baseH, 0.02),
          [matGray, matGray, matGray, matGray, matImage, matImage]
        );
        canvasBox.position.set(0, 0, L.baseZ - 0.01);
        canvasBox.name = 'canvas-box_' + id;
        canvasBox.renderOrder = 10;
        // 物理 userData — pinned 中は _physicsTick がスキップ、grab 時に pinned=false になり物理再開
        const hx = L.baseW * 0.5;
        const hy = L.baseH * 0.5;
        const hz = 0.01;
        canvasBox.userData.__movable = true;
        canvasBox.userData.__isCanvasBox = true;
        canvasBox.userData.pinned = true;
        canvasBox.userData.pinnedAvatarId = id;
        canvasBox.userData.halfExt = new THREE.Vector3(hx, hy, hz);
        canvasBox.userData.inertiaFactor = (hx*hx + hy*hy + hz*hz) * (2/9);
        canvasBox.userData.vel = new THREE.Vector3();
        canvasBox.userData.angVel = new THREE.Vector3();
        canvasBox.userData.held = false;
        canvasBox.userData.sleeping = false;
        canvasBox.userData.restFrames = 0;
        canvasBox.userData.mass = 5.0;
        canvasBox.userData.targetPos = null;
        canvasBox.userData.ownerId = null;
      }
      return { frustumLines, apexHit, apexEdges, baseHit, baseEdges, box, canvasBox };
    }

    const avatars = new Map();
    // display: {width, height} — サーバー join/init/displayConfig で運ばれてくる
    //   remote client の物理ディスプレイサイズ。observer frustum の base 寸法として使う。
    //   未指定なら local myDisplay をフォールバック
    function makeAvatar(id, color, role, display) {
      const grp = new THREE.Group();
      grp.userData.__avatarId = id;
      // entryTag: 入室順 (#1,#2,...) — server が付与。customTags: master が付与。
      const av = { grp, color: color || '#ffffff', role: role || 'camera', entryTag: null, customTags: [] };
      // frustum を描くのは:
      //   ・observer ロール (全クライアントで表示、通常機能)
      //   ・camera ロール + local ROLE が master (master にのみ視錐台として表示)
      const wantsFrustum = (role === 'observer')
                        || (role === 'camera' && ROLE === 'master');
      av._hasFrustum = wantsFrustum;
      if (wantsFrustum) {
        const dW = (display && typeof display.width  === 'number' && display.width  > 0)
          ? display.width  : (myDisplay.width  || 0.3);
        const dH = (display && typeof display.height === 'number' && display.height > 0)
          ? display.height : (myDisplay.height || 0.2);
        // 初期生成時点で hole 情報は未確定 (customTags は後から入る場合が多い) — false で作り、
        //   tag 受信 or displayConfig 受信で rebuildAvatarFrustum が正しい hasHole で作り直す。
        //   omitBox = 対象アバターが camera ロール (スマホ) の時 true。閲覧側の ROLE は無関係。
        const omitBox = (role === 'camera');
        const parts = makeObserverFrustumMeshes(av.color, dW, dH, id, null, false, omitBox, role);
        av.frustumLines = parts.frustumLines;
        av.apexHit  = parts.apexHit;  av.apexEdges = parts.apexEdges;
        av.baseHit  = parts.baseHit;  av.baseEdges = parts.baseEdges;
        av.box      = parts.box;
        av.mesh     = parts.frustumLines;   // 後方互換 (mesh フィールド)
        av.remoteDisplay = { width: dW, height: dH };   // 効果2 切替時の再構築用
        // 視錐台ワイヤー: master は常に表示 (Box表示トグルと独立)、他は Box トグルに従う
        parts.frustumLines.visible = (ROLE === 'master') ? true : boxVisibilityEnabled;
        grp.add(parts.frustumLines);
        grp.add(parts.apexHit);
        grp.add(parts.baseHit);
        // box は camera role では null。observer / master のみ scene に追加。
        //   Box 表示トグル (boxVisibilityEnabled) が OFF なら非表示で追加。
        if (parts.box) {
          parts.box.visible = boxVisibilityEnabled;
          grp.add(parts.box);
        }
        // canvasBox (observer 専用、2cm 厚 白板 + 物理) を grp に追加
        //   pinned 中は grp の子として base に追従。grab 時に detach して scene 直下に移動 (物理モード)。
        if (parts.canvasBox) {
          av.canvasBox = parts.canvasBox;
          grp.add(parts.canvasBox);
          selectables.push(parts.canvasBox);
          movableCubes.push(parts.canvasBox);
          parts.canvasBox.userData.initialPos = parts.canvasBox.position.clone();
          parts.canvasBox.userData.initialQuat = parts.canvasBox.quaternion.clone();
        }
        // selectables 登録 (raycast 対象、master 側のみ実質的に使う)
        selectables.push(parts.apexHit);
        selectables.push(parts.baseHit);
        try {
          log('frustum init: ' + role + ' ' + id.substring(0,6) + ' ' +
              dW.toFixed(3) + '×' + dH.toFixed(3) + 'm ' +
              (display ? '(remote)' : '(fallback)') +
              (role === 'camera' ? ' [master-only view]' : ''), 'ok');
        } catch (_) {}
      } else {
        // master = 直径 10cm (radius 0.05)、camera = 直径 30cm (radius 0.15)
        const _sphRadius = (role === 'master') ? 0.05 : 0.15;
        av.mesh = new THREE.Mesh(
          new THREE.SphereGeometry(_sphRadius, 24, 16),
          new THREE.MeshStandardMaterial({ color: color || '#ffffff', roughness: 0.6 })
        );
        grp.add(av.mesh);
      }
      // ---- スマホ (camera role): 画面上部から伸びるポインター線は廃止 ----
      //   旧仕様では avatar 原点から +Y 方向へ 5m のラインを描画していたが、
      //   ユーザー指示により削除。avatar は視錐台のみで表現する。
      scene.add(grp);
      // 効果3 (fog 原点固定) が ON の場合、新規マテリアルも patch
      return av;
    }

    // スマホの上方向を基準にした 3D レイ (LineSegments)。
    //   ・原点 (0,0,0) = apex (avatar 位置)
    //   ・終点 (0, +DIST, 0) = 端末上方向 (local +Y) → grp.quaternion で world 変換
    //   ・fog:false で遠くでも視認可能
    function makeAvatarPointerRay(color) {
      const c = new THREE.Color(color || '#ff4444');
      const DIST = 5.0;
      const pts = new Float32Array([0, 0, 0,  0, DIST, 0]);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      const line = new THREE.Line(
        geom,
        new THREE.LineBasicMaterial({
          color: c, transparent: true, opacity: 0.9, fog: false,
        })
      );
      line.name = 'avatar-pointer-ray';
      return line;
    }

    // observer 用アバターの hit mesh を selectables から取り除く (leave/rebuild 時)
    function _removeAvatarSelectables(a) {
      if (!a) return;
      [a.apexHit, a.baseHit].forEach((m) => {
        if (!m) return;
        const idx = selectables.indexOf(m);
        if (idx >= 0) selectables.splice(idx, 1);
        // 選択中なら解除
        if (selectedObject === m) selectObject(null);
      });
    }
    // observer avatar のサブメッシュ全 dispose
    function _disposeAvatarSubMeshes(a) {
      ['frustumLines','apexHit','apexEdges','baseHit','baseEdges'].forEach((k) => {
        const n = a[k];
        if (!n) return;
        if (n.parent) n.parent.remove(n);
        if (n.geometry) n.geometry.dispose();
        if (n.material) {
          if (Array.isArray(n.material)) n.material.forEach((mm) => mm.dispose());
          else n.material.dispose();
        }
        a[k] = null;
      });
      // box は Group なので子孫を辿って dispose
      if (a.box) {
        if (a.box.parent) a.box.parent.remove(a.box);
        a.box.traverse((n) => {
          if (n.geometry) n.geometry.dispose();
          if (n.material) {
            if (Array.isArray(n.material)) n.material.forEach((mm) => mm.dispose());
            else n.material.dispose();
          }
        });
        a.box = null;
      }
      // canvasBox (observer 専用、2cm 厚 板 + 物理) — rebuild 時に破棄せず維持する
      //   ・既に grab/detach されている可能性があるので再生成すると状態 (位置・速度) が消える
      //   ・displayConfig の off-axis 一括切替で rebuildAvatarFrustum が走っても canvasBox は影響させない
      //   ・最終的な avatar leave 時のみ別経路で破棄する想定
    }

    // 既存 avatar の frustum + hit mesh を作り直し (displayConfig / tag 変化時)
    //   depthOverride: self avatar (canvas 同期 ON) の base 距離を上書きするために渡す
    //   hasHole は avatar.customTags から derive
    function rebuildAvatarFrustum(id, display, depthOverride) {
      const a = avatars.get(id);
      if (!a) { log('rebuild frustum: avatar ' + id.substring(0,6) + ' 未生成、スキップ', 'err'); return; }
      // observer 常時、camera は local ROLE が master の時のみ (_hasFrustum フラグ判定)
      if (!a._hasFrustum) return;
      if (!display) return;
      const dW = (typeof display.width  === 'number' && display.width  > 0) ? display.width  : 0.3;
      const dH = (typeof display.height === 'number' && display.height > 0) ? display.height : 0.2;
      const hasHole = !!(a.customTags && a.customTags.indexOf('hole_test') >= 0);
      _removeAvatarSelectables(a);
      _disposeAvatarSubMeshes(a);
      const omitBox = (a.role === 'camera');
      const parts = makeObserverFrustumMeshes(a.color, dW, dH, id, depthOverride, hasHole, omitBox, a.role);
      a.frustumLines = parts.frustumLines;
      a.apexHit = parts.apexHit;  a.apexEdges = parts.apexEdges;
      a.baseHit = parts.baseHit;  a.baseEdges = parts.baseEdges;
      a.box     = parts.box;
      a.mesh    = parts.frustumLines;
      a.remoteDisplay = { width: dW, height: dH };   // 効果2 切替時の再構築用
      // 視錐台ワイヤー: master は常に表示 (Box表示トグルと独立)
      parts.frustumLines.visible = (ROLE === 'master') ? true : boxVisibilityEnabled;
      a.grp.add(parts.frustumLines);
      a.grp.add(parts.apexHit);
      a.grp.add(parts.baseHit);
      // box は camera role では null。observer / master のみ追加 (Box表示 OFF 時は不可視で保持)。
      if (parts.box) {
        parts.box.visible = boxVisibilityEnabled;
        a.grp.add(parts.box);
      }
      // canvasBox: 既存 (a.canvasBox) があればそれを維持し、新規生成分は破棄する。
      //   displayConfig (off-axis 切替) などで rebuild された時に canvasBox の状態 (位置・物理) をリセットしない。
      //   既存 canvasBox が pinned 中なら、新しい base 位置に追従して local Z を更新する。
      if (parts.canvasBox) {
        if (a.canvasBox) {
          // 新規分は破棄
          if (parts.canvasBox.geometry) parts.canvasBox.geometry.dispose();
          if (parts.canvasBox.material) {
            if (Array.isArray(parts.canvasBox.material)) parts.canvasBox.material.forEach((mm) => mm.dispose());
            else parts.canvasBox.material.dispose();
          }
          parts.canvasBox = null;
          // 既存 pinned なら base の新位置に追従
          if (a.canvasBox.userData.pinned && a.canvasBox.parent === a.grp) {
            const _L = _computeFrustumLayout(dW, dH, depthOverride);
            a.canvasBox.position.z = _L.baseZ - 0.01;
          }
        } else {
          // 初回: 普通に追加
          a.canvasBox = parts.canvasBox;
          a.grp.add(parts.canvasBox);
          selectables.push(parts.canvasBox);
          movableCubes.push(parts.canvasBox);
          parts.canvasBox.userData.initialPos = parts.canvasBox.position.clone();
          parts.canvasBox.userData.initialQuat = parts.canvasBox.quaternion.clone();
        }
      }
      selectables.push(parts.apexHit);
      selectables.push(parts.baseHit);
      // 効果3 (fog 原点固定) 対応: 再構築で生成された新マテリアルも patch
      const dTag = (typeof depthOverride === 'number' && depthOverride > 0) ? (' D=' + depthOverride.toFixed(3) + 'm') : '';
      const hTag = hasHole ? ' [hole]' : '';
      log('frustum rebuilt: ' + id.substring(0,6) + ' → ' + dW.toFixed(3) + '×' + dH.toFixed(3) + 'm' + dTag + hTag, 'ok');
    }
    function ensureAvatar(id, color, role, display) {
      let a = avatars.get(id);
      if (!a) {
        a = makeAvatar(id, color, role, display);
        avatars.set(id, a);
      }
      return a;
    }

    // ========== Socket.IO ==========
    let socket = null;
    let myId = null;
    const state = {
      entered: false,   // pose 送信を開始するかどうか
      myColor: '#ffffff',
      // ペイントロール (per-camera): null | 'wood' | 'river' | 'sky'
      //   缶タップ or master paintMode で設定。spray2 送信時に payload.role として送信され、
      //   受信側はこの role を元に mode spawn を発火する (無い場合は色から逆引き)
      myRole: null,
    };
    // myDisplay は上記 overlay setup 前で既に宣言済 (TDZ 回避のため前倒し、同一変数)
    // 手動編集フラグ: obs-display-w/h をユーザーが変更した後は自動値で上書きしない
    let _displaySizeManuallyEdited = false;

    // 視錐台 base + box に使う "実効表示サイズ" (canvas 物理サイズ)。
    //   ・入室時 と フルスクリーン切替 (fullscreenchange) 時にのみ再計算
    //   ・他のイベント (対角+解像度入力、W/H 手入力) では変わらない
    //   ・計算: canvas_css × (myDisplay / screen_css) = canvas 物理サイズ (m)
    let effectiveDisplaySize = { width: 0.30, height: 0.20 };
    // canvas 同期モード: ON なら resize/DPR 変化のたびに base/box を再計算 (フルスクリーン、
    // ウィンドウリサイズ、モニタ移動を追跡)。OFF なら init + fullscreenchange の 2 タイミングのみ。
    let canvasSyncEnabled = false;
    function computeEffectiveDisplaySize() {
      const rect = renderer.domElement.getBoundingClientRect();
      const sw = screen.width  || rect.width  || 1;
      const sh = screen.height || rect.height || 1;
      const w = (rect.width  / sw) * (myDisplay.width  || 0.3);
      const h = (rect.height / sh) * (myDisplay.height || 0.2);
      return { width: w, height: h };
    }
    // canvas 同期 ON 時の self base 距離:
    //   base H が canvas viewport (vfov, aspect) をちょうど埋める距離 d を計算する。
    //   計算: d = H / (2 tan(vfov/2))   (垂直 FOV から)
    //   ※ 水平 FOV から d = W / (2 tan(hfov/2)) でも同じ (canvas aspect = base aspect の時)
    //   ※ 実装は「小さい方の d」= min(H/2tan(vfov/2), W/2tan(hfov/2)) を採用し、
    //      canvas と base のアスペクトにズレがあっても base 全体が確実に viewport 内に収まる。
    function computeSelfSyncDepth() {
      const vfov = (camera.fov || 60) * Math.PI / 180;
      const asp  = camera.aspect || (window.innerWidth / window.innerHeight);
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * asp);
      const H = effectiveDisplaySize.height || 0.2;
      const W = effectiveDisplaySize.width  || 0.3;
      const dV = H / (2 * Math.tan(vfov / 2));
      const dH = W / (2 * Math.tan(hfov / 2));
      return Math.max(0.02, Math.min(dV, dH));
    }
    // 実効サイズを再計算 → 保存 → self avatar 再構築 → server に emit
    //   canvas 同期 ON 時は base 距離を canvas viewport ぴったりに合わせる
    function computeAndApplyEffectiveSize(tag) {
      effectiveDisplaySize = computeEffectiveDisplaySize();
      // 同期 ON なら base 距離を canvas 完全埋めに調整、OFF なら null (デフォルト 0.5m)
      SELF_FRUSTUM_DEPTH = canvasSyncEnabled ? computeSelfSyncDepth() : null;
      log('effective size ' + (tag || '') + ': canvas=' +
          Math.round(renderer.domElement.getBoundingClientRect().width) + '×' +
          Math.round(renderer.domElement.getBoundingClientRect().height) + 'px' +
          ' → ' + effectiveDisplaySize.width.toFixed(3) + '×' + effectiveDisplaySize.height.toFixed(3) + 'm' +
          (SELF_FRUSTUM_DEPTH ? ' D=' + SELF_FRUSTUM_DEPTH.toFixed(3) + 'm (sync)' : ' D=0.5m (default)'), 'ok');
      if (myId) rebuildAvatarFrustum(myId, effectiveDisplaySize, SELF_FRUSTUM_DEPTH);
      if (socket && socket.connected) {
        socket.emit('displaySize', {
          width: effectiveDisplaySize.width,
          height: effectiveDisplaySize.height,
        });
      }
    }

    // ============================================================
    // 物理ディスプレイサイズ推定
    //   ブラウザは物理 DPI を直接返さないので、以下を組み合わせて推測:
    //     1. UA + native 解像度 (screen.width × devicePixelRatio) で機種を特定
    //     2. 機種毎の代表 PPI テーブル参照
    //     3. width_m = nativePx / PPI × 0.0254 で メートル換算
    //   fallback: PPI=96 (CSS 標準) or DPR×160 (Android)
    //   詳細な情報 (機種名, PPI) は log に出るので、調整時の参考にできる
    // ============================================================
    function detectPhysicalDisplaySize() {
      const cssW = screen.width || window.innerWidth;
      const cssH = screen.height || window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      const nW = Math.round(cssW * dpr);
      const nH = Math.round(cssH * dpr);
      const nMin = Math.min(nW, nH);
      const nMax = Math.max(nW, nH);
      const ua = navigator.userAgent || '';
      const isIOS = /iPhone|iPad|iPod/i.test(ua)
        || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1); // iPadOS 13+
      let ppi = null;
      let deviceName = 'unknown';

      if (/iPhone/i.test(ua) || (isIOS && !/iPad/i.test(ua) && nMax < 2500)) {
        // iPhone 系: nativeMax 長辺 で機種推定 → 代表 PPI
        //   代表機種: 一部世代でわずかにズレるが、off-axis 用途では十分な近似値
        if (nMax >= 2796) { ppi = 460; deviceName = 'iPhone 14/15/16 Pro Max'; }
        else if (nMax >= 2778) { ppi = 458; deviceName = 'iPhone 11-13 Pro Max / Plus'; }
        else if (nMax >= 2688) { ppi = 458; deviceName = 'iPhone XS Max / 11 Pro Max'; }
        else if (nMax >= 2556) { ppi = 460; deviceName = 'iPhone 14/15/16 / 14 Pro'; }
        else if (nMax >= 2532) { ppi = 460; deviceName = 'iPhone 12/13/14'; }
        else if (nMax >= 2436) { ppi = 458; deviceName = 'iPhone X/XS/11 Pro'; }
        else if (nMax >= 2340) { ppi = 476; deviceName = 'iPhone 12/13 mini'; }
        else if (nMax >= 1920) { ppi = 401; deviceName = 'iPhone 6/7/8 Plus'; }
        else if (nMax >= 1792) { ppi = 326; deviceName = 'iPhone XR / 11'; }
        else if (nMax >= 1334) { ppi = 326; deviceName = 'iPhone SE 2/3 / 6/7/8'; }
        else { ppi = 326; deviceName = 'iPhone (older)'; }
      } else if (/iPad/i.test(ua) || isIOS) {
        if (nMax >= 2732) { ppi = 264; deviceName = 'iPad Pro 12.9"'; }
        else if (nMax >= 2388) { ppi = 264; deviceName = 'iPad Pro 11" / Air'; }
        else if (nMax >= 2266) { ppi = 326; deviceName = 'iPad mini 6'; }
        else if (nMax >= 2224) { ppi = 264; deviceName = 'iPad Pro 10.5"'; }
        else if (nMax >= 2160) { ppi = 264; deviceName = 'iPad 10.2"'; }
        else if (nMax >= 2048) { ppi = 264; deviceName = 'iPad 9.7"'; }
        else { ppi = 264; deviceName = 'iPad (older)'; }
      } else if (/Android/i.test(ua)) {
        // Android は端末依存が大きい。DPR × 160 が Android 標準 baseline (mdpi=160)
        ppi = Math.max(96, dpr * 160);
        deviceName = 'Android (DPR estimate)';
      } else if (/Macintosh|Mac OS X/i.test(ua)) {
        // Mac 系: Retina Mac は screen.width × dpr が機種代表 native px と一致するため識別可
        //   ・native 解像度が完全一致するものは機種名 + 実測 PPI
        //   ・不明な Retina 系は 220 PPI (安全側)
        //   ・非 Retina は 27" iMac 系 = 109 PPI 相当を採用
        //   ※ ユーザー側で対角インチを入力すればこれを上書き可能
        const nSet = nMax + ':' + nMin;
        const M = {
          '3456:2234': { ppi: 254, name: 'MacBook Pro 16" (Liquid Retina XDR)' },
          '3024:1964': { ppi: 254, name: 'MacBook Pro 14" (Liquid Retina XDR)' },
          '2880:1864': { ppi: 224, name: 'MacBook Pro 13" M2' },
          '2560:1664': { ppi: 224, name: 'MacBook Air 13" M2/M3' },
          '2880:1800': { ppi: 220, name: 'MacBook Pro 15/16" (Retina)' },
          '2560:1600': { ppi: 227, name: 'MacBook Pro/Air 13" (Retina)' },
          '2304:1440': { ppi: 226, name: 'MacBook 12" (Retina)' },
          '5120:2880': { ppi: 218, name: 'Studio Display 27" / iMac 27" 5K' },
          '4480:2520': { ppi: 218, name: 'iMac 24" M1/M3' },
          '6016:3384': { ppi: 218, name: 'Pro Display XDR 32"' },
          '2560:1440': { ppi: 109, name: '27" 1440p non-Retina' },
          '1920:1080': { ppi:  92, name: '21.5" 1080p (Full HD)' },
        };
        const hit = M[nSet];
        if (hit) { ppi = hit.ppi; deviceName = hit.name; }
        else if (dpr >= 2) { ppi = 220; deviceName = 'Mac Retina (unknown model)'; }
        else { ppi = 109; deviceName = 'Mac non-Retina (推定)'; }
      } else if (/Windows|Linux|X11|CrOS/i.test(ua)) {
        // Windows/Linux: DPR がスケーリング率をそのまま反映するので、
        //   CSS 標準の 96 dpi × dpr を採用。
        //   100% → 96 PPI, 125% → 120, 150% → 144, 200% → 192 相当
        //   (実機の物理 PPI とはズレるが CSS 世界での "1 CSS inch = 96 CSS px" が保たれるので
        //    off-axis 投影の視差計算では概ね正しい)
        ppi = 96 * dpr;
        deviceName = 'Windows/Linux (' + Math.round(dpr * 100) + '% scale, ' + ppi.toFixed(0) + ' PPI 相当)';
      } else {
        ppi = 96 * dpr;
        deviceName = 'Desktop 汎用 (96 × DPR)';
      }

      // 対角インチ override: ユーザーがモニターの実対角を入力していれば、
      //   PPI = sqrt(nW² + nH²) / diagInch で厳密に補正。UA テーブルよりも優先。
      //   localStorage キー 'space2.diagonalInch' に float で保存されている。
      let usedOverride = false;
      try {
        const raw = localStorage.getItem('space2.diagonalInch');
        const dInch = raw ? parseFloat(raw) : NaN;
        if (isFinite(dInch) && dInch > 3 && dInch < 100) {
          const diagPx = Math.hypot(nW, nH);
          ppi = diagPx / dInch;
          deviceName = 'Manual diagonal ' + dInch.toFixed(1) + '"';
          usedOverride = true;
        }
      } catch (_) {}

      const inch = 0.0254;
      const width_m  = (nW / ppi) * inch;
      const height_m = (nH / ppi) * inch;
      return {
        width: width_m,
        height: height_m,
        ppi, deviceName,
        nativeW: nW, nativeH: nH,
        cssW, cssH, dpr,
        usedOverride,
      };
    }

    // ディスプレイサイズを再検出 → myDisplay 更新 → server 通知 → UI 入力欄同期
    //   force=true: 手動編集フラグを無視して強制上書き
    function refreshMyDisplaySize(force) {
      // localStorage 優先: 永続化されたサイズがあればそれを採用 (手動 override 扱い)
      try {
        const raw = localStorage.getItem('space2.myDisplaySize');
        if (raw) {
          const o = JSON.parse(raw);
          const sw = Number(o && o.w), sh = Number(o && o.h);
          if (isFinite(sw) && sw > 0 && sw <= 10 && isFinite(sh) && sh > 0 && sh <= 10) {
            myDisplay.width  = sw;
            myDisplay.height = sh;
            _displaySizeManuallyEdited = true;
            const winp = document.getElementById('obs-display-w');
            const hinp = document.getElementById('obs-display-h');
            if (winp && document.activeElement !== winp) winp.value = sw.toFixed(3);
            if (hinp && document.activeElement !== hinp) hinp.value = sh.toFixed(3);
            log('display: localStorage 復元 → ' + sw.toFixed(3) + '×' + sh.toFixed(3) + 'm', 'ok');
            return;
          }
        }
      } catch (_) {}
      try {
        const est = detectPhysicalDisplaySize();
        log('display: ' + est.deviceName +
            ' native=' + est.nativeW + '×' + est.nativeH +
            ' DPR=' + est.dpr.toFixed(2) +
            ' PPI=' + est.ppi.toFixed(0) +
            (est.usedOverride ? ' [対角 override]' : '') +
            ' → ' + est.width.toFixed(3) + '×' + est.height.toFixed(3) + 'm',
            'ok');
        if (!_displaySizeManuallyEdited || force) {
          myDisplay.width  = est.width;
          myDisplay.height = est.height;
          // 入力欄同期 (フォーカス中は上書きしない)
          const winp = document.getElementById('obs-display-w');
          const hinp = document.getElementById('obs-display-h');
          if (winp && document.activeElement !== winp) winp.value = est.width.toFixed(3);
          if (hinp && document.activeElement !== hinp) hinp.value = est.height.toFixed(3);
          // ※ space3: emit / avatar rebuild はここでは行わない (入室時とフルスクリーン時のみ)
        }
      } catch (e) {
        log('display detect err: ' + e.message, 'err');
      }
    }
    let viewerEye = { x: 0, y: 1.5, z: 0 };
    let selectedClientId = ''; // master のみ使用

    function waitForIO(cb, n = 100) {
      if (typeof io !== 'undefined') return cb();
      if (n <= 0) { log('socket.io ロードタイムアウト', 'err'); return; }
      setTimeout(() => waitForIO(cb, n - 1), 50);
    }
    waitForIO(setupSocket);

    // コメント pop sound: observer/master 側で yt-comment 受信時に発音
    //   STYLE トグルで ON/OFF 切替、既定 OFF
    //   Audio 要素は 1 個を使い回し、currentTime=0 リセットで連投に対応
    window.__commentPopSoundOn = false;   // STYLE styleConfig から更新
    (function _initCommentPopSound() {
      try {
        const au = new Audio('/sounds/popSound.wav');
        au.preload = 'auto';
        au.volume = 0.6;
        window.__playCommentPop = function() {
          try {
            au.currentTime = 0;
            const p = au.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (_) {}
        };
        // autoplay unlock: observer 側でも発音可能にするため、最初のユーザジェスチャで
        //   audio を silent 再生→即 pause してアンロック (以後の play() が許可される)
        let _popUnlocked = false;
        const _unlockPop = () => {
          if (_popUnlocked) return;
          _popUnlocked = true;
          try {
            const savedVol = au.volume;
            au.volume = 0;
            const p = au.play();
            if (p && p.then) p.then(() => { au.pause(); au.currentTime = 0; au.volume = savedVol; }).catch(() => { au.volume = savedVol; });
            else { au.pause(); au.currentTime = 0; au.volume = savedVol; }
          } catch (_) {}
          window.removeEventListener('pointerdown', _unlockPop, { capture: true });
          window.removeEventListener('keydown', _unlockPop, { capture: true });
        };
        window.addEventListener('pointerdown', _unlockPop, { capture: true });
        window.addEventListener('keydown', _unlockPop, { capture: true });
      } catch (_) { window.__playCommentPop = function(){}; }
    })();

    function setupSocket() {
      const cfg = window.APP_CONFIG || {};
      socket = io(cfg.socketUrl || undefined, { transports: ['websocket', 'polling'] });


      // 接続直後の resync 期間: この期間内に受信した tree-spawn-sphere は
      //   signInTime をローカルで Date.now() に上書き (案 A: 各観測者のリロード時刻に揃える)
      window.__resyncWindowUntil = 0;
      socket.on('connect', () => {
        document.getElementById('conn-pill').classList.add('ok');
        document.getElementById('conn-text').textContent = '接続 OK';
        log('socket connected: ' + socket.id, 'ok');
        window.__resyncWindowUntil = Date.now() + 3000;   // 接続後 3 秒間を resync 期間とみなす
      });
      socket.on('disconnect', () => {
        document.getElementById('conn-pill').classList.remove('ok');
        document.getElementById('conn-text').textContent = '切断';
        log('socket disconnected', 'err');
        // 球体モード動的 TreeVoxel: 切断時に全 active を fade-out (Q6)
        if (typeof window.__sphVideoTreeFadeOutAll === 'function') window.__sphVideoTreeFadeOutAll();
      });

      socket.on('init', (data) => {
        myId = data.id;
        if (data.self && data.self.color) state.myColor = data.self.color;
        // space2: スプレー色は入室時に 3 色からランダムに上書き (サーバー配色を無視)
        //   #029ecc (青) / #ffce18 (黄) / #df2c1e (赤) のいずれか
        const _space2Palette = ['#029ecc', '#ffce18', '#df2c1e'];
        state.myColor = _space2Palette[Math.floor(Math.random() * _space2Palette.length)];
        log('spray color (random): ' + state.myColor, 'ok');
        // 既存ユーザー
        for (const id in data.users) {
          const u = data.users[id];
          const a = ensureAvatar(id, u.color, u.role, u.display);
          a.grp.position.set(u.x, u.y, u.z);
          a.grp.quaternion.set(u.qx, u.qy, u.qz, u.qw);
          if (u.entryTag)   a.entryTag   = u.entryTag;
          if (u.customTags) a.customTags = u.customTags.slice();
        }
        // 自分自身のプレビュー avatar: 生成はするが非表示 (他コードの avatars.get(myId) 参照を維持しつつ描画コストを除く)
        //   ・space1 同様、自身は描画しない方針に変更
        //   ・tick 内の自アバター追従処理も削除済み
        ensureAvatar(myId, state.myColor, ROLE, effectiveDisplaySize);
        {
          const _selfAv = avatars.get(myId);
          if (_selfAv && _selfAv.grp) _selfAv.grp.visible = false;
        }
        log('self preview avatar: ' + myId.substring(0,6) + ' (非表示、frustum rebuild 用に生成のみ)', 'ok');

        rebuildClientSelect();
        if (typeof _syncMyEntryTagUI === 'function') _syncMyEntryTagUI();
        log('init: id=' + myId + ' others=' + Object.keys(data.users || {}).length, 'ok');
        // ディスプレイサイズを自動推定 → 報告 (space3 は入室時 1 回のみ)
        refreshMyDisplaySize(true);
        // 効果8 用: 入室時にアスペクトから横/縦を判定し、該当プールからランダム 1 枚をロード
        try { _pickAndLoadSite(); } catch (e) { log('_pickAndLoadSite err: ' + e.message, 'err'); }
        if (ROLE !== 'camera') {
          // observer/master: canvas 物理サイズを確定して self avatar 再構築 + emit
          computeAndApplyEffectiveSize('init');
        } else {
          // camera (スマホ): 自身の視錐台は無いが server の u.display をここで更新しないと
          //   後で first pose → join broadcast が default {0.5,0.3} (横長) のまま master に飛び
          //   master 側で横長 frustum が生成されてしまう。
          //   → init 直後に myDisplay (portrait) を emit しておくと、server が u.display を
          //     更新 → その後の join broadcast は portrait 寸法を含む。
          if (socket && socket.connected) {
            const w = (myDisplay.width  && myDisplay.width  > 0) ? myDisplay.width  : 0.07;
            const h = (myDisplay.height && myDisplay.height > 0) ? myDisplay.height : 0.15;
            socket.emit('displaySize', { width: w, height: h });
            log('camera init displaySize emit: ' + w.toFixed(3) + '×' + h.toFixed(3) + 'm', 'ok');
          }
        }
      });

      socket.on('join', (u) => {
        const a = ensureAvatar(u.id, u.color, u.role, u.display);
        a.grp.position.set(u.x, u.y, u.z);
        a.grp.quaternion.set(u.qx, u.qy, u.qz, u.qw);
        if (u.entryTag)   a.entryTag   = u.entryTag;
        if (u.customTags) a.customTags = u.customTags.slice();
        rebuildClientSelect();
        if (u.id === myId && typeof _syncMyEntryTagUI === 'function') _syncMyEntryTagUI();
        log('join: ' + (u.entryTag ? u.entryTag + ' ' : '') + u.id.substring(0, 6) +
            (u.display ? ' display=' + u.display.width.toFixed(3) + '×' + u.display.height.toFixed(3) + 'm' : ''),
            'ok');
      });

      socket.on('pose', (u) => {
        const a = avatars.get(u.id);
        if (!a) return;
        // master が WASD で動かしている最中は、対象 observer の自前 pose で上書きしない
        //   (= master 画面で avatar がカクつく原因だった)
        if (ROLE === 'master' && window.__masterOwnedAvatarId === u.id) {
          if (u.role) a.role = u.role;
          return;
        }
        a.grp.position.set(u.x, u.y, u.z);
        a.grp.quaternion.set(u.qx, u.qy, u.qz, u.qw);
        if (u.role) a.role = u.role;
        // 塗装色更新 (sprayer のランダム色・paint mode 変更が反映される)
        if (typeof u.c === 'string' && u.c) a.color = u.c;
        // observer に遷移した瞬間 server が entryTag を配信するので反映
        if (u.entryTag && a.entryTag !== u.entryTag) {
          a.entryTag = u.entryTag;
          rebuildClientSelect();
          log('entry tag: ' + a.entryTag + ' ← ' + u.id.substring(0,6), 'ok');
          if (u.id === myId) _syncMyEntryTagUI();
        }
      });
      // 自身の entryTag を #status の #my-entry-tag span に反映
      function _syncMyEntryTagUI() {
        const el = document.getElementById('my-entry-tag');
        if (!el) return;
        const a = (myId && avatars.get(myId)) || null;
        el.textContent = (a && a.entryTag) ? a.entryTag : '';
      }
      window.__syncMyEntryTagUI = _syncMyEntryTagUI;
      // ===== ペイントモード (master → camera 一括色変更) =====
      //   null | 'wood' | 'river' | 'sky' の 4 状態。camera ロールのクライアントは state.myColor を上書き
      const PAINT_MODE_COLORS = {
        wood:  '#1b5e20',   // 深緑
        river: '#008cdd',
        sky:   '#002044',
      };
      window.__currentPaintMode = null;
      socket.on('paintMode', (data) => {
        const mode = (data && data.mode) || null;
        window.__currentPaintMode = mode;
        if (ROLE === 'camera') {
          if (mode && PAINT_MODE_COLORS[mode]) {
            state.myColor = PAINT_MODE_COLORS[mode];
            state.myRole  = mode;
            log('paint mode → ' + mode + ' (color=' + state.myColor + ')', 'ok');
          } else {
            // 上書き解除 → ランダム色にリセット (ロールも解除)
            const _pal = ['#029ecc', '#ffce18', '#df2c1e'];
            state.myColor = _pal[Math.floor(Math.random() * _pal.length)];
            state.myRole  = null;
            log('paint mode cleared → random color=' + state.myColor, 'ok');
          }
        }
        if (ROLE === 'master' && typeof window.__syncMasterPaintButtons === 'function') {
          window.__syncMasterPaintButtons();
        }
      });
      // サーバーから自分の entryTag を受信した時に反映 (本人には broadcast('join') が届かないため)
      socket.on('selfEntryTag', (data) => {
        if (!data || !data.entryTag || !myId) return;
        const a = avatars.get(myId);
        if (a) {
          a.entryTag = data.entryTag;
          _syncMyEntryTagUI();
          if (typeof rebuildClientSelect === 'function') rebuildClientSelect();
          log('self entry tag → ' + data.entryTag, 'ok');
        }
      });

      // カスタムタグ (hole_test 等) の付与/解除を全クライアントで反映
      socket.on('avatarTag', (data) => {
        if (!data || typeof data.id !== 'string') return;
        const a = avatars.get(data.id);
        if (a) {
          a.customTags = Array.isArray(data.tags) ? data.tags.slice() : [];
        }
        rebuildClientSelect();
        // master: 選択中クライアントなら tag ボタンの表示を更新
        if (ROLE === 'master' && data.id === selectedClientId && window.__syncMasterTagButtons) {
          window.__syncMasterTagButtons();
        }
        // hole_test トグルは box 形状に影響 → 対象 observer avatar を rebuild
        if (a && a.role === 'observer' && data.tag === 'hole_test') {
          // self なら effectiveDisplaySize + SELF_FRUSTUM_DEPTH、他は保持中の display で再構築
          if (data.id === myId) {
            rebuildAvatarFrustum(myId, effectiveDisplaySize, SELF_FRUSTUM_DEPTH);
          } else {
            // 他 observer は最後に受信した display サイズを持たない場合があるため、
            // avatar 側の frustum サイズ (userData.__frustumParams) から復元
            const params = a.frustumLines && a.frustumLines.userData && a.frustumLines.userData.__frustumParams;
            const disp = params ? { width: params.W, height: params.H } : { width: 0.3, height: 0.2 };
            rebuildAvatarFrustum(data.id, disp);
          }
        }
        // plate1/plate2 タグ変更 → plate 可視化を更新
        if (data.tag === 'plate1' || data.tag === 'plate2') {
          if (typeof window.__syncPlateVisibility === 'function') window.__syncPlateVisibility();
        }
        // 自分自身のオブザーバーパネル UI (plate/面タグボタン、Off-Axis トグル) を更新
        if (data.id === myId) {
          if (typeof window.__syncObsPlateButtons === 'function') window.__syncObsPlateButtons();
          if (typeof window.syncObsOaBtn === 'function') window.syncObsOaBtn();
          // 案 α: /snap パネルから avatarTag snap=ON を受信した際、
          //   offaxis も連動 ON (平面モードの click 時連動と同等) + self-snap cache リセット
          if (data.tag === 'snap' && data.on === true) {
            if (!myDisplay.offaxis) {
              myDisplay.offaxis = true;
              try { socket.emit('displayConfig', { offaxis: true }); } catch (_) {}
              if (typeof window.syncObsOaBtn === 'function') window.syncObsOaBtn();
              log('[avatarTag recv] snap ON → offaxis 自動 ON (連動)', 'ok');
            }
            // _snapSelfCache をクリア → 次フレームの self-snap で新規 face 選択
            try { _snapSelfCache = null; } catch (_) {}
          }
          if (data.tag === 'snap' && data.on === false) {
            // snap OFF → offaxis も OFF (平面モード連動と同等)
            if (myDisplay.offaxis) {
              myDisplay.offaxis = false;
              try { socket.emit('displayConfig', { offaxis: false }); } catch (_) {}
              if (typeof window.syncObsOaBtn === 'function') window.syncObsOaBtn();
              log('[avatarTag recv] snap OFF → offaxis 自動 OFF (連動)', 'ok');
            }
            // snap OFF → A/F 強制面も OFF (仕様 2 = C 連動)
            if (window.__forcedSnapFace) {
              window.__forcedSnapFace = null;
              if (typeof window.__syncObsSnapFaceButtons === 'function') window.__syncObsSnapFaceButtons();
              log('[avatarTag recv] snap OFF に連動して A/F 強制面 → OFF', 'ok');
            }
          }
        }
        log('avatarTag: ' + data.id.substring(0,6) + ' ' + data.tag + ' = ' + (data.on ? 'ON' : 'OFF'), 'ok');
      });

      // シーンオブジェクト (光源等) の生成 / 更新 を受信
      socket.on('sceneObjectCreated', (o) => {
        if (!o || !o.id) return;
        if (sceneLightObjects.has(o.id)) return; // 冪等
        makeSceneObject(o);
        log('sceneObject created: ' + o.id + ' tags=[' + (o.tags||[]).join(',') + ']', 'ok');
        // master: 選択済なら intensity スライダーを反映
        if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();
        rebuildClientSelect();
      });
      socket.on('sceneObjectUpdated', (data) => {
        if (!data || !data.id) return;
        updateSceneObjectConfig(data.id, data.config);
        if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();
      });
      // シーンオブジェクトの位置更新 (master が WASD/QE で移動)
      socket.on('sceneObjectPose', (data) => {
        if (!data || !data.id) return;
        const rec = sceneLightObjects.get(data.id);
        if (!rec) return;
        // ローカルで送信済みの位置は上書きしない ( _selfMovingObjId 中は skip )
        if (window.__selfMovingObjId === data.id) return;
        if (typeof data.x === 'number') rec.grp.position.x = data.x;
        if (typeof data.y === 'number') rec.grp.position.y = data.y;
        if (typeof data.z === 'number') rec.grp.position.z = data.z;
      });
      // space3 グローバル環境光 (light タグ PointLight とは別系統): master スライダー変更 → 全クライアント配信
      socket.on('sceneAmbient', (data) => {
        if (window.__sceneMode === 'sphere') return;   // 球体モード中は平面光源制御を無視 (背景書換えも含む)
        if (!data || typeof data.intensity !== 'number') return;
        const v = Math.max(0, Math.min(1, data.intensity));
        // ambient の実効値を 0.75 で capping: linear tone mapping 下で ambient=1 だと
        //   lit area (ambient+dirLight=1.35) も shadow area (ambient=1.0) も 1.0 に clamp され
        //   影が完全に消える。0.75 で止めることで常に dirLight 分の輝度差を確保 → 影が残る。
        //   背景/フォグ色はスライダー値 v をそのまま使うので「背景も最大白」の挙動は維持。
        // 常に全クライアントで適用 (theme 判定は削除、master の調整が他クライアントに即時反映)
        if (sceneAmbient) sceneAmbient.intensity = v;
        if (_gridLightUni) _gridLightUni.uAmbient.value = v;
        if (scene.background && scene.background.isColor) scene.background.setRGB(v, v, v);
        if (scene.fog && scene.fog.color) scene.fog.color.setRGB(v, v, v);
        if (window.__syncMasterAmbientSlider) window.__syncMasterAmbientSlider(v);
      });
      // 平行光源 (DirectionalLight) 強度 (0-3): master スライダー変更 → 全クライアント配信
      socket.on('sceneDirLight', (data) => {
        if (!data || typeof data.intensity !== 'number') return;
        const v = Math.max(0, Math.min(3, data.intensity));
        if (dirLight) dirLight.intensity = v;
        if (_gridLightUni) _gridLightUni.uDirIntensity.value = v;
        if (window.__syncMasterDirSlider) window.__syncMasterDirSlider(v);
      });
      // PointLight 強度 (0-5)
      socket.on('scenePointLight', (data) => {
        if (!data || typeof data.intensity !== 'number') return;
        const v = Math.max(0, Math.min(5, data.intensity));
        if (point) point.intensity = v;
        if (_gridLightUni) _gridLightUni.uPointIntensity.value = v;
        if (window.__syncMasterPointSlider) window.__syncMasterPointSlider(v);
      });

      socket.on('leave', (u) => {
        const a = avatars.get(u.id);
        if (a) {
          _removeAvatarSelectables(a);
          _disposeAvatarSubMeshes(a);
          scene.remove(a.grp);
          avatars.delete(u.id);
        }
        _removeAimIndicator(u.id);   // 照準リングも破棄
        rebuildClientSelect();
        log('leave: ' + u.id.substring(0, 6));
      });

      socket.on('displayConfig', (data) => {
        if (!data || !data.id) return;
        // 対象が自分ならローカル state 更新
        if (data.id === myId && data.display) {
          if (typeof data.display.offaxis === 'boolean') myDisplay.offaxis = data.display.offaxis;
          if (typeof data.display.width === 'number') myDisplay.width = data.display.width;
          if (typeof data.display.height === 'number') myDisplay.height = data.display.height;
          if (typeof data.display.yaw === 'number') myDisplay.yaw = data.display.yaw;
          if (typeof data.display.pitch === 'number') myDisplay.pitch = data.display.pitch;
          if (typeof data.display.roll === 'number') myDisplay.roll = data.display.roll;
          syncObsOaBtn();
        }
        // observer avatar の frustum を新しい display サイズで再構築 (self / 他 いずれも)
        if (data.display) {
          rebuildAvatarFrustum(data.id, data.display);
        }
        // master パネル: 選択中クライアントの表示更新
        if (ROLE === 'master' && data.id === selectedClientId) {
          syncMasterOaBtn(data.display);
        }
      });

      // 移動 Box の ownership transfer (grab した時の宣言、全クライアントに配信)
      socket.on('cubeOwnership', (data) => {
        if (!data || typeof data.name !== 'string') return;
        const c = movableCubes.find((m) => m.name === data.name);
        if (!c) return;
        c.userData.ownerId = (typeof data.owner === 'string') ? data.owner : null;
        // 他人がオーナーになった時、自分のローカル物理はリセット (競合防止)
        if (c.userData.ownerId !== myId) {
          c.userData.vel.set(0, 0, 0);
          c.userData.angVel.set(0, 0, 0);
          c.userData.sleeping = false;   // 以後 receive で描画
        }
      });

      // 掴み状態の全視点同期 (rope 可視化用) — ownership とは独立
      //   data = { name, heldBy } : heldBy は socket id (null で release)
      socket.on('cubeHold', (data) => {
        if (!data || typeof data.name !== 'string') return;
        const c = movableCubes.find((m) => m.name === data.name);
        if (!c) return;
        c.userData.heldBy = (typeof data.heldBy === 'string') ? data.heldBy : null;
      });

      // Opacity 同期: data = { name, opacity (0-1) }
      socket.on('cubeOpacity', (data) => {
        if (!data || typeof data.name !== 'string' || typeof data.opacity !== 'number') return;
        const c = movableCubes.find((m) => m.name === data.name);
        if (!c) return;
        const o = Math.max(0, Math.min(1, data.opacity));
        c.userData.opacity = o;
        if (Array.isArray(c.material)) c.material.forEach((m) => { m.opacity = o; });
        else if (c.material) c.material.opacity = o;
      });

      // 移動 Box の質量更新 (master スライダー由来、全クライアントで共有)
      socket.on('cubeMass', (data) => {
        if (!data || typeof data.name !== 'string' || typeof data.mass !== 'number') return;
        const c = movableCubes.find((m) => m.name === data.name);
        if (!c) return;
        c.userData.mass = Math.max(0.01, Math.min(1000, data.mass));
        if (window.__syncMasterMassInput) window.__syncMasterMassInput();
      });

      // 他クライアントからの objectPose (cube1..4 の位置更新)
      //   selectables に登録された name 一致する Mesh の position を反映
      //   ・ローカルで drag 中 (observer/master) は無視 (自身がオーナー)
      //   ・ローカルで grab 中 (camera) は無視 (自身がオーナー)
      //   ・その他は受信位置を採用 + 速度をリセット (物理は他者の emit が優先)
      socket.on('objectPose', (data) => {
        if (!data || typeof data.name !== 'string') return;
        const target = selectables.find((m) => m && m.name === data.name);
        if (!target) return;
        if (selectedObject === target && window.__cubeDragActive) return;
        if (_heldCube === target) return;
        // objectPose では ownership を変更しない (別イベント cubeOwnership で管理)
        if (typeof data.x === 'number') target.position.x = data.x;
        if (typeof data.y === 'number') target.position.y = data.y;
        if (typeof data.z === 'number') target.position.z = data.z;
        if (typeof data.qx === 'number' && typeof data.qw === 'number') {
          target.quaternion.set(data.qx, data.qy || 0, data.qz || 0, data.qw);
        }
        // 受信で強制上書きされたので、ローカル物理速度/角速度をリセット + sleep も解除
        //   (このクライアントは非オーナーとして受信位置だけを描画する、物理は走らない)
        if (target.userData && target.userData.vel)    target.userData.vel.set(0, 0, 0);
        if (target.userData && target.userData.angVel) target.userData.angVel.set(0, 0, 0);
        if (target.userData) {
          target.userData.sleeping = false;
          target.userData.restFrames = 0;
        }
      });

      socket.on('moveConfig', (data) => {
        if (!data || typeof data.sensitivity !== 'number') return;
        moveSensitivity = Math.max(5, Math.min(500, data.sensitivity));
        const inp = document.getElementById('m-move-sens');
        const dirty = window.__mIsDirty || (() => false);
        if (inp && document.activeElement !== inp && !dirty('m-move-sens')) inp.value = moveSensitivity;
        const cur = document.getElementById('m-move-sens-current');
        if (cur) cur.textContent = moveSensitivity;
        log('move sensitivity → ' + moveSensitivity + ' px/m', 'ok');
      });

      socket.on('fogConfig', (data) => {
        if (!data || !scene.fog) return;
        // Plan B: linear Fog に変更済み。旧 density プロパティは無視し、near/far のみ適用
        //   互換: data.density が送られても scene.fog.density に反映しない (型エラー防止)
        if (typeof data.near === 'number' && isFinite(data.near)) {
          scene.fog.near = Math.max(0, data.near);
        }
        if (typeof data.far === 'number' && isFinite(data.far)) {
          scene.fog.far = Math.max(scene.fog.near + 1, data.far);
        }
        if (false && typeof data.density === 'number' && isFinite(data.density)) {
          // 旧 FogExp2 パス (無効化、将来再有効化する場合のため残置)
          scene.fog.density = Math.max(0, Math.min(1, data.density));
          // master パネルの入力欄と現在値表示を同期 (dirty 中は上書きしない)
          const inp = document.getElementById('m-fog-density');
          const dirty = window.__mIsDirty || (() => false);
          if (inp && document.activeElement !== inp && !dirty('m-fog-density')) inp.value = scene.fog.density.toFixed(3);
          const cur = document.getElementById('m-fog-current');
          if (cur) cur.textContent = scene.fog.density.toFixed(3);
          log('fog density → ' + scene.fog.density.toFixed(3), 'ok');
        }
      });

      // space2 専用スプレー受信: 731c679 の即処理パターンを復元 (rAF coalesce を廃止)。
      //   塗装 (paintRT) は _applyPaintTo を直接呼出し。mode spawn 分散生成も同時に実行。
      //   payload に world 座標 (wx/wy/wz) + 法線 (nx/ny/nz) + world radius (wr) が含まれるので
      //   送信元と同じ入力で各クライアントが独立に _pushPaintHit を走らせられる。
      function _applyRemoteSpray(data) {
        if (!data || typeof data.u !== 'number' || typeof data.v !== 'number') return;
        if (!data.tgt) return;
        // 案 X: camera + 効果2 中は他端末からの塗装・mode spawn も一切処理しない
        if (_isCameraUIMode()) return;
        // 球体モード中は既存 paint2 / spray2 を完全無効化 (専用 sphere paint 機構に委譲)
        if (window.__sceneMode === 'sphere') return;
        const mesh = _paintables.get(data.tgt);
        if (!mesh) return;
        const rt = mesh.userData.paintRT; if (!rt) return;
        const color = (typeof data.c === 'string') ? ('#' + data.c) : '#ffffff';
        const uvR = (typeof data.r === 'number') ? data.r : 0.01;
        _applyPaintTo(rt, data.u, data.v, uvR, color, data.s);
        if (typeof data.wx === 'number' && typeof data.nx === 'number') {
          _pushPaintHit(
            { x: data.wx, y: data.wy, z: data.wz },
            { x: data.nx, y: data.ny, z: data.nz },
            (typeof data.wr === 'number') ? data.wr : 0.1,
            data.c,
            (typeof data.role === 'string') ? data.role : null
          );
        }
      }
      // 単発 spray2 ─ 731c679 と同じ即処理
      socket.on('spray2', _applyRemoteSpray);
      // 旧 spray2Batch (後方互換、他端末がバッチ送信してきた場合用) ─ 即処理ループ
      socket.on('spray2Batch', (list) => {
        if (!Array.isArray(list)) return;
        for (const d of list) _applyRemoteSpray(d);
      });
      // 履歴 (初回接続時の既存塗り再現): 731c679 と同じく _applyRemoteSpray に直接流す。
      //   新規接続時に 2万件の履歴から mode spawn が同時再生成されると初期負荷が大きいため、
      //   履歴 payload には world 座標が含まれない前提とし、_pushPaintHit は実質スキップされる。
      socket.on('sprayBatch2', (list) => {
        if (!Array.isArray(list)) return;
        for (const d of list) _applyRemoteSpray(d);
      });
      // space2 専用アトラスリセット
      socket.on('resetAtlas2', () => {
        _clearAllPaintables();
        _clearAllModeSpawn();
        log('atlas cleared (space2)', 'ok');
      });

      // ペイントモード派生オブジェクト発生 (wood/river/sky) は分散生成に移行済。
      // サーバー側の modeSpawn / modeOverwrite / resetModeSpawn 関連は Phase 2 で完全削除。

      // /space2/youtube や将来の子クライアントが emit する siteAction を受信
      //   → 床面 radial wave pulse + 効果 11 街並み色伝播を発火
      //   → cube-spawn/speed/despawn で動画立方体プール制御
      socket.on('siteAction', (data) => {
        if (!data || typeof data !== 'object') return;
        try {
          const act = (typeof data.action === 'string') ? data.action : '?';
          // 動画立方体プール連動 (優先ハンドリング、他エフェクトと独立)
          if (act === 'cube-spawn') {
            // videoId から決定論的に色を決定 → radial pulse と BandWave 両方で共通使用
            const vid = (typeof data.target === 'string') ? data.target : '';
            const colorHex = (typeof window.__radialColorFromVideoId === 'function')
              ? window.__radialColorFromVideoId(vid)
              : 0xffffff;
            // cube をスポーン後、その BandWave uColor を同じ色に上書き
            if (typeof window.__videoCubeSpawn === 'function') {
              window.__videoCubeSpawn(data, colorHex);
            }
            // radial wave も同色で発火 (ランダムではなく videoId 連動)
            if (typeof window.__fireRadialPulse === 'function') {
              window.__fireRadialPulse(colorHex);
            }
          } else if (act === 'cube-speed' && typeof window.__videoCubeSpeed === 'function') {
            window.__videoCubeSpeed(data);
          } else if (act === 'cube-despawn' && typeof window.__videoCubeDespawn === 'function') {
            window.__videoCubeDespawn(data);
          } else if (act === 'youtube-enter') {
            // /youtube 入室 → サーバー側で座標計算 + broadcast するためクライアントは何もしない
            //   (以前は master 分岐があったが、master 不在時に機能しない問題を解消)
          } else if (act === 'tree-spawn-sphere') {
            // 全クライアント: サーバー計算の絶対座標 + treeId を受信してプール配置
            if (data && data.kind === 'random') {
              log('[random-tree-recv] treeId=' + (data.treeId || '(none)'), 'ok');
            }
            // 案 A: 接続直後 3 秒の resync 期間中は signInTime をローカルで Date.now() に上書き
            //   (リロード前の古い値を保持させず、観測者視点の "リロード時刻" に揃える)
            if (data && window.__resyncWindowUntil && Date.now() < window.__resyncWindowUntil) {
              data.signInTime = Date.now();
            }
            if (typeof window.__sphVideoTreeSpawn === 'function') window.__sphVideoTreeSpawn(data);
          } else if (act === 'tree-fade-out') {
            // /youtube 側の通信切断 → サーバーから該当 treeId の fade-out 指令
            if (typeof window.__sphVideoTreeFadeOutById === 'function') window.__sphVideoTreeFadeOutById(data.treeId);
          } else if (act === 'tree-time-update') {
            // /youtube 再生中の時間経過 → 該当 tree のパネル #1 を更新
            try {
              const tid = data.treeId;
              const ct = Number(data.currentPlayTime) || 0;
              const t = _sphVideoTrees.find((x) => x.treeId === tid && (x.state === 'fade-in' || x.state === 'active'));
              if (t && t.panelPlay) {
                t.currentPlayTime = ct;
                // フォーマット: +M:SS (経過秒) のみ
                const total = Math.floor(ct);
                const mm = Math.floor(total / 60);
                const ss = total % 60;
                const txt = '+' + mm + ':' + String(ss).padStart(2, '0');
                t.panelPlay.draw(txt);
                t.panelPlay.mesh.visible = true;
              }
            } catch (_) {}
          } else if (act === 'video-play-state') {
            // 動画 play/pause 状態 → 該当 videoId の tree.pulse を play/pause
            const vid = (typeof data.target === 'string') ? data.target : '';
            if (data.playing === true && typeof window.__sphVideoTreePlayById === 'function') {
              window.__sphVideoTreePlayById(vid);
            } else if (data.playing === false && typeof window.__sphVideoTreePauseById === 'function') {
              window.__sphVideoTreePauseById(vid);
            }
          } else if (act === 'tree-paint-state') {
            // 球面侵食塗り: サーバーからの paint state (treeId, vid, playing, accumPlayMs)
            const treeId = (typeof data.treeId === 'string') ? data.treeId : '';
            const vid = (typeof data.target === 'string') ? data.target : '';
            const playing = (data.playing === true);
            const accMs = (typeof data.accumPlayMs === 'number') ? data.accumPlayMs : 0;
            if (treeId && typeof window.__sphVideoTreePaintStateUpdate === 'function') {
              window.__sphVideoTreePaintStateUpdate(treeId, vid, playing, accMs);
            }
          } else if (act === 'yt-comment') {
            // Q2: サーバー付与の treeId + commentId で tree.addComment 呼出
            const treeId = (typeof data.treeId === 'string') ? data.treeId : '';
            const cid = (typeof data.commentId === 'string') ? data.commentId : '';
            log('[yt-comment-recv] treeId=' + treeId + ' cid=' + cid + ' sceneMode=' + window.__sceneMode, 'ok');
            if (treeId && cid && typeof window.__sphVideoTreeAddComment === 'function') {
              window.__sphVideoTreeAddComment(treeId, cid);
            }
            // Pop sound 再生 (STYLE トグル ON 時のみ、観測者/マスターのみ発音)
            if (treeId && cid && window.__commentPopSoundOn === true && (ROLE === 'observer' || ROLE === 'master')) {
              try { window.__playCommentPop && window.__playCommentPop(); } catch (_) {}
            }
          } else if (act === 'yt-reply') {
            // Q2: サーバー付与の treeId + replyId + parent で tree.addReply 呼出
            const treeId = (typeof data.treeId === 'string') ? data.treeId : '';
            const rid = (typeof data.replyId === 'string') ? data.replyId : '';
            const parent = (typeof data.parent === 'string') ? data.parent : '';
            log('[yt-reply-recv] treeId=' + treeId + ' rid=' + rid + ' parent=' + parent, 'ok');
            if (treeId && rid && parent && typeof window.__sphVideoTreeAddReply === 'function') {
              window.__sphVideoTreeAddReply(treeId, parent, rid);
            }
          } else if (act === 'channel-subscribe') {
            // チャンネル登録 (新規 ON) → 原点から orange radial wave
            if (typeof window.__fireRadialPulse === 'function') {
              window.__fireRadialPulse(0xf97316);
            }
          } else if (act === 'channel-like' || act === 'x-like' || act === 'x-repost') {
            // Q5=a: 原点 radial 削除。該当 Tree の ripple を指定色で 1 周期フラッシュ
            //   Q6=a: treeId 未付与 (Tree 未スポーン) の場合は何もしない
            const tid = (typeof data.treeId === 'string') ? data.treeId : '';
            const col = (typeof data.color  === 'number') ? data.color  : null;
            if (tid && col !== null && typeof window.__sphVideoTreeFlashRipple === 'function') {
              window.__sphVideoTreeFlashRipple(tid, col);
            }
          } else if (act === 'info360-post' && typeof window.__info360OnPost === 'function') {
            // 効果15 ライブ投稿 — payload から新しい投稿テクスチャを生成して即スポーン
            window.__info360OnPost(data.payload);
          } else if (act === 'video-select' || act === 'recommendation-select') {
            // 動画選択系は cube-spawn が同時に来るので radial は skip (色の二重発火回避)
          } else {
            // logo-tap, chip, nav, search, scroll, generic 等: ランダム色で radial wave 発火
            if (typeof window.__fireRadialPulse === 'function') {
              window.__fireRadialPulse();
            }
          }
          const cid = (typeof data.clientId === 'string') ? data.clientId.slice(0, 6) : '?';
          const site = (typeof data.site === 'string') ? data.site : '?';
          log('[site-act] ' + site + '/' + act + ' from=' + cid, 'ok');
        } catch (err) {
          log('[site-act] handler err: ' + err.message, 'err');
        }
      });
      // 旧 'resetSpace' (space3 由来) は購読しない — space3 のリセットが space2 に波及しないようにするため。
      // space2 独自のアトラスリセットは 'resetAtlas2' ハンドラ側で実施。

      // 検証用トグル (effect1..3) の全クライアント同期
      //   ・window.__effect[n] を上書き
      // 効果15 情報空間360 設定共有: 接続直後 + 変更時に受信
      socket.on('info360Config', (data) => {
        if (typeof window.__info360OnConfig === 'function') window.__info360OnConfig(data);
      });

      // シーンモード受信 — 'sphere' | 'plane'
      socket.on('sceneMode', (data) => {
        const m = (typeof data === 'string') ? data : (data && data.mode);
        if (m !== 'sphere' && m !== 'plane') return;
        if (typeof window.__setSceneMode === 'function') {
          window.__setSceneMode(m);
        }
        // URL プリセット: sphere モード遷移完了のタイミングで apply を試行 (Q4=③)
        if (m === 'sphere' && typeof window.__tryApplyUrlPreset === 'function') {
          setTimeout(() => window.__tryApplyUrlPreset(), 50);   // _setSceneMode が完了する少し後
        }
        // マスターパネルボタン見た目を同期
        const sphBtn = document.getElementById('m-mode-sphere');
        const plnBtn = document.getElementById('m-mode-plane');
        if (sphBtn) {
          sphBtn.textContent = '球体モード (' + (m === 'sphere' ? 'ON' : 'OFF') + ')';
          sphBtn.style.background = (m === 'sphere') ? '#22c55e' : '#475569';
          sphBtn.style.color = (m === 'sphere') ? '#052e16' : 'white';
        }
        if (plnBtn) {
          plnBtn.textContent = '平面モード (' + (m === 'plane' ? 'ON' : 'OFF') + ')';
          plnBtn.style.background = (m === 'plane') ? '#22c55e' : '#475569';
          plnBtn.style.color = (m === 'plane') ? '#052e16' : 'white';
        }
      });

      // ============================================================
      // URL プリセット適用機構 (Q4=③ イベント駆動 + フラグ)
      //   条件: sphere mode active + URL_PRESET に有効な指定あり + 未適用
      //   実行内容:
      //     1) __forcedSnapFace セット (face 面)
      //     2) __syncObsSnapFaceButtons() で UI 同期
      //     3) __setSphOverview('preset', {forcedFace, snap:true, offaxis:true}) で priorSnapState 注入 + overview ON
      //     4) 1 回限り pointerdown リスナー (canvas) → overview OFF 発火 → 600ms アニメ → snap+offaxis 復元
      //     5) fullscreen=1 の場合、1 回限り keydown Enter リスナー → requestFullscreen()
      // ============================================================
      let _urlPresetApplied = false;
      window.__tryApplyUrlPreset = function() {
        if (_urlPresetApplied) return;
        if (typeof URL_PRESET === 'undefined' || !URL_PRESET) return;
        if (!_sphWorld || !_sphWorld.active) return;
        // どちらか指定なしなら適用不要
        if (!URL_PRESET.snapFaceName && !URL_PRESET.overview && !URL_PRESET.fullscreen) {
          _urlPresetApplied = true;   // noop
          return;
        }
        _urlPresetApplied = true;
        log('[URL preset] apply: snapFace=' + URL_PRESET.snapFaceLabel
          + ' overview=' + URL_PRESET.overview + ' fullscreen=' + URL_PRESET.fullscreen, 'ok');
        // 1. 強制 snap face セット + UI 同期
        if (URL_PRESET.snapFaceName) {
          window.__forcedSnapFace = URL_PRESET.snapFaceName;
          if (typeof window.__syncObsSnapFaceButtons === 'function') {
            try { window.__syncObsSnapFaceButtons(); } catch (_) {}
          }
        }
        // 2. overview preset (priorSnapState 注入)
        if (URL_PRESET.overview) {
          window.__setSphOverview('preset', {
            forcedFace: URL_PRESET.snapFaceName || null,
            snap:    !!URL_PRESET.snapFaceName,
            offaxis: !!URL_PRESET.snapFaceName,
          });
          // 1 回限り pointerdown → overview OFF トリガー
          const canvas = (typeof renderer !== 'undefined' && renderer && renderer.domElement) ? renderer.domElement : null;
          if (canvas) {
            const onFirstClick = function(ev) {
              canvas.removeEventListener('pointerdown', onFirstClick, true);
              window.__urlOverviewLocked = false;   // ロック解除 (以降 styleConfig.sphOverview を尊重)
              log('[URL preset] canvas click → overview OFF (snap 復帰)', 'ok');
              if (typeof window.__setSphOverview === 'function') window.__setSphOverview(false);
            };
            canvas.addEventListener('pointerdown', onFirstClick, true);   // capture 段階で最初に拾う
          }
        }
        // 3. Enter キー 全画面化は共通挙動として常時 ON (親 window keydown ハンドラ + iframe 転送側で実装済)
        //    URL_PRESET.fullscreen は旧仕様との互換性で残置、挙動は同じ (常時 ON)
        // 4. BGM 自動 ON (A 面専用 = snapFace=A + overview + fullscreen の URL)
        //    + コメント Pop サウンドも同じ条件でローカルのみ強制 ON (サーバ state 非変更、他クライアント非影響)
        if (URL_PRESET.snapFaceLabel === 'A' && URL_PRESET.overview && URL_PRESET.fullscreen) {
          if (typeof _bgm !== 'undefined' && _bgm) {
            _bgm.setEnabled(true);
            log('[URL preset] BGM 自動 ON (A 面限定、ユーザジェスチャで再生開始)', 'ok');
          }
          // Comment Pop サウンド: ローカルフラグのみ true 化 (サーバ emit なし → 他クライアントに影響なし)
          //   __urlCommentPopLocked = true で以降の styleConfig broadcast から保護
          window.__commentPopSoundOn = true;
          window.__urlCommentPopLocked = true;
          log('[URL preset] Comment Pop サウンド ローカル ON', 'ok');
        }
      };

      // /home サインイン通知 — overview モード ON 中なら解除 (クリックと同等の挙動)
      //   URL プリセット由来の overview (__urlOverviewLocked=true) も解除される
      socket.on('home-signin', (data) => {
        try {
          const overviewOn = !!(_sphWorld && _sphWorld.active && _sphWorld.mode === 1);
          if (!overviewOn) return;
          window.__urlOverviewLocked = false;
          if (typeof window.__setSphOverview === 'function') {
            window.__setSphOverview(false);
          }
          log('[home-signin recv] overview 解除 (userToken=' + (data && data.userToken ? data.userToken.slice(0,8) : '-') + ')', 'ok');
        } catch (e) {
          log('[home-signin recv] error: ' + (e && e.message), 'err');
        }
      });

      // Landscape config (rock/grass/river 面積比率 + 河川パラメータ) を受信して反映
      socket.on('landscapeConfig', (data) => {
        try {
          if (typeof _landscape !== 'undefined' && _landscape && _landscape.applyFromConfig) {
            _landscape.applyFromConfig(data);
          }
        } catch (e) {
          if (typeof log === 'function') log('[landscapeConfig recv] error: ' + (e && e.message), 'err');
        }
      });

      // STYLE タブ (snap-panel) から送られる styleConfig を反映
      //   { floorOpacity: 0..1, fixedCubePaused: bool } 形式。将来色制御等を追加予定
      socket.on('styleConfig', (data) => {
        if (!data || typeof data !== 'object') return;
        if (typeof data.floorOpacity === 'number' && typeof window.__setFloorOpacity === 'function') {
          window.__setFloorOpacity(data.floorOpacity);
        }
        if (typeof data.fixedCubePaused === 'boolean' && typeof window.__setFixedCubePaused === 'function') {
          window.__setFixedCubePaused(data.fixedCubePaused);
        }
        if (typeof data.sphRadius === 'number' && typeof window.__setSphRadius === 'function') {
          window.__setSphRadius(data.sphRadius);
        }
        if (typeof data.sphFov === 'number' && typeof window.__setSphFov === 'function') {
          window.__setSphFov(data.sphFov);
        }
        if (typeof data.sphOverview === 'boolean' && typeof window.__setSphOverview === 'function'
            && !window.__urlOverviewLocked) {
          window.__setSphOverview(data.sphOverview);
        }
        if (typeof data.sphGrowth === 'number' && typeof window.__setSphGrowth === 'function') {
          window.__setSphGrowth(data.sphGrowth);
        }
        if (typeof data.sphBranching === 'number' && typeof window.__setSphBranching === 'function') {
          window.__setSphBranching(data.sphBranching);
        }
        // 球面侵食塗り: 共通色上書き (null = リセット、数値 hex = 統一色)
        if ((data.sphPaintColorOverride === null || typeof data.sphPaintColorOverride === 'number') &&
            typeof window.__setSphPaintColorOverride === 'function') {
          window.__setSphPaintColorOverride(data.sphPaintColorOverride);
        }
        // コメント pop sound トグル同期 (観測者/マスター側で yt-comment 受信時に発音)
        //   URL プリセットでローカル ON 済なら styleConfig 受信を無視 (他クライアント操作による OFF 化を防ぐ)
        if (typeof data.commentPopSound === 'boolean' && !window.__urlCommentPopLocked) {
          window.__commentPopSoundOn = data.commentPopSound;
        }
        // BGM 音量同期 (STYLE スライダー)
        if (typeof data.bgmVolume === 'number' && typeof _bgm !== 'undefined' && _bgm) {
          _bgm.setVolume(data.bgmVolume);
        }
        // Dim 効果 (全体照明低下 + TreeVoxel emissive) 同期
        if (typeof window.__setSphDim === 'function') {
          const opts = {};
          if (typeof data.sphDimLevel   === 'number')  opts.level   = data.sphDimLevel;
          if (typeof data.sphDimEnabled === 'boolean') opts.enabled = data.sphDimEnabled;
          if (opts.level !== undefined || opts.enabled !== undefined) window.__setSphDim(opts);
        }
        // 案D: BOOST 3 種 (草 / 岩 / Tree Pulse)
        try {
          if (typeof data.landscapeGrassBoost === 'number' && _landscape && _landscape._lrGrassRefs) {
            _landscape._lrGrassRefs.boost.value = Math.max(0, Math.min(5, data.landscapeGrassBoost));
          }
          if (typeof data.landscapeRockBoost  === 'number' && _landscape && _landscape._lrRockRefs) {
            _landscape._lrRockRefs.boost.value  = Math.max(0, Math.min(5, data.landscapeRockBoost));
          }
          if (typeof data.treePulseBoost === 'number' && typeof window.__setTreePulseBoost === 'function') {
            window.__setTreePulseBoost(data.treePulseBoost);
          }
        } catch (_) {}
      });

      // 窓枠グリッド自動生成 seed 受信 (入室時 1 回、全ロール共通)
      //   サーバーの frameSeed を元に Perlin + 連結化で _openMask を生成し frame を再構築
      socket.on('frameSeed', (data) => {
        if (!data || typeof data.seed !== 'number') return;
        if (typeof _generateAutoMask !== 'function' || typeof _openMask === 'undefined') return;
        const mask = _generateAutoMask(data.seed);
        // 効果12 (窓枠スケルトン) ON 中: 画面表示は外周 1 セル残しのまま維持し、
        //   退避側 (_effect12SavedMask) だけ新 seed の結果に差替える。
        //   効果12 OFF 時に復元された時、この新 seed のマスクが現れる。
        if (typeof window.__effect12IsOn === 'function' && window.__effect12IsOn()) {
          if (typeof window.__effect12UpdateSaved === 'function') {
            window.__effect12UpdateSaved(mask);
          }
        } else {
          for (let r = 0; r < FRAME_GRID_ROWS; r++) {
            for (let c = 0; c < FRAME_GRID_COLS; c++) {
              _openMask[r][c] = !!(mask[r] && mask[r][c]);
            }
          }
          if (typeof _rebuildFrame === 'function') {
            _rebuildFrame(_lastFrameAspect || (window.innerWidth / window.innerHeight));
          }
        }
        // master のグリッドエディタ UI も同期更新
        if (typeof window.__refreshFrameGridEditorUI === 'function') {
          window.__refreshFrameGridEditorUI();
        }
        // #status の my-frame-seed span に seed を表示 (hex)
        const _seedEl = document.getElementById('my-frame-seed');
        if (_seedEl) _seedEl.textContent = 'seed:0x' + (data.seed >>> 0).toString(16).toUpperCase().padStart(8, '0');
      });

      //   ・master はボタン UI を同期 (dirty なし、サーバー値が真)
      //   ・camera + effect1 の場合は空間表示モード (AR / VR) を即時切替
      socket.on('effectState', (data) => {
        if (!data || typeof data !== 'object') return;
        const n = data.effect;
        if (n !== 1 && n !== 2 && n !== 3 && n !== 4 && n !== 5 && n !== 6 && n !== 7 && n !== 8 && n !== 9 && n !== 10 && n !== 11 && n !== 12 && n !== 13 && n !== 14 && n !== 15 && n !== 16 && n !== 17) return;
        const on = !!data.on;
        window.__effect = window.__effect || { 1: false, 2: false, 3: false, 4: false, 5: false, 6: false, 7: false, 8: false, 9: false, 10: false, 11: false, 12: false, 13: false, 14: false, 15: false, 16: false, 17: false };
        window.__effect[n] = on;
        // master UI 同期 (ボタン見た目を on/off に合わせる)
        if (ROLE === 'master') {
          const btn = document.getElementById('m-effect-' + n);
          if (btn) {
            btn.dataset.on = on ? '1' : '0';
            const _lbl = (n === 3) ? '効果3 (影)'
                       : (n === 4) ? '効果4 (魚)'
                       : (n === 7) ? '効果7 (窓枠)'
                       : ('効果' + n);
            btn.textContent = _lbl + ': ' + (on ? 'ON' : 'OFF');
            btn.style.background = on ? '#22c55e' : '#475569';
            btn.style.color = on ? '#052e16' : 'white';
          }
        }
        // 効果1: モード派生オブジェクト発生 (wood/river/sky) のマスタースイッチ
        //        OFF の間はスプレー塗装のみ、ネット経路に modeSpawn/modeOverwrite 系は乗らない
        // 効果2: スマホ UI モード (camera role のみ)。ON の間 3D シーン描画をスキップし、
        //        1cm×1cm グリッド背景 + スプレーボタンのみを表示。
        //        塗装状況や他オブジェクトは camera 視点から非表示。
        // 効果3: シャドウ ON/OFF — renderer.shadowMap + dirLight.castShadow + 全マテリアル再コンパイル
        // 効果4: 魚オブジェクトの表示・周回アニメ ON/OFF
        // ===== 球体モード時: 平面効果のビジュアル適用をスキップ (状態 __effect[n] は保存済み) =====
        //   案A: 平面効果ハンドラが scene オブジェクトの visibility を書き換えないよう抑止
        //   平面モード復帰時には _setSceneMode('plane') が __sphPriorVisible から復元する
        if (window.__sceneMode === 'sphere') {
          log('[sceneMode=sphere] 効果' + n + ' の適用をスキップ (状態は保存)', 'warn');
          return;
        }
        if (n === 2) {
          // body class を切替 (CSS 側で canvas 非表示 + grid overlay 表示)
          // camera role 以外では見た目に差は出ないが、フラグは全端末で共通化しておく
          document.body.classList.toggle('camera-ui-mode', on && ROLE === 'camera');
          // camera: 効果2 ON と同時に UI 除去 (ui-hidden) を発火
          //   → status / observer-panel / master-panel / log が非表示、
          //      body.is-camera.ui-hidden #phone-spray-btn で丸ボタンが大きく表示される
          if (ROLE === 'camera') {
            document.body.classList.toggle('ui-hidden', !!on);
          }
          log('スマホ UI モード (効果2) ' + (on ? 'ON' : 'OFF') + ' (role=' + ROLE + ')', 'ok');
        }
        if (n === 3) {
          renderer.shadowMap.enabled = on;
          renderer.shadowMap.type = THREE.PCFSoftShadowMap;
          dirLight.castShadow = on;
          // shadow の有効化/無効化はシェーダー path を変えるので全マテリアルを再コンパイル
          scene.traverse((obj) => {
            if (!obj.material) return;
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach((m) => { if (m) m.needsUpdate = true; });
          });
          log('shadow ' + (on ? 'ON' : 'OFF') + ' (effect3)', 'ok');
        }
        if (n === 4) {
          // 魚オブジェクトの可視トグル (更新は __fishSwimUpdater 内でフラグ参照)
          if (window.__fishMesh) window.__fishMesh.visible = !!on;
          log('fish ' + (on ? 'ON' : 'OFF') + ' (effect4)', 'ok');
        }
        if (n === 5) {
          // 案 X: 効果5 は Google テーマ visible 制御のみ (lazy build 初回トリガー兼用)
          //   効果13 ON 中は強制 OFF 扱い (default 室内で Google は非表示)
          try {
            if (on && typeof window.__spawnGoogleCityOnce === 'function') {
              window.__spawnGoogleCityOnce();
            }
            const googleRoot = scene.getObjectByName('theme-google-root');
            if (googleRoot) {
              googleRoot.visible = !!on && !(window.__effect && window.__effect[13]);
            }
            log('Google テーマ ' + (on ? 'ON' : 'OFF') + ' (effect5)', 'ok');
          } catch (err) { log('effect5 err: ' + err.message, 'err'); }
        }
        if (n === 6) {
          // 案 X: 効果6 は Shibuya タイル (ポリゴン街並み) 専用トグル
          //   skydome / populate content / radial wave は常時表示なので対象外
          //   初回 ON 時に _loadShibuyaIfNeeded() で OBJ ロード + EdgesGeometry 等を実行
          //   2 回目以降は _shibuyaTilesGroup.visible 切替のみ (瞬時)
          try {
            if (on && typeof window.__loadShibuyaIfNeeded === 'function') {
              window.__loadShibuyaIfNeeded();
            }
            if (window.__shibuyaTilesGroup) {
              window.__shibuyaTilesGroup.visible = !!on;
            }
            log('Shibuya タイル ' + (on ? 'ON' : 'OFF') + ' (effect6)', 'ok');
          } catch (err) {
            log('effect6 err: ' + err.message, 'err');
          }
        }
        if (n === 9) {
          // 効果9: 窓枠 overlay を off-axis 投影に切替
          //   ON  → viewerEye 基準の非対称視錐台 (front face = near plane)
          //   OFF → symmetric フォールバック (現状の案 C + FRAME_DEPTH/2 補正)
          try {
            if (typeof applyCanvasLayout === 'function') applyCanvasLayout();
          } catch (e) { log('applyCanvasLayout err (effect9): ' + e.message, 'err'); }
          log('窓枠 off-axis ' + (on ? 'ON' : 'OFF') + ' (effect9)', 'ok');
        }
        if (n === 11) {
          // 効果11: Shibuya 街並みタイルへの色伝播 (床面 radial wave と完全同期)
          //   uTileStrength uniform で ON/OFF 制御 (0.0 ↔ 0.4)
          if (typeof window.__setShibuyaTileStrength === 'function') {
            window.__setShibuyaTileStrength(on ? 0.4 : 0.0);
          }
          log('街並み色伝播 ' + (on ? 'ON' : 'OFF') + ' (effect11)', 'ok');
        }
        if (n === 12) {
          // 効果12: 窓枠スケルトン (外周 1 セル残し + 内側全開)
          //   ・効果7 (窓枠) と同時起動で意味を持つ (効果7 OFF 時は窓枠自体が非表示)
          //   ・ON  時: 現在のマスクを退避し、内側全セルを開放
          //   ・OFF 時: 退避したマスクを復元
          if (typeof window.__setEffect12 === 'function') {
            window.__setEffect12(on);
          }
          log('窓枠スケルトン ' + (on ? 'ON' : 'OFF') + ' (effect12)', 'ok');
        }
        if (n === 13) {
          // 効果13: default 室内 (壁+天井) 表示切替
          //   ・ON  : themeRestrict='default' の壁 4 + 天井 + grid 群を可視化
          //           Shibuya skydome / content / tiles と Google を非表示、fog を default (white 0) に
          //   ・OFF : default 要素を非表示、Shibuya skydome + content を可視化、fog を Shibuya (cyan 0.006) に
          //           Google は effect 5 の状態に追従
          if (typeof window.__setEffect13 === 'function') {
            window.__setEffect13(on);
          }
          log('default 室内 ' + (on ? 'ON' : 'OFF') + ' (effect13)', 'ok');
        }
        if (n === 14) {
          // 効果14: 昼光照明 (試験) — HemisphereLight + 暖色 DirectionalLight (sun)
          //   ・ON  : AmbientLight 0 / Hemi 0.6 (空#b1d8ff / 地面#888877) / Dir #fff5e6 2.5 位置(100,200,100)
          //   ・OFF : 元の AmbientLight 0.87 / Dir #ffffff 1.0 位置(100,20,0) に復元
          if (typeof window.__setEffect14 === 'function') {
            window.__setEffect14(on);
          }
          log('昼光照明 ' + (on ? 'ON' : 'OFF') + ' (effect14)', 'ok');
        }
        if (n === 15) {
          // 効果15: 情報空間360 — 自分視点正面にスプライトをスポーンするライブソーシャル空間
          if (typeof window.__setEffect15 === 'function') {
            window.__setEffect15(on);
          }
          log('情報空間360 ' + (on ? 'ON' : 'OFF') + ' (effect15)', 'ok');
        }
        if (n === 16) {
          // 効果16: 固定立方体 (6.5, 0, 5.5) の 1-6m アニメ + BandWave 表示切替
          if (typeof window.__setEffect16 === 'function') {
            window.__setEffect16(on);
          }
          log('固定立方体 ' + (on ? 'ON' : 'OFF') + ' (effect16)', 'ok');
        }
        if (n === 17) {
          // 効果17: 動画立方体 — ON=全 active を fade-out + スポーン停止 + リンク非表示
          if (typeof window.__setEffect17 === 'function') {
            window.__setEffect17(on);
          }
          log('動画立方体 ' + (on ? 'OFF (fade-out)' : 'ON (spawn 復活)') + ' (effect17)', 'ok');
        }
        if (n === 8) {
          // 効果8 (改): 窓枠前面に自前サイト (iframe) を表示 (CSS3DRenderer 使用)
          //   ・ON: #css3d-container を表示 + iframe pointer-events 有効
          //   ・OFF: コンテナ非表示
          const container = document.getElementById('css3d-container');
          if (container) container.style.display = on ? '' : 'none';
          if (_siteIframe) _siteIframe.style.pointerEvents = on ? 'auto' : 'none';
          _updateSiteCSS3DTransform();
          if (typeof _updateSiteIframeClipPath === 'function') _updateSiteIframeClipPath();
          log('窓枠サイト (iframe) ' + (on ? 'ON' : 'OFF') + ' (effect8)', 'ok');
        }
        log('effectState recv: 効果' + n + ' → ' + (on ? 'ON' : 'OFF'), 'ok');
      });

      socket.on('viewerEye', (data) => {
        if (!data) return;
        if (typeof data.x === 'number') viewerEye.x = data.x;
        if (typeof data.y === 'number') viewerEye.y = data.y;
        if (typeof data.z === 'number') viewerEye.z = data.z;
        // master の入力欄も同期 (dirty 中は上書きしない)
        if (ROLE === 'master') {
          const vex = document.getElementById('ve-x');
          const vey = document.getElementById('ve-y');
          const vez = document.getElementById('ve-z');
          const dirty = window.__mIsDirty || (() => false);
          if (vex && document.activeElement !== vex && !dirty('ve-x')) vex.value = viewerEye.x.toFixed(2);
          if (vey && document.activeElement !== vey && !dirty('ve-y')) vey.value = viewerEye.y.toFixed(2);
          if (vez && document.activeElement !== vez && !dirty('ve-z')) vez.value = viewerEye.z.toFixed(2);
        }
        // 効果9 (窓枠 off-axis) 有効時は viewerEye 更新ごとに overlay 投影を再計算
        if (window.__effect && window.__effect[9]) {
          try { if (typeof applyCanvasLayout === 'function') applyCanvasLayout(); } catch (_) {}
        }
      });

      // master → 強制ポーズ (自分が対象なら camera を snap)
      socket.on('forcePose', (data) => {
        if (!data) return;
        if (data.id === myId) {
          camera.position.set(data.x, data.y, data.z);
          camera.quaternion.set(data.qx, data.qy, data.qz, data.qw);
          // yaw/pitch を Euler に再抽出して observer 内部状態も同期
          if (typeof _obsResync === 'function') _obsResync();
        }
        // 他クライアント: avatar を移動
        const a = avatars.get(data.id);
        if (a) {
          a.grp.position.set(data.x, data.y, data.z);
          a.grp.quaternion.set(data.qx, data.qy, data.qz, data.qw);
        }
      });

      // スナップパネルからの位置強制 (snap タグ ON クライアントのみ対象)
      //   data: { face: '+X'|..., u, v }
      //     - u, v: 壁面上の接線座標 (世界座標)
      //   camera.position を face+u,v の世界座標に、camera.quaternion を壁正対方向に設定。
      //   以後は通常の snap render ループが維持する (壁から外れなければ継続スナップ)。
      socket.on('forceSnapPos', (data) => {
        if (!data || typeof data.face !== 'string') return;
        // 仕様 4 の補強: A/F 強制面 ON 時は /snap パネルからの別面への移動を拒否
        if (window.__forcedSnapFace && data.face !== window.__forcedSnapFace) {
          return;
        }
        const face = (typeof _snapWallFaces !== 'undefined')
          ? _snapWallFaces.find((f) => f.name === data.face) : null;
        if (!face) return;
        const u = Number(data.u), v = Number(data.v);
        if (!isFinite(u) || !isFinite(v)) return;
        // u, v は wall-box local 空間の tangent 軸座標 ([-WALLBOX_HALF, WALLBOX_HALF] 範囲)
        //   face の local normal 軸を ±h に固定、tangent ua/va 軸に u/v を配置、wall-box quaternion + 位置で world へ
        const localN = (typeof _wallBoxPickedLocalNormal === 'function') ? _wallBoxPickedLocalNormal(face.name) : null;
        if (!localN) return;
        const h = WALLBOX_HALF;
        const uC = Math.max(-h, Math.min(h, u));
        const vC = Math.max(-h, Math.min(h, v));
        // localOffset の normal 軸 = sign × h、他 2 軸 = (u, v) を ua / va に割り当て
        const localPos = new THREE.Vector3();
        // ua / va は空間軸文字列 ('x'|'y'|'z') ではなく、snap 面定義上の tangent 軸を示す必要あり
        //   → face の name から ua / va を復元する。シンプルに空間軸へ u/v を割り当て:
        //      +X/-X: ua=z, va=y / +Y/-Y: ua=x, va=z / +Z/-Z: ua=x, va=y
        const n = face.name;
        if (n === '+X' || n === '-X') { localPos.x = localN.x * h; localPos.z = uC; localPos.y = vC; }
        else if (n === '+Y' || n === '-Y') { localPos.y = localN.y * h; localPos.x = uC; localPos.z = vC; }
        else { localPos.z = localN.z * h; localPos.x = uC; localPos.y = vC; }
        // local → world: wall-box quaternion を適用後、position を加算
        const p = localPos.clone().applyQuaternion(_wallBox.quaternion).add(_wallBox.position);
        camera.position.copy(p);
        const lookAt = p.clone().addScaledVector(face.normal, 10);
        camera.lookAt(lookAt);
        // 案 α: forceSnapPos で指定された face を self-snap のキャッシュに固定
        //   (次フレームの self-snap が別 face に飛ばさないよう優先採用)
        try { _snapSelfCache = face; } catch (_) {}
        _snapSelfCache = face;
        if (typeof _obsResync === 'function') _obsResync();
      });

      // スナップパネルからのディスプレイサイズ強制
      //   data: { width, height } (m)
      //   myDisplay 更新 + localStorage 永続化 + observer パネル入力欄同期 +
      //   既存 displaySize ブロードキャスト経路で他クライアントの avatar / snap パネル border に伝播 +
      //   自身の effective size 再計算 + 窓枠再構築で視点反映
      socket.on('forceDisplaySize', (data) => {
        if (!data) return;
        const w = Number(data.width), h = Number(data.height);
        if (!isFinite(w) || w <= 0 || w > 10) return;
        if (!isFinite(h) || h <= 0 || h > 10) return;
        myDisplay.width  = w;
        myDisplay.height = h;
        _displaySizeManuallyEdited = true;
        // 永続化
        try { localStorage.setItem('space2.myDisplaySize', JSON.stringify({ w, h })); } catch (_) {}
        // 入力欄同期 (フォーカス中はスキップ)
        const winp = document.getElementById('obs-display-w');
        const hinp = document.getElementById('obs-display-h');
        if (winp && document.activeElement !== winp) winp.value = w.toFixed(3);
        if (hinp && document.activeElement !== hinp) hinp.value = h.toFixed(3);
        // 他クライアントの avatar display 反映 + snap パネル border 反映
        if (socket && socket.connected) socket.emit('displaySize', { width: w, height: h });
        // 視点反映: overlay camera 距離 + 窓枠 shape を新サイズへ追従させる
        //   applyCanvasLayout() が renderer size / camera aspect / overlay camera 位置 / _rebuildFrame を一括更新
        try {
          if (typeof applyCanvasLayout === 'function') applyCanvasLayout();
        } catch (e) { log('applyCanvasLayout err: ' + e.message, 'err'); }
        // self avatar の frustum base 再計算
        try {
          if (typeof computeAndApplyEffectiveSize === 'function') {
            computeAndApplyEffectiveSize('forceDisplaySize');
          }
        } catch (e) { log('computeAndApplyEffectiveSize err: ' + e.message, 'err'); }
        log('forceDisplaySize recv → ' + w.toFixed(3) + '×' + h.toFixed(3) + 'm (localStorage 保存 + applyCanvasLayout + effective 再計算)', 'ok');
      });
    }

    // ========== pose 送信 (60Hz スロットル) ==========
    let _lastPoseSent = 0;
    function sendPoseThrottled() {
      if (!socket || !socket.connected || !state.entered) return;
      const now = performance.now();
      if (now - _lastPoseSent < 16) return;
      _lastPoseSent = now;
      socket.emit('pose', {
        role: ROLE,
        x: camera.position.x, y: camera.position.y, z: camera.position.z,
        qx: camera.quaternion.x, qy: camera.quaternion.y,
        qz: camera.quaternion.z, qw: camera.quaternion.w,
        // 塗装色 (スプレーのランダム色) を同梱 → 他端末の avatar.color 更新 + 照準ディスク色連動
        c: state.myColor || '#ffffff',
      });
    }

    // ========== メインループ用: フレーム更新関数のレジストリ (setupObserver が push するので先に宣言) ==========
    const updaters = [];
    // snap タグ: 自身の視点 (camera.position/quaternion) を壁面にスナップ
    //   → render ループ内で面タグ直前に処理 (下記 _snapApplyToSelf)。updaters からは外した。
    // self 用 cache (直前に選択した壁面)
    let _snapSelfCache = null;
    // サーバーへ最後に送った snap 面 (変化時のみ emit)
    let _snapLastSentFace = undefined;
    // camera role の held cube 追従 (毎フレーム targetPos を camera + forward·GRAB_DIST に更新)
    //   ・物理 tick より先に実行することで、Spring-Damper が最新 targetPos を即座に参照できる
    //     → スマホ回転 → 1 フレーム以内に spring 加速度が反映 → cube が phone 方向に追従
    updaters.push(_heldTick);
    // Shibuya ラジアルウェーブ: 毎フレーム uTime 進行 + 2.5 秒毎のランダム色更新
    //   themeRestrict により Shibuya 時のみ visible、tick は visible 時のみ処理 (アイドル時コスト≒0)
    if (typeof window.__radialWaveTick === 'function') updaters.push(window.__radialWaveTick);
    // 固定立方体のアニメーション tick (高さ 1m↔6m、sin ease、全周期 4s)
    if (typeof window.__fixedCubeTick === 'function') updaters.push(window.__fixedCubeTick);
    // 効果15 Information Space 360 tick (ON 時のみ処理、OFF では即 return)
    if (typeof window.__info360Tick === 'function') updaters.push(window.__info360Tick);
    // BandWave 時刻進行 (dt を渡して uTime を更新、updaters の各関数は (dt) を受け取る呼出に対応済)
    if (typeof window.__cubeWaveUpdate === 'function') updaters.push(window.__cubeWaveUpdate);
    if (typeof window.__cubeRippleUpdate === 'function') updaters.push(window.__cubeRippleUpdate);
    if (typeof window.__videoCubeRippleUpdate === 'function') updaters.push(window.__videoCubeRippleUpdate);
    if (typeof window.__sphWorldTick === 'function') updaters.push(window.__sphWorldTick);
    if (typeof window.__sphVideoTreeTick === 'function') updaters.push(window.__sphVideoTreeTick);
    if (typeof window.__sphVideoTreePulseTick === 'function') updaters.push(window.__sphVideoTreePulseTick);
    if (typeof window.__sphPaintTick === 'function') updaters.push(window.__sphPaintTick);
    if (typeof window.__sphStarsTick === 'function') updaters.push(window.__sphStarsTick);
    // 動画立方体プール tick (fade-in/out + 高さアニメ + BandWave 速度連動)
    if (typeof window.__videoCubeTick === 'function') updaters.push(window.__videoCubeTick);
    // 物理シミュレーション: 全ロールで cube1..4 に重力/spring/衝突を適用
    updaters.push(_physicsTick);
    // スプレー発射 tick (press 継続中 + 4 秒経過で発射)
    updaters.push(_sprayTick);
    updaters.push(_aimIndicatorTick);
    // _sprayFlushTick は廃止 (バッチ送信から 731c679 の即時 emit に復帰)
    // 関数定義自体は dead code として残置 (ユーザー許可待ち)
    updaters.push(_modeBurstTick);
    updaters.push(_modeAnimTick);
    updaters.push(_modeCullTick);
    // 川 shader の uTime を全チャンク材料で共有 (uniforms 同一参照、1行で全反映)
    updaters.push(() => { _sharedRiverUniforms.uTime.value = performance.now() * 0.001; });
    // 改善案B: モード派生オブジェクト用 共有時刻 (全モード vertex shader の fade 計算に使用)
    updaters.push(() => { _modeTimeUniform.value = performance.now() * 0.001; });
    // 改善案B/phase6: warmup — 起動後 3 モードの chunk を事前作成し renderer.compile で shader 事前コンパイル
    //   (初回スプレー発火時の 10ms 程度の stall を事前解消)
    setTimeout(() => {
      try {
        for (const mode of ['wood', 'river', 'sky']) {
          _chunkOfWorld(mode, 0, -1000, 0);   // 地面下 1000m にダミー配置、視界外
        }
        if (renderer && typeof renderer.compile === 'function') {
          renderer.compile(scene, camera);
        }
      } catch (_) {}
    }, 500);
    // sky star shader: u_time を全マテリアルに同期更新 (脈動アニメーション)
    updaters.push(() => {
      if (_skyShaderMats.length === 0) return;
      const t = performance.now() * 0.001;
      for (const m of _skyShaderMats) m.uniforms.u_time.value = t;
    });
    // ミニキューブ更新 tick (前方で保留した関数を push)
    if (typeof window.__miniCubeUpdater === 'function') updaters.push(window.__miniCubeUpdater);
    if (typeof window.__fishSwimUpdater === 'function') updaters.push(window.__fishSwimUpdater);
    if (typeof window.__skySyncUpdater === 'function') updaters.push(window.__skySyncUpdater);

    // ========== 効果2: スマホ リモコン型ポインター + スプレーボタン ==========
    //   ・effect2 ON + ROLE=camera の時のみ有効化
    //   ・pointer line: camera.position から forward 10m のレーザー (赤)
    //   ・毎フレーム raycast → movable Box ヒット中なら pointer を黄にハイライト
    //   ・phone-spray-btn:
    //     - press 開始時に raycast → ヒットあり: 500ms 経過で選択+grab
    //     - ヒット無し: スプレー発射 (space1 と同様の 4 秒 hold → 10Hz emit)
    //     - release: grab 中なら release、spray 中なら停止
    // ===== スマホ用スプレーボタン (space1 スタイル) =====
    //   effect2 のポインター機能は廃止。
    //   フルスクリーン (body.ui-hidden) + ROLE=camera の時に画面上部に大きな丸ボタンを表示、
    //   押しっぱなしで spray を即時発射 (10Hz 送信)。
    function _bindPhoneSprayBtn() {
      const btn = document.getElementById('phone-spray-btn');
      if (!btn) { setTimeout(_bindPhoneSprayBtn, 300); return; }
      const _btnDown = (e) => {
        e.preventDefault(); e.stopPropagation();
        btn.classList.add('pressing');
        _spraySelf.pressStartT = performance.now() - SPRAY_HOLD_MS;  // 4秒待機を無視して即時 armed
        _spraySelf.armed = true;
        _spraySelf.lastEmitT = 0;
        try { btn.setPointerCapture && e.pointerId != null && btn.setPointerCapture(e.pointerId); } catch (_) {}
      };
      const _btnUp = (e) => {
        e.preventDefault(); e.stopPropagation();
        btn.classList.remove('pressing');
        _spraySelf.pressStartT = 0;
        _spraySelf.armed = false;
      };
      if (window.PointerEvent) {
        btn.addEventListener('pointerdown',   _btnDown, { passive: false });
        btn.addEventListener('pointerup',     _btnUp,   { passive: false });
        btn.addEventListener('pointercancel', _btnUp,   { passive: false });
        btn.addEventListener('pointerleave',  _btnUp,   { passive: false });
      } else {
        btn.addEventListener('touchstart', _btnDown, { passive: false });
        btn.addEventListener('touchend',   _btnUp,   { passive: false });
        btn.addEventListener('touchcancel',_btnUp,   { passive: false });
        btn.addEventListener('mousedown',  _btnDown);
        btn.addEventListener('mouseup',    _btnUp);
      }
      // ROLE=camera であれば常に body.phone-pointer-on を立てる (CSS で ui-hidden と組み合わせて表示)
      if (ROLE === 'camera') document.body.classList.add('phone-pointer-on');
    }
    _bindPhoneSprayBtn();

    // 旧ポインター関連の window 関数 (effect2 で参照されていた) は no-op に
    window.__applyPhonePointerMode = function () {};
    const _POINTER_RADIUS_UNUSED = 0.0075; void _POINTER_RADIUS_UNUSED;

    // ========== ロール別: パネル表示 + セットアップ ==========
    let _obsResync = null; // observer の yaw/pitch 再同期用 (forcePose 受信後)

    if (ROLE === 'observer') {
      document.getElementById('observer-panel').style.display = 'block';
      setupObserver();
    } else if (ROLE === 'master') {
      document.getElementById('observer-panel').style.display = 'block';
      document.getElementById('master-panel').style.display = 'block';
      setupObserver();
      setupMaster();
    } else {
      // camera ロール: 入室ボタン → iOS permission → DeviceOrientation で 360° マジックウィンドウ
      setupCameraEntry();
    }

    // ============================================================
    // CAMERA (スマホ): 入室 + DeviceOrientation (360° ジャイロ) + iOS permission
    //   ・enter-btn 押下で DeviceOrientation/DeviceMotion 権限要求 (iOS 13+ 必須)
    //   ・enterAsCamera で spawn 位置 (0,2,0) + 初期方向 +Y にセット
    //   ・setupDeviceOrientation で毎フレーム phone 姿勢 → camera.quaternion
    // ============================================================
    function setupCameraEntry() {
      // 旧 enter-btn 撤廃 → オーバーレイ全体をタップ領域に (click で入室トリガ)
      _bind('enter-overlay', 'click', async () => {
        // iOS 13+ DeviceOrientation permission
        try {
          if (typeof DeviceOrientationEvent !== 'undefined'
              && typeof DeviceOrientationEvent.requestPermission === 'function') {
            const p = await DeviceOrientationEvent.requestPermission();
            if (p !== 'granted') { log('DeviceOrientation 拒否', 'err'); return; }
            log('DeviceOrientation 許可', 'ok');
          }
        } catch (e) {
          log('requestPermission 例外: ' + e.message, 'err');
        }
        // iOS 13+ DeviceMotion permission (現状 space2 では未使用、将来歩行追跡用)
        try {
          if (typeof DeviceMotionEvent !== 'undefined'
              && typeof DeviceMotionEvent.requestPermission === 'function') {
            await DeviceMotionEvent.requestPermission();
          }
        } catch (_) {}
        // 空間表示モード: VR 空間を恒常化 (AR passthrough は廃止、効果1 の制御対象外)
        //   効果1 は observer 入室時の canvasBox 生成ゲートに再割当済み (camera には影響しない)
        log('入室時モード: VR 空間 (恒常)', 'ok');
        enterAsCamera();
      });
    }

    // ========== AR 疑似モード (getUserMedia + DeviceOrientation) ==========
    //   iOS Safari は WebXR immersive-ar 非対応だが、背面カメラ映像を <video> に流して
    //   その上に透過 canvas を重ねれば "見た目の AR" が実現できる。
    //   位置追跡 (SLAM) は無いので、端末を並進移動しても 3D オブジェクトは動かない (回転のみ追従)。
    //
    // VR 空間モードとの切り替え (効果1 トグル):
    //   AR 側 (passthrough ON): scene.background=null, scene.fog=null, floor/grid 非表示, body.ar-mode
    //   VR 側 (passthrough OFF): scene.background/fog を初期値に復元, floor/grid 表示, body.ar-mode 外す
    //   enterAsCamera 時: window.__effect[1] (= 現在のサーバー状態) を見てどちらで入室するか決める
    //   既入室中: socket.on('effectState') が effect=1 を受けたら即時切り替え
    const _passthroughState = {
      active: false,
      stream: null,
      // 元の scene 設定を保存 (初期化後に捕捉)
      saved: null,
    };
    function _capturePassthroughDefaults() {
      if (_passthroughState.saved) return;
      _passthroughState.saved = {
        background: scene.background,
        fog: scene.fog,
        clearAlpha: renderer.getClearAlpha(),
        clearColor: renderer.getClearColor(new THREE.Color()).getHex(),
      };
    }
    async function enableCameraPassthrough() {
      const video = document.getElementById('bg-video');
      if (!video) { log('bg-video 要素なし', 'err'); return false; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        log('getUserMedia 非対応ブラウザ', 'err');
        return false;
      }
      _capturePassthroughDefaults();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },   // 背面カメラ優先
            width:  { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        _passthroughState.stream = stream;
        video.srcObject = stream;
        await video.play();
        // 3D シーン側を透過モードに (現実映像を透かす)
        document.body.classList.add('ar-mode');
        scene.background = null;
        scene.fog = null;
        renderer.setClearColor(0x000000, 0);
        // 床/格子/境界/タイル は現実の床が見える AR モードでは邪魔になるので非表示
        if (typeof floor      !== 'undefined' && floor)      floor.visible      = false;
        if (typeof grid       !== 'undefined' && grid)       grid.visible       = false;
        if (typeof majorGrid  !== 'undefined' && majorGrid)  majorGrid.visible  = false;
        if (typeof boundary   !== 'undefined' && boundary)   boundary.visible   = false;
        _passthroughState.active = true;
        log('AR passthrough ON (背面カメラ + gyro)', 'ok');
        return true;
      } catch (e) {
        log('camera passthrough err: ' + (e && e.message ? e.message : e), 'err');
        return false;
      }
    }
    // VR 空間モードへ戻す: カメラストリームを止めて scene 既定値を復元
    function disableCameraPassthrough() {
      const video = document.getElementById('bg-video');
      try {
        if (_passthroughState.stream) {
          _passthroughState.stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
        }
      } catch (_) {}
      _passthroughState.stream = null;
      if (video) { try { video.pause(); } catch (_) {} video.srcObject = null; }
      document.body.classList.remove('ar-mode');
      _capturePassthroughDefaults();
      const s = _passthroughState.saved;
      if (s) {
        scene.background = s.background;
        scene.fog = s.fog;
        renderer.setClearColor(s.clearColor, s.clearAlpha);
      }
      // 床/格子/境界を再表示
      if (typeof floor      !== 'undefined' && floor)      floor.visible      = true;
      if (typeof grid       !== 'undefined' && grid)       grid.visible       = true;
      if (typeof majorGrid  !== 'undefined' && majorGrid)  majorGrid.visible  = true;
      if (typeof boundary   !== 'undefined' && boundary)   boundary.visible   = true;
      _passthroughState.active = false;
      log('AR passthrough OFF (VR 空間モードへ切替)', 'ok');
    }
    // 効果1 の現在値に基づいてモードを適用 (ROLE が camera の時のみ実効)
    //   on=true → AR, on=false → VR (2026-10-06: ON/OFF を入れ替え、VR を既定=恒常状態に)
    async function applyCameraSpaceMode(wantAR) {
      if (ROLE !== 'camera') return;
      if (!state.entered) return;   // 入室前は enterAsCamera 側で初期モードを決める
      if (wantAR) {
        if (!_passthroughState.active) await enableCameraPassthrough();
      } else {
        if (_passthroughState.active) disableCameraPassthrough();
      }
    }
    window.__applyCameraSpaceMode = applyCameraSpaceMode;

    function enterAsCamera() {
      state.entered = true;
      // camera (スマホ) 専用の spawn: 目線高さ 1.7m
      const CAM_SPAWN = { x: 0, y: 1.3, z: 0 };
      camera.position.set(CAM_SPAWN.x, CAM_SPAWN.y, CAM_SPAWN.z);
      // 初期方向: +X (Start 押下時のスマホ方位が +X 正方向にマップされる)
      camera.quaternion.setFromEuler(new THREE.Euler(INIT_PITCH, INIT_YAW, 0, 'YXZ'));
      log('spawn(camera): (' + CAM_SPAWN.x + ',' + CAM_SPAWN.y + ',' + CAM_SPAWN.z + ') 初期 +X 向き', 'ok');
      const overlay = _by('enter-overlay');
      if (overlay) overlay.style.display = 'none';
      // 入室時: 2秒かけて UI2 スプレー缶 + 影 Sprite を fade-in
      _ui2FadeStart = performance.now();
      setupDeviceOrientation();
    }

    // ========== DeviceOrientation → camera.quaternion (Three.js 旧 DeviceOrientationControls 準拠) ==========
    let _cameraTickFn = null;   // tick で毎フレーム呼ばれる (camera role のみ設定される)
    function setupDeviceOrientation() {
      const euler = new THREE.Euler();
      const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -π/2 X 軸オフセット
      const zee = new THREE.Vector3(0, 0, 1);
      const q0 = new THREE.Quaternion();

      let alpha = 0, beta = 0, gamma = 0;
      let hasEvent = false;
      // 入室時に最初の alpha を捕捉して基準化。以後は (alpha - alphaOffset + INIT_YAW) を
      //   使うことで、Start ボタン押下時のスマホが向いていた方位が +X 正方向にマッピングされる。
      let alphaOffset = null;
      let screenOrient = (typeof window.orientation === 'number') ? window.orientation : 0;

      window.addEventListener('orientationchange', () => {
        screenOrient = window.orientation || 0;
      });

      window.addEventListener('deviceorientation', (e) => {
        if (e.alpha === null) return;
        const alphaRaw = THREE.MathUtils.degToRad(e.alpha);
        if (alphaOffset === null) {
          // 初回イベント: この方位を「Start 時の基準」とする
          //   camera が +X (yaw = INIT_YAW = -π/2) を向くように補正
          alphaOffset = alphaRaw;
          log('camera 基準方位を捕捉: raw α=' + e.alpha.toFixed(1) + '° → +X 正方向にマップ', 'ok');
        }
        alpha = alphaRaw - alphaOffset + INIT_YAW;
        beta  = THREE.MathUtils.degToRad(e.beta || 0);
        gamma = THREE.MathUtils.degToRad(e.gamma || 0);
        hasEvent = true;
      }, true);

      _cameraTickFn = () => {
        if (!hasEvent) return;  // gyro が来るまで初期 +X 向きを維持
        const orient = THREE.MathUtils.degToRad(screenOrient);
        euler.set(beta, alpha, -gamma, 'YXZ');
        camera.quaternion.setFromEuler(euler);
        camera.quaternion.multiply(q1);
        camera.quaternion.multiply(q0.setFromAxisAngle(zee, -orient));
      };
      log('DeviceOrientation listener attached', 'ok');
    }

    // ============================================================
    // 共有 canvas インタラクション: master 限定の視錐台選択 + base drag で回転
    //   ・ROLE !== 'master' → 選択も drag も無視 (通常のカメラ回転などが競合なく走る)
    //   ・master:
    //     - tap on apex/base → 選択 (highlight)
    //     - drag on base   → 対象 avatar の Yaw/Pitch 更新 (apex を軸に回転) + controlPose emit
    //     - drag on apex   → 選択のみ (移動なし、要件外)
    //   ・回転感度: deg/px = 15 / moveSensitivity  (sens=60 → 0.25 deg/px)
    // 外部互換: window.__cubeDragActive は false 固定
    // ============================================================
    window.__cubeDragActive = false;
    {
      const _canvas = renderer.domElement;
      const _rayTap = new THREE.Raycaster();
      const _ndcTap = new THREE.Vector2();
      let _pressAt = null;
      let _tapMoved = false;
      let _dragState = null;    // { type:'base', avatarId, startX, startY, startPos, startQuat, lastSend }
      const TAP_SLOP_MOUSE = 6;
      const TAP_SLOP_TOUCH = 10;
      const _tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
      const _tmpQuat  = new THREE.Quaternion();

      // 現在の press 座標で raycast → 最初のヒット (mesh) を返す (なければ null)
      //   ・選択安定化: 移動 Box (cube1..4) を最優先。距離が近くても apex/base/light を
      //     間違って掴まないよう、まず movable cube のヒットを探し、無ければ他 selectable。
      // 祖先も含めて実際に表示されているかチェック (Three.js の intersectObjects は
      //   visible=false のオブジェクト・祖先も raycast 対象になるため手動除外が必要)
      function _isTreeVisible(obj) {
        let n = obj;
        while (n) {
          if (n.visible === false) return false;
          n = n.parent;
        }
        return true;
      }
      function _raycastAt(x, y) {
        const rect = _canvas.getBoundingClientRect();
        _ndcTap.x = ((x - rect.left) / rect.width) * 2 - 1;
        _ndcTap.y = -((y - rect.top) / rect.height) * 2 + 1;
        _rayTap.setFromCamera(_ndcTap, camera);
        const rawHits = _rayTap.intersectObjects(selectables, false);
        // 非表示オブジェクト (テーマ制限等で不可視) は無視
        const hits = rawHits.filter((h) => _isTreeVisible(h.object));
        if (hits.length === 0) return null;
        // Priority 1: movable cube
        for (const h of hits) {
          if (h.object.userData && h.object.userData.__movable) return h;
        }
        return hits[0];
      }
      // カメラ基準の水平 right / forward ベクトル (XZ 平面へ投影して正規化)
      //   cube1 の drag 移動方向計算に使用
      function _computeCamBasis() {
        const camR = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        camR.y = 0;
        if (camR.lengthSq() < 1e-6) camR.set(1, 0, 0); else camR.normalize();
        const camF = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        camF.y = 0;
        if (camF.lengthSq() < 1e-6) camF.set(0, 0, -1); else camF.normalize();
        return { camR, camF };
      }

      function _pressBegin(x, y) {
        // TransformControls のギズモドラッグ中は本体の click を無視
        if (window.__tcDragging) return;
        _pressAt = { x, y };
        _tapMoved = false;
        _dragState = null;
        window.__cubeDragActive = false;
        const hit = _raycastAt(x, y);
        // オブジェクト外のクリック: 選択中なら解除 (self-move モードに戻る)
        if (!hit) {
          if (selectedObject) {
            selectObject(null);
            return;
          }
          // 無選択状態での空クリックはスプレー長押しの開始候補
          _spraySelf.pressStartT = performance.now();
          _spraySelf.armed = false;
          _spraySelf.lastEmitT = 0;
          return;
        }
        const obj = hit.object;

        // 移動 Box (cube1..4) — 全ロール共通仕様:
        //   press で grab → drag でレイ先端 (grabDist) に向けて Spring-Damper で追従 → release で物理再開
        //   camera (スマホ) もこの仕様に統一 (旧: スワイプ奥行き調整 + 投擲 は廃止)
        if (obj.userData && obj.userData.__movable) {
          selectObject(obj);
          // Opacity タグの ON/OFF 切替: Asset2 で ON、Asset1 で OFF
          if (obj.userData.__opacityTagTrigger === 'on') {
            window.__opacityTagged = true;
            log('opacity tag → ON (' + obj.name + ' 選択)', 'ok');
          } else if (obj.userData.__opacityTagTrigger === 'off') {
            window.__opacityTagged = false;
            log('opacity tag → OFF (' + obj.name + ' 選択)', 'ok');
          }
          if (obj.userData.held) return;
          grabCube(obj);
          // 掴んだ瞬間のマウス位置に相当する world 上の "ハンドル点" を保存
          //   drag sensitivity 適用時: (rayHitNow - handleStart) × sens を startCubePos に加算
          const dist0 = camera.position.distanceTo(obj.position);
          const rectG = _canvas.getBoundingClientRect();
          _ndcTap.x = ((x - rectG.left) / rectG.width) * 2 - 1;
          _ndcTap.y = -((y - rectG.top) / rectG.height) * 2 + 1;
          _rayTap.setFromCamera(_ndcTap, camera);
          const handleStart = _rayTap.ray.origin.clone()
            .addScaledVector(_rayTap.ray.direction, dist0);
          _dragState = {
            type: 'cubeGrab',
            targetObj: obj,
            startX: x, startY: y,
            grabDist: dist0,
            startCubePos: obj.position.clone(),
            handleStart: handleStart,
            moved: false,
            // opacity 制御モード用: grab 開始時点の opacity をスワイプの基準値として保持
            startOpacity: (obj.userData && typeof obj.userData.opacity === 'number') ? obj.userData.opacity : 1,
          };
          window.__cubeDragActive = true;
          return;
        }

        // avatar apex/base 選択・視錐台回転 (master のみ)
        if (ROLE !== 'master') return;
        const type = obj.userData && obj.userData.selectType;
        const avId = obj.userData && obj.userData.avatarId;
        if (!type || !avId) return;
        const av = avatars.get(avId);
        if (!av) return;
        // hit の瞬間に選択 → highlight 表示 (drag 中も見える)
        selectObject(obj);
        // base の場合のみ drag 準備 (apex は drag 無効)
        if (type === 'base') {
          _dragState = {
            type: 'base',
            avatarId: avId,
            startX: x, startY: y,
            startPos:  av.grp.position.clone(),
            startQuat: av.grp.quaternion.clone(),
            lastSend: 0,
          };
        }
      }

      function _pressCheck(x, y, slop) {
        if (!_pressAt) return;
        const dx = x - _pressAt.x, dy = y - _pressAt.y;
        if (Math.hypot(dx, dy) > slop) {
          _tapMoved = true;
          // 指が動いた → スプレー候補をキャンセル
          if (_spraySelf.pressStartT && !_spraySelf.armed) {
            _spraySelf.pressStartT = 0;
          }
        }
        if (!_dragState || !_tapMoved) return;

        // cube grab (全ロール共通): マウス/タップ位置からレイ先端 (grabDist) を計算 → targetPos
        //   実際の cube 位置は Spring-Damper で targetPos に遅延追従 (慣性感)
        //   ・drag sensitivity: (rayHit - handleStart) × sens
        if (_dragState.type === 'cubeGrab') {
          const tgt = _dragState.targetObj;
          // opacity 制御モード: 位置更新を無効化し、上下スワイプ Δy で透過度を 0〜1 にスライド
          //   アバターに opacity タグが付いている状態 (= Asset2 を選択 → Asset1 で解除まで持続)
          //   タグ中はどの cube を grab しても opacity モード
          //   上スワイプ (Δy<0) → opacity↑、下スワイプ (Δy>0) → opacity↓
          if (tgt && window.__opacityTagged) {
            const dy = y - _dragState.startY;
            const PX_PER_FULL = 400;   // 400px 動かすと 0→1 or 1→0
            const base = (typeof _dragState.startOpacity === 'number') ? _dragState.startOpacity : 1;
            const newOp = Math.max(0, Math.min(1, base - dy / PX_PER_FULL));
            tgt.userData.opacity = newOp;
            if (Array.isArray(tgt.material)) tgt.material.forEach((m) => { m.opacity = newOp; });
            else if (tgt.material) tgt.material.opacity = newOp;
            // 50ms スロットルで同期
            const nowMs = performance.now();
            if (!_dragState._lastOpT || nowMs - _dragState._lastOpT > 50) {
              _dragState._lastOpT = nowMs;
              if (socket && socket.connected) {
                socket.emit('cubeOpacity', { name: tgt.name, opacity: newOp });
              }
            }
            _dragState.moved = true;
            return;
          }
          const rect = _canvas.getBoundingClientRect();
          _ndcTap.x = ((x - rect.left) / rect.width) * 2 - 1;
          _ndcTap.y = -((y - rect.top) / rect.height) * 2 + 1;
          _rayTap.setFromCamera(_ndcTap, camera);
          const rayHit = _rayTap.ray.origin.clone()
            .addScaledVector(_rayTap.ray.direction, _dragState.grabDist);
          const sens = (typeof window.__dragSensitivity === 'number') ? window.__dragSensitivity : 1.0;
          const delta = rayHit.clone().sub(_dragState.handleStart).multiplyScalar(sens);
          const target = _dragState.startCubePos.clone().add(delta);
          // 床貫通防止 + Field 範囲クランプ
          if (target.y < CUBE_HALF_Y) target.y = CUBE_HALF_Y;
          target.x = Math.max(-FIELD_HALF + CUBE_HALF_Y, Math.min(FIELD_HALF - CUBE_HALF_Y, target.x));
          target.z = Math.max(-FIELD_HALF + CUBE_HALF_Y, Math.min(FIELD_HALF - CUBE_HALF_Y, target.z));
          const t = _dragState.targetObj;
          // 直接位置更新をやめ、Spring-Damper 目標位置として保存
          if (!t.userData.targetPos) t.userData.targetPos = new THREE.Vector3();
          t.userData.targetPos.copy(target);
          // 投擲時の初速が自然に出るよう _prevPos は維持 (release で参照されるが基本 spring の vel をそのまま使う)
          t.userData._prevPos = t.position.clone();
          t.userData._prevTime = performance.now();
          _dragState.moved = true;
          _emitCubePoseThrottled(t);
          return;
        }

        // base drag → apex 軸で Yaw/Pitch 回転
        //   ・ドラッグ方向を上下左右反転 (左ドラッグ → 面が右向き、上ドラッグ → 面が下向き)
        //   ・5° 単位にスナップ (クリックストップ感)
        if (_dragState.type !== 'base') return;
        const degPerPx = 15 / Math.max(5, moveSensitivity);
        const SNAP_DEG = 5;
        _tmpEuler.setFromQuaternion(_dragState.startQuat, 'YXZ');
        const startPitchDeg = THREE.MathUtils.radToDeg(_tmpEuler.x);
        const startYawDeg   = THREE.MathUtils.radToDeg(_tmpEuler.y);
        // 反転: +dx (右へ) → -yaw、+dy (下へ) → -pitch を廃止し、符号を逆向きに
        const dYawDeg   =  dx * degPerPx;
        const dPitchDeg =  dy * degPerPx;
        // 5° スナップ (開始角度 + ドラッグ量 の合計を 5° 単位に丸め)
        const PL_DEG = 90 - 1.5;
        const snappedPitchDeg = Math.max(-PL_DEG, Math.min(PL_DEG,
          Math.round((startPitchDeg + dPitchDeg) / SNAP_DEG) * SNAP_DEG));
        const snappedYawDeg   = Math.round((startYawDeg + dYawDeg) / SNAP_DEG) * SNAP_DEG;
        const newPitch = THREE.MathUtils.degToRad(snappedPitchDeg);
        const newYaw   = THREE.MathUtils.degToRad(snappedYawDeg);
        const newRoll  = _tmpEuler.z;   // roll は据え置き
        _tmpEuler.set(newPitch, newYaw, newRoll, 'YXZ');
        _tmpQuat.setFromEuler(_tmpEuler);
        // ローカルで即時反映 (見た目の遅延を回避)
        const av = avatars.get(_dragState.avatarId);
        if (av) av.grp.quaternion.copy(_tmpQuat);
        // 25 Hz スロットルで controlPose emit (server 経由で対象 client と全体に反映)
        const now = performance.now();
        if (now - _dragState.lastSend > 40 && socket && socket.connected) {
          _dragState.lastSend = now;
          const p = _dragState.startPos;
          socket.emit('controlPose', {
            targetId: _dragState.avatarId,
            x: p.x, y: p.y, z: p.z,
            qx: _tmpQuat.x, qy: _tmpQuat.y, qz: _tmpQuat.z, qw: _tmpQuat.w,
          });
        }
      }

      function _pressEnd(x, y) {
        const savedDrag = _dragState;
        _dragState = null;
        window.__cubeDragActive = false;
        // スプレー停止 (press 終了)
        if (_spraySelf.pressStartT) {
          if (_spraySelf.armed) log('spray released', 'ok');
          _spraySelf.pressStartT = 0;
          _spraySelf.armed = false;
        }

        // cube grab 終了 (全ロール共通) → releaseCube で velocity 計算 + 物理再開
        //   drag 有無に関わらず必ず release (短クリックは vel≒0 で落下、drag ありは投げる)
        if (savedDrag && savedDrag.type === 'cubeGrab') {
          releaseCube(savedDrag.targetObj);
          _pressAt = null;
          return;
        }

        const hadDrag = savedDrag && _tapMoved;

        // base drag 終了 (master のみ)
        if (hadDrag && savedDrag && savedDrag.type === 'base') {
          const av = avatars.get(savedDrag.avatarId);
          if (av && socket && socket.connected) {
            const q = av.grp.quaternion;
            const p = savedDrag.startPos;
            socket.emit('controlPose', {
              targetId: savedDrag.avatarId,
              x: p.x, y: p.y, z: p.z,
              qx: q.x, qy: q.y, qz: q.z, qw: q.w,
            });
            try {
              const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
              log('base drag end: ' + savedDrag.avatarId.substring(0,6) +
                  ' Yaw=' + THREE.MathUtils.radToDeg(e.y).toFixed(0) +
                  '° Pit=' + THREE.MathUtils.radToDeg(e.x).toFixed(0) + '°', 'ok');
            } catch (_) {}
          }
          _pressAt = null;
          return;
        }

        const wasTap = _pressAt && !_tapMoved;
        _pressAt = null;
        if (!wasTap) return;
        // tap の判定
        const hit = _raycastAt(x, y);
        if (!hit) {
          // 空 tap: 選択解除 (全ロール共通。cubeGrab は _dragState 側で既に release 済み)
          selectObject(null);
          return;
        }
        const obj = hit.object;
        // 移動 Box (cube1..4): tap で選択 (grab は mousedown 時の cubeGrab 分岐が担当)
        if (obj.userData && obj.userData.__movable) {
          selectObject(obj);
          return;
        }
        // それ以外 (apex/base/light sphere) は master のみ選択可
        if (ROLE !== 'master') { selectObject(null); return; }
        selectObject(obj);
      }

      // Mouse
      _canvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        _pressBegin(e.clientX, e.clientY);
      });
      window.addEventListener('mousemove', (e) => _pressCheck(e.clientX, e.clientY, TAP_SLOP_MOUSE));
      window.addEventListener('mouseup',   (e) => {
        if (e.button !== 0) return;
        _pressEnd(e.clientX, e.clientY);
      });

      // Touch (mobile) — space3 の視錐台操作は master 限定なので通常発火しないが実装は同等
      _canvas.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) { _pressAt = null; _dragState = null; return; }
        const t = e.touches[0]; _pressBegin(t.clientX, t.clientY);
      }, { passive: true });
      _canvas.addEventListener('touchmove', (e) => {
        const t = e.touches[0]; if (!t) return;
        _pressCheck(t.clientX, t.clientY, TAP_SLOP_TOUCH);
      }, { passive: true });
      _canvas.addEventListener('touchend', (e) => {
        const t = e.changedTouches[0]; if (!t) { _pressAt = null; _dragState = null; return; }
        _pressEnd(t.clientX, t.clientY);
      }, { passive: true });
      _canvas.addEventListener('touchcancel', () => { _pressAt = null; _dragState = null; });
    }

    // ============================================================
    // OBSERVER セットアップ (FPS 風 yaw/pitch + WASD + テレポート + Off-Axis)
    // ============================================================
    function setupObserver() {
      state.entered = true;
      // 入室位置 (全ロール共通)
      camera.position.set(SPAWN_POS.x, SPAWN_POS.y, SPAWN_POS.z);
      // 初期方向 = +Y (真上)。ユーザーが下 (床) を見たい時は下方向にマウスドラッグ or PitchDown。
      let yaw = INIT_YAW, pitch = INIT_PITCH;
      const _e = new THREE.Euler(0, 0, 0, 'YXZ');
      function applyYawPitch() {
        _e.set(pitch, yaw, 0, 'YXZ');
        camera.quaternion.setFromEuler(_e);
      }
      applyYawPitch();
      _obsResync = () => {
        const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
        yaw = e.y; pitch = e.x;
      };
      // snap 用: render ループが camera.quaternion を上書きした後、yaw/pitch を再同期できるよう公開
      window.__obsResync = _obsResync;

      const dom = renderer.domElement;
      dom.style.cursor = 'grab';

      // 左ドラッグ = look (yaw/pitch)。ただし master が selectable にヒットして
      //   いる場合は共有 handler の drag/select を優先し、カメラ回転はスキップ。
      const _obsRay = new THREE.Raycaster();
      const _obsNDC = new THREE.Vector2();
      function _mousedownHitsSelectable(clientX, clientY) {
        if (selectables.length === 0) return false;
        const rect = renderer.domElement.getBoundingClientRect();
        _obsNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _obsNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _obsRay.setFromCamera(_obsNDC, camera);
        const rawHits = _obsRay.intersectObjects(selectables, false);
        const hits = rawHits.filter((h) => (typeof _isTreeVisible === 'function') ? _isTreeVisible(h.object) : true);
        if (hits.length === 0) return false;
        const obj = hits[0].object;
        // 移動 Box (cube1..4) は全ロールで cube grab に譲る (camera 回転はスキップ)
        if (obj.userData && obj.userData.__movable) return true;
        // apex/base/light sphere などは master のみ選択優先
        return ROLE === 'master';
      }
      let dragging = false, lastX = 0, lastY = 0;
      dom.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (_mousedownHitsSelectable(e.clientX, e.clientY)) return;   // master 選択/drag 優先
        dragging = true; lastX = e.clientX; lastY = e.clientY;
        dom.style.cursor = 'grabbing';
      });
      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        // 球体モード時は球体ワールド専用の pointer ハンドラ側で視線制御するためスキップ
        if (window.__sceneMode === 'sphere') return;
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        const SENS = 0.0035;
        yaw -= dx * SENS;
        pitch -= dy * SENS;
        // pitch は ±88° にクランプ (ジンバルロック回避)
        const PL = Math.PI / 2 - 0.05;
        pitch = Math.max(-PL, Math.min(PL, pitch));
        applyYawPitch();
      });
      window.addEventListener('mouseup', () => { dragging = false; dom.style.cursor = 'grab'; });
      dom.addEventListener('contextmenu', (e) => e.preventDefault());

      // WASD 移動
      const keys = new Set();
      window.addEventListener('keydown', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
        keys.add(e.code);
      });
      // 観測者 avatar の WASD 移動は "終了時のみ同期" にするため、保留状態を保持
      let _wasdAvatarPending = null;   // { avatarId, grp } | null
      function _flushAvatarPending() {
        if (!_wasdAvatarPending) return;
        const p = _wasdAvatarPending;
        if (socket && socket.connected && p.grp) {
          const q = p.grp.quaternion;
          socket.emit('controlPose', {
            targetId: p.avatarId,
            x: p.grp.position.x, y: p.grp.position.y, z: p.grp.position.z,
            qx: q.x, qy: q.y, qz: q.z, qw: q.w,
          });
        }
        _wasdAvatarPending = null;
        window.__masterOwnedAvatarId = null;   // 制御終了 → observer の pose を再度受け入れる
      }
      window.addEventListener('keyup', (e) => {
        keys.delete(e.code);
        // WASDQE いずれかの keyup → すべて離されたら avatar の最終位置を送信
        if (['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE'].indexOf(e.code) >= 0) {
          const anyDown = ['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE'].some((k) => keys.has(k));
          if (!anyDown) _flushAvatarPending();
        }
      });
      // 選択解除/フォーカスロスでも flush
      window.addEventListener('blur', _flushAvatarPending);

      const moveTmp = new THREE.Vector3();
      let _sceneObjSentAt = 0;
      function updateMove(dt) {
        // 球体モード時は _sphWorldTick 側で camera を完全制御するため早期 return
        if (window.__sceneMode === 'sphere') return;
        // 移動 Box を掴んでいる間は WASD/QE / camera 移動を全て凍結 (画面固定)
        for (const c of movableCubes) {
          if (c.userData.held) return;
        }
        const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
        const speed = (shift ? 6.0 : 2.5) * dt;
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        forward.y = 0; forward.normalize();
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        right.y = 0; right.normalize();
        moveTmp.set(0, 0, 0);
        if (keys.has('KeyW')) moveTmp.addScaledVector(forward, speed);
        if (keys.has('KeyS')) moveTmp.addScaledVector(forward, -speed);
        if (keys.has('KeyA')) moveTmp.addScaledVector(right, -speed);
        if (keys.has('KeyD')) moveTmp.addScaledVector(right, speed);
        if (keys.has('KeyQ')) moveTmp.y -= speed;
        if (keys.has('KeyE')) moveTmp.y += speed;
        // Master + 任意のオブジェクト選択中 → オブジェクトを移動 (カメラは動かさない)
        //   対象: scene light / observer avatar (apex/base) / その他 selectable
        //   選択外クリックで selectObject(null) されたらこの分岐は走らず camera 移動に戻る
        if (ROLE === 'master' && selectedObject) {
          const target = _getTransformTarget(selectedObject);
          const u = selectedObject.userData || {};
          if (target && (moveTmp.x || moveTmp.y || moveTmp.z)) {
            target.position.add(moveTmp);
            const HL2 = FIELD_HALF * 2;
            target.position.x = Math.max(-HL2, Math.min(HL2, target.position.x));
            target.position.z = Math.max(-HL2, Math.min(HL2, target.position.z));
            target.position.y = Math.max(0.05, Math.min(50, target.position.y));
            // observer avatar は "終了時のみ送信" (= WASD 全キー離した時に _flushAvatarPending で emit)
            if ((u.selectType === 'apex' || u.selectType === 'base') && u.avatarId) {
              _wasdAvatarPending = { avatarId: u.avatarId, grp: target };
              // 対象 observer の自前 pose を一時的に無視 (master 側カクつき防止)
              window.__masterOwnedAvatarId = u.avatarId;
            } else if (u.sceneObjectId) {
              const now = performance.now();
              if (now - _sceneObjSentAt > 40) {
                _sceneObjSentAt = now;
                if (socket && socket.connected) {
                  window.__selfMovingObjId = u.sceneObjectId;
                  clearTimeout(window.__selfMovingObjTimer);
                  window.__selfMovingObjTimer = setTimeout(() => { window.__selfMovingObjId = null; }, 200);
                  socket.emit('sceneObjectPose', {
                    id: u.sceneObjectId,
                    x: target.position.x, y: target.position.y, z: target.position.z,
                  });
                }
              }
            }
          }
          return; // camera は動かさない
        }
        camera.position.add(moveTmp);
        // 床範囲外へ大きく飛ばないよう緩やかにクランプ
        const HL = FIELD_HALF * 2;
        camera.position.x = Math.max(-HL, Math.min(HL, camera.position.x));
        camera.position.z = Math.max(-HL, Math.min(HL, camera.position.z));
        camera.position.y = Math.max(0.1, Math.min(50, camera.position.y));
      }
      // update ループへ登録
      updaters.push(updateMove);

      // テレポート系 — XYZ + YPR (deg) をまとめて camera に反映
      //   ・yawDeg/pitchDeg/rollDeg が渡されればそれで上書き
      //   ・roll は observer 標準の yaw/pitch 内部変数以外に Euler(pitch, yaw, roll) で直接 quat を組む
      function teleport(x, y, z, yawDeg, pitchDeg, rollDeg) {
        camera.position.set(x, y, z);
        if (typeof yawDeg   === 'number') yaw   = THREE.MathUtils.degToRad(yawDeg);
        if (typeof pitchDeg === 'number') pitch = THREE.MathUtils.degToRad(pitchDeg);
        const rollRad = (typeof rollDeg === 'number') ? THREE.MathUtils.degToRad(rollDeg) : 0;
        // Roll があるときは applyYawPitch では扱えないので Euler 全成分で直接構築
        if (rollRad !== 0) {
          _e.set(pitch, yaw, rollRad, 'YXZ');
          camera.quaternion.setFromEuler(_e);
        } else {
          applyYawPitch();
        }
      }
      // 「移動」ボタン: mousedown 時点で値を読む (click では focus 抜けで sync が走る前の値を確保)
      //   さらに dirty フラグを解除して以降は sync 復帰
      function _applyObsTeleport() {
        const x = parseFloat((_by('obs-x') || {}).value) || 0;
        const y = parseFloat((_by('obs-y') || {}).value) || 1;
        const z = parseFloat((_by('obs-z') || {}).value) || 0;
        const yawD   = parseFloat((_by('obs-yaw')   || {}).value);
        const pitchD = parseFloat((_by('obs-pitch') || {}).value);
        const rollD  = parseFloat((_by('obs-roll')  || {}).value);
        teleport(x, y, z,
          isFinite(yawD)   ? yawD   : undefined,
          isFinite(pitchD) ? pitchD : undefined,
          isFinite(rollD)  ? rollD  : undefined);
        log('teleport (' + x.toFixed(2) + ',' + y.toFixed(2) + ',' + z.toFixed(2) +
            ') YPR=(' + (isFinite(yawD)?yawD:'-') + ',' + (isFinite(pitchD)?pitchD:'-') + ',' + (isFinite(rollD)?rollD:'-') + ')', 'ok');
        if (typeof window.__obsClearDirty === 'function') window.__obsClearDirty();
      }
      // mousedown で発火 → focus 抜けによる sync 上書きを回避
      const tpBtn = _by('obs-teleport');
      if (tpBtn) {
        tpBtn.addEventListener('mousedown', (e) => { e.preventDefault(); _applyObsTeleport(); });
        tpBtn.addEventListener('touchstart', (e) => { e.preventDefault(); _applyObsTeleport(); }, { passive: false });
      }
      _bind('obs-overview', 'click', () => { teleport(0, 15, 20, 0, -40, 0); if (window.__obsClearDirty) window.__obsClearDirty(); });
      _bind('obs-top',      'click', () => { teleport(0, 20, 0, 0, -89, 0);  if (window.__obsClearDirty) window.__obsClearDirty(); });
      // Enter で apply (XYZ / YPR どのフィールドからも直接 _applyObsTeleport を呼ぶ)
      //   ・keydown Enter 時点では入力欄が focus 中 = 値は最新 = dirty ガードで sync に触られていない
      //   ・そのまま _applyObsTeleport() を呼べば入力値が確実に反映される
      ['obs-x','obs-y','obs-z','obs-yaw','obs-pitch','obs-roll'].forEach((id) => {
        _bind(id, 'keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            _applyObsTeleport();
            // 入力欄から focus を外して sync 復帰を即発生させる
            if (e.target && typeof e.target.blur === 'function') e.target.blur();
          }
        });
      });

      // Off-Axis トグル (自分に適用) — サーバーへ notify
      const obsOaBtn = _by('obs-offaxis-toggle');
      window.syncObsOaBtn = function() {
        if (!obsOaBtn) return;
        // myDisplay.offaxis は、面タグ ON 時に自動で true になり、ユーザーが OFF を押せば false。
        //   plate タグ時は render 側で強制スナップされるが、UI は myDisplay.offaxis 表示を優先。
        const on = !!myDisplay.offaxis;
        obsOaBtn.textContent = on ? 'ON' : 'OFF';
        obsOaBtn.style.background = on ? '#06b6d4' : '#475569';
        obsOaBtn.style.color = on ? '#083344' : 'white';
      };
      syncObsOaBtn();
      _bind('obs-offaxis-toggle', 'click', () => {
        const wasOn = !!myDisplay.offaxis;
        const nextOn = !wasOn;
        // 排他: sphere モード + overview ON 時は off-axis を ON にできない
        if (nextOn && typeof _sphWorld !== 'undefined' && _sphWorld.active && _sphWorld.mode === 1) {
          log('[offaxis] 排他: sphere overview ON 中は off-axis 不可', 'warn');
          return;
        }
        myDisplay.offaxis = nextOn;
        syncObsOaBtn();
        if (socket && socket.connected) {
          socket.emit('displayConfig', { offaxis: myDisplay.offaxis });
        }
        log('observer offaxis → ' + (myDisplay.offaxis ? 'ON' : 'OFF'), 'ok');
        // snap と offaxis を連動: 両方 ON の状態から offaxis を OFF にしたら snap も OFF
        if (wasOn && !myDisplay.offaxis) {
          const self = (myId != null) ? avatars.get(myId) : null;
          const hasSnap = !!(self && self.customTags && self.customTags.indexOf('snap') >= 0);
          if (hasSnap && socket && socket.connected) {
            socket.emit('avatarTag', { targetId: myId, tag: 'snap', on: false });
            log('offaxis OFF に連動して snap → OFF', 'ok');
          }
        }
      });

      // ========== Canvas 同期 トグル ==========
      //   ON  : window resize / DPR 変化のたびに base/box を canvas 物理サイズに追従
      //   OFF : init と fullscreenchange のみで rebuild (デフォルト)
      const obsCsBtn = _by('obs-canvasync-toggle');
      function syncObsCsBtn() {
        if (!obsCsBtn) return;
        obsCsBtn.textContent = canvasSyncEnabled ? 'ON' : 'OFF';
        obsCsBtn.style.background = canvasSyncEnabled ? '#22c55e' : '#475569';
        obsCsBtn.style.color = canvasSyncEnabled ? '#052e16' : 'white';
      }
      syncObsCsBtn();
      // resize イベント → デバウンス → sync ON なら effective 再計算 + rebuild
      let _csResizeTimer = null;
      let _csLastDpr = window.devicePixelRatio || 1;
      function _canvasSyncOnResize() {
        if (!canvasSyncEnabled) return;
        if (_csResizeTimer) clearTimeout(_csResizeTimer);
        _csResizeTimer = setTimeout(() => {
          _csResizeTimer = null;
          applyCanvasLayout();
          computeAndApplyEffectiveSize('resize sync');
        }, 120);
      }
      window.addEventListener('resize', _canvasSyncOnResize);
      // DPR 変化 (モニタ間ドラッグ, ズーム) → matchMedia で監視
      function _watchDpr() {
        const mq = matchMedia('(resolution: ' + _csLastDpr + 'dppx)');
        const onChange = () => {
          _csLastDpr = window.devicePixelRatio || 1;
          _canvasSyncOnResize();
          _watchDpr(); // 新しい DPR で再監視
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange, { once: true });
        else mq.addListener(onChange);
      }
      try { _watchDpr(); } catch (_) {}

      _bind('obs-canvasync-toggle', 'click', () => {
        canvasSyncEnabled = !canvasSyncEnabled;
        syncObsCsBtn();
        log('canvas 同期 → ' + (canvasSyncEnabled ? 'ON (myDisplay aspect に letterbox)' : 'OFF (window 全体)'), 'ok');
        // canvas レイアウトを即時切替 (letterbox ↔ full window)
        applyCanvasLayout();
        // 実効サイズ再計算 + self avatar base/box 再構築
        computeAndApplyEffectiveSize('sync toggle ' + (canvasSyncEnabled ? 'ON' : 'OFF'));
      });

      // ========== Box表示 トグル ==========
      //   box (壁 + 3cm 内面格子 + hole/border) と avatar 選択枠 (apex/base edges) を
      //   まとめて ON/OFF する。light オブジェクトの選択枠 (__alwaysVisible/__isAvatarEdge 無し)
      //   は影響を受けない。
      const obsBoxBtn = _by('obs-box-toggle');
      function syncObsBoxBtn() {
        if (!obsBoxBtn) return;
        obsBoxBtn.textContent = boxVisibilityEnabled ? 'ON' : 'OFF';
        obsBoxBtn.style.background = boxVisibilityEnabled ? '#22c55e' : '#475569';
        obsBoxBtn.style.color      = boxVisibilityEnabled ? '#052e16' : 'white';
      }
      syncObsBoxBtn();
      function applyBoxVisibility() {
        avatars.forEach((a) => {
          if (a.box) a.box.visible = boxVisibilityEnabled;
          // 視錐台ワイヤー: master は Box トグルと独立で常時表示
          if (a.frustumLines) a.frustumLines.visible = (ROLE === 'master') ? true : boxVisibilityEnabled;
          // 選択中の avatar edge は選択状態に合わせて再評価
          if (a.apexEdges) {
            const sel = (selectedObject === a.apexHit);
            a.apexEdges.visible = boxVisibilityEnabled && sel;
          }
          if (a.baseEdges) {
            const sel = (selectedObject === a.baseHit);
            a.baseEdges.visible = boxVisibilityEnabled && sel;
          }
        });
      }
      _bind('obs-box-toggle', 'click', () => {
        boxVisibilityEnabled = !boxVisibilityEnabled;
        syncObsBoxBtn();
        applyBoxVisibility();
        log('box 表示 → ' + (boxVisibilityEnabled ? 'ON' : 'OFF') + ' (box + 内面格子 + 選択枠)', 'ok');
      });

      // ========== plate1 / plate2 / top / left / right セルフタグ付与ボタン (観測者用) ==========
      //   クリックで自分自身に対して avatarTag(tag名) を toggle emit
      //   サーバー側は role!=master の自己 plate タグに限り受理するよう緩和済み
      const _obsSelfTags = ['plate1', 'plate2', 'top', 'left', 'right', 'snap'];
      function _syncObsPlateButtons() {
        const self = (myId != null) ? avatars.get(myId) : null;
        const tags = (self && self.customTags) ? self.customTags : [];
        _obsSelfTags.forEach((tag) => {
          const btn = _by('obs-' + tag + '-toggle');
          if (!btn) return;
          const on = tags.indexOf(tag) >= 0;
          btn.style.background = on ? '#06b6d4' : '#475569';
          btn.style.color      = on ? '#083344' : 'white';
        });
      }
      window.__syncObsPlateButtons = _syncObsPlateButtons;
      _obsSelfTags.forEach((tag) => {
        _bind('obs-' + tag + '-toggle', 'click', () => {
          if (!myId || !socket || !socket.connected) return;
          const self = avatars.get(myId);
          const tags = (self && self.customTags) ? self.customTags : [];
          const nextOn = !(tags.indexOf(tag) >= 0);
          socket.emit('avatarTag', { targetId: myId, tag: tag, on: nextOn });
          log('self ' + tag + ' → ' + (nextOn ? 'ON' : 'OFF'), 'ok');
          // snap と offaxis を連動
          if (tag === 'snap') {
            if (nextOn && !myDisplay.offaxis) {
              // snap ON → offaxis も ON
              myDisplay.offaxis = true;
              if (typeof syncObsOaBtn === 'function') syncObsOaBtn();
              socket.emit('displayConfig', { offaxis: true });
              log('snap ON に連動して offaxis → ON', 'ok');
            } else if (!nextOn && myDisplay.offaxis) {
              // 両方 ON の状態から snap を OFF → offaxis も OFF
              myDisplay.offaxis = false;
              if (typeof syncObsOaBtn === 'function') syncObsOaBtn();
              socket.emit('displayConfig', { offaxis: false });
              log('snap OFF に連動して offaxis → OFF', 'ok');
            }
            // snap OFF → A/F 強制面も OFF (仕様 2 = C 連動)
            if (!nextOn && window.__forcedSnapFace) {
              window.__forcedSnapFace = null;
              if (typeof window.__syncObsSnapFaceButtons === 'function') window.__syncObsSnapFaceButtons();
              log('snap OFF に連動して A/F 強制面 → OFF', 'ok');
            }
          }
        });
      });
      _syncObsPlateButtons();

      // ========== A面 / F面 強制スナップトグル (球体モード専用) ==========
      //   仕様:
      //     1,α: A/F 排他 (A ON→F OFF, F ON→A OFF)
      //     2,A+C: A/F ON → snap タグ自動 ON / snap タグ OFF → A/F 自動 OFF
      //     3,I:   A/F ON → offaxis 自動 ON (既存 snap↔offaxis 連動と同等)
      //     4,a:   球体モードのみ。平面モードでは非表示
      //     5,y:   window.__forcedSnapFace が URL FORCED_FACE パラメータより優先
      //   顔名: 'A' → '+X' (壁-box +X face), 'F' → '-Z' (壁-box -Z face)
      window.__forcedSnapFace = window.__forcedSnapFace || null; // null | '+X' | '-Z'
      const _FACE_MAP_LABEL_TO_NAME = { A: '+X', F: '-Z' };
      function _syncObsSnapFaceButtons() {
        const aBtn = _by('obs-snap-face-a-toggle');
        const fBtn = _by('obs-snap-face-f-toggle');
        const sphereMode = (window.__sceneMode === 'sphere');
        [aBtn, fBtn].forEach((b) => {
          if (!b) return;
          b.style.display = sphereMode ? '' : 'none';
        });
        if (aBtn) {
          const on = (window.__forcedSnapFace === '+X');
          aBtn.style.background = on ? '#06b6d4' : '#475569';
          aBtn.style.color      = on ? '#083344' : 'white';
        }
        if (fBtn) {
          const on = (window.__forcedSnapFace === '-Z');
          fBtn.style.background = on ? '#06b6d4' : '#475569';
          fBtn.style.color      = on ? '#083344' : 'white';
        }
      }
      window.__syncObsSnapFaceButtons = _syncObsSnapFaceButtons;

      function _ensureSnapOn() {
        if (!myId || !socket || !socket.connected) return;
        const self = avatars.get(myId);
        const has = !!(self && self.customTags && self.customTags.indexOf('snap') >= 0);
        if (!has) {
          socket.emit('avatarTag', { targetId: myId, tag: 'snap', on: true });
        }
        if (!myDisplay.offaxis) {
          myDisplay.offaxis = true;
          try { socket.emit('displayConfig', { offaxis: true }); } catch (_) {}
          if (typeof syncObsOaBtn === 'function') syncObsOaBtn();
        }
      }

      function _toggleSnapFace(label) {
        if (window.__sceneMode !== 'sphere') { log('A/F面スナップは球体モードのみ', 'warn'); return; }
        const faceName = _FACE_MAP_LABEL_TO_NAME[label];
        if (!faceName) return;
        if (window.__forcedSnapFace === faceName) {
          // 同じボタンを押した → OFF
          window.__forcedSnapFace = null;
          log(label + '面スナップ → OFF', 'ok');
        } else {
          // 排他: 別の face へ切替 (or 新規 ON)
          window.__forcedSnapFace = faceName;
          log(label + '面スナップ → ON (face=' + faceName + ')', 'ok');
          // snap + offaxis 自動 ON
          _ensureSnapOn();
          // self-snap cache をクリアして次フレームで強制 face を選択
          try { _snapSelfCache = null; } catch (_) {}
        }
        _syncObsSnapFaceButtons();
      }
      _bind('obs-snap-face-a-toggle', 'click', () => _toggleSnapFace('A'));
      _bind('obs-snap-face-f-toggle', 'click', () => _toggleSnapFace('F'));
      _syncObsSnapFaceButtons();

      // BGM トグル (リロード時は常に OFF から開始、localStorage 永続化なし)
      _bind('obs-bgm-toggle', 'click', () => {
        if (typeof _bgm !== 'undefined' && _bgm) _bgm.setEnabled(!_bgm.enabled);
      });

      // ========== FOV 入力 (Enter で適応) ==========
      //   camera.fov (vertical) を書き換え + apex-base 距離 d = H / (2 tan(fov/2)) を再計算。
      //   base サイズは effectiveDisplaySize (m) のまま → FOV に応じて apex が近づく/遠ざかる。
      //   他の observer 入力欄と同じく: input で dirty、Enter で apply + blur、
      //   tick で camera.fov を入力欄に反映 (dirty/focus 中は上書きしない)。
      let _obsFovDirty = false;
      const _obsFovInput = _by('obs-fov');
      if (_obsFovInput) _obsFovInput.value = String(Math.round(camera.fov));

      function applyObsFov() {
        const el = _by('obs-fov');
        if (!el) return;
        const v = parseFloat(el.value);
        if (!isFinite(v) || v < 10 || v > 170) {
          log('FOV 不正 (10 〜 170°)', 'err');
          return;
        }
        camera.fov = v;
        camera.updateProjectionMatrix();
        // apex-base 距離 d を FOV から算出 (垂直/水平の小さい方 = base 全体が viewport 内に収まる距離)
        const vfov = v * Math.PI / 180;
        const asp  = camera.aspect || (window.innerWidth / window.innerHeight);
        const hfov = 2 * Math.atan(Math.tan(vfov / 2) * asp);
        const H = (effectiveDisplaySize && effectiveDisplaySize.height) || 0.2;
        const W = (effectiveDisplaySize && effectiveDisplaySize.width)  || 0.3;
        const dV = H / (2 * Math.tan(vfov / 2));
        const dH = W / (2 * Math.tan(hfov / 2));
        const d = Math.max(0.02, Math.min(dV, dH));
        SELF_FRUSTUM_DEPTH = d;
        if (myId) rebuildAvatarFrustum(myId, effectiveDisplaySize, d);
        log('FOV → ' + v.toFixed(0) + '° / apex-base = ' + d.toFixed(3) + 'm', 'ok');
      }
      _bind('obs-fov', 'input',   () => { _obsFovDirty = true; });
      _bind('obs-fov', 'change',  () => { applyObsFov(); _obsFovDirty = false; });
      _bind('obs-fov', 'keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyObsFov();
          _obsFovDirty = false;
          if (e.target && e.target.blur) e.target.blur();
        }
      });
      // tick からも呼ばれる: camera.fov → 入力欄 (dirty/focus 中は上書きしない)
      window.__obsSyncFovInput = function() {
        if (!_obsFovInput) return;
        if (_obsFovDirty) return;
        if (document.activeElement === _obsFovInput) return;
        _obsFovInput.value = Math.round(camera.fov).toString();
      };
      // 表示サイズ入力: ユーザーが手入力したら自動再取得を停止 (手動優先)
      function pushDisplaySize() {
        const w = parseFloat((_by('obs-display-w') || {}).value) || 0.3;
        const h = parseFloat((_by('obs-display-h') || {}).value) || 0.2;
        myDisplay.width = w; myDisplay.height = h;
        _displaySizeManuallyEdited = true;
        // 永続化 (forceDisplaySize と同一ストレージキー)
        try { localStorage.setItem('space2.myDisplaySize', JSON.stringify({ w, h })); } catch (_) {}
        // overlay カメラ距離 + 窓枠 shape を新サイズへ追従 (forceDisplaySize と同処理)
        try {
          if (typeof applyCanvasLayout === 'function') applyCanvasLayout();
        } catch (e) { log('applyCanvasLayout err: ' + e.message, 'err'); }
        try {
          if (typeof computeAndApplyEffectiveSize === 'function') {
            computeAndApplyEffectiveSize('pushDisplaySize');
          }
        } catch (e) { log('computeAndApplyEffectiveSize err: ' + e.message, 'err'); }
        log('display 手動: ' + w.toFixed(3) + '×' + h.toFixed(3) + 'm (localStorage 保存 + applyCanvasLayout + effective 再計算)', 'ok');
      }
      _bind('obs-display-w', 'change', pushDisplaySize);
      _bind('obs-display-h', 'change', pushDisplaySize);

      // ========== 対角インチ + ネイティブ解像度 → PPI 再計算 ==========
      //   入室時の自動推定 (screen.width × dpr) をそのまま解像度入力欄に埋めておき、
      //   ユーザーは対角インチを追記/修正 + Enter or「再計算」ボタンで W×H を厳密算出。
      //   ※ localStorage 継承しない (毎起動で入力し直し、明示的操作を尊重)
      //   ※ screen.width × dpr は Mac Retina では native 解像度と一致するが、Windows 100%
      //      スケーリングでは 96 dpi 基準となり実 native と異なることがあるので、
      //      ユーザーが実測値に置き換える運用を推奨。
      const _initSW = Math.round((screen.width  || 0) * (window.devicePixelRatio || 1));
      const _initSH = Math.round((screen.height || 0) * (window.devicePixelRatio || 1));
      {
        const rwInp = _by('obs-display-res-w');
        const rhInp = _by('obs-display-res-h');
        if (rwInp && _initSW > 0) rwInp.value = _initSW;
        if (rhInp && _initSH > 0) rhInp.value = _initSH;
      }
      function applyDiagResCalc() {
        const inch = parseFloat((_by('obs-display-diag')   || {}).value);
        const rw   = parseFloat((_by('obs-display-res-w') || {}).value);
        const rh   = parseFloat((_by('obs-display-res-h') || {}).value);
        if (!isFinite(inch) || inch < 3 || inch > 100) {
          log('対角インチが不正 (3-100)', 'err'); return;
        }
        if (!isFinite(rw) || !isFinite(rh) || rw < 200 || rh < 200) {
          log('解像度が不正 (>= 200)', 'err'); return;
        }
        const diagPx = Math.hypot(rw, rh);
        const ppi = diagPx / inch;
        const wm  = (rw / ppi) * 0.0254;
        const hm  = (rh / ppi) * 0.0254;
        myDisplay.width  = wm;
        myDisplay.height = hm;
        _displaySizeManuallyEdited = true;
        const winp = _by('obs-display-w');
        const hinp = _by('obs-display-h');
        if (winp) winp.value = wm.toFixed(4);
        if (hinp) hinp.value = hm.toFixed(4);
        // ※ space3: myDisplay の更新のみ。avatar rebuild / emit は行わない
        //   (base/box サイズ変更は入室時と fullscreen 時のみ)
        log('display 再計算: diag=' + inch.toFixed(1) + '" res=' + rw + '×' + rh +
            ' → PPI=' + ppi.toFixed(1) + ' → ' + wm.toFixed(4) + '×' + hm.toFixed(4) + 'm (myDisplay 更新、avatar は据置)', 'ok');
      }
      _bind('obs-display-calc', 'click', applyDiagResCalc);
      // Enter で発火 (どのフィールドからも)
      ['obs-display-diag','obs-display-res-w','obs-display-res-h'].forEach((id) => {
        _bind(id, 'keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            applyDiagResCalc();
            if (e.target && e.target.blur) e.target.blur();
          }
        });
      });

      // ========== camera XYZ + YPR リアルタイム反映 (dirty ガード付き) ==========
      //   毎フレーム camera.position/quaternion を入力欄に書き戻す。
      //   ただし:
      //     ・focus 中のフィールドは触らない
      //     ・ユーザーが `input` イベントで編集した field は dirty=true → 上書き停止
      //       (これにより「入力 → ボタンクリックで focus 抜け → 即上書き」レースを回避)
      //     ・「移動」ボタン適用完了で dirty をクリア → 以降 sync 復帰
      const _obsIds = ['obs-x','obs-y','obs-z','obs-yaw','obs-pitch','obs-roll'];
      const _obsInputs = _obsIds.map(_by);
      const _obsDirty  = { 'obs-x': false, 'obs-y': false, 'obs-z': false,
                           'obs-yaw': false, 'obs-pitch': false, 'obs-roll': false };
      _obsIds.forEach((id) => {
        _bind(id, 'input', () => { _obsDirty[id] = true; });
      });
      function _obsClearDirty() {
        for (const k in _obsDirty) _obsDirty[k] = false;
      }
      window.__obsClearDirty = _obsClearDirty;   // teleport から呼び戻す
      const _obsEulerRead = new THREE.Euler(0, 0, 0, 'YXZ');
      function _obsSyncInputsFromCamera() {
        const focused = document.activeElement;
        const [ix, iy, iz, iyaw, ip, ir] = _obsInputs;
        const put = (el, id, val) => {
          if (!el) return;
          if (focused === el) return;
          if (_obsDirty[id]) return;
          el.value = val;
        };
        put(ix, 'obs-x', camera.position.x.toFixed(2));
        put(iy, 'obs-y', camera.position.y.toFixed(2));
        put(iz, 'obs-z', camera.position.z.toFixed(2));
        _obsEulerRead.setFromQuaternion(camera.quaternion, 'YXZ');
        put(iyaw, 'obs-yaw',   THREE.MathUtils.radToDeg(_obsEulerRead.y).toFixed(0));
        put(ip,   'obs-pitch', THREE.MathUtils.radToDeg(_obsEulerRead.x).toFixed(0));
        put(ir,   'obs-roll',  THREE.MathUtils.radToDeg(_obsEulerRead.z).toFixed(0));
      }
      // updater として毎フレーム呼ぶ
      updaters.push(() => _obsSyncInputsFromCamera());
      // FOV 入力欄も毎フレーム camera.fov に同期 (dirty/focus 中は上書きしない)
      updaters.push(() => { if (window.__obsSyncFovInput) window.__obsSyncFovInput(); });
      // 起動直後にも一度反映
      _obsSyncInputsFromCamera();
      if (window.__obsSyncFovInput) window.__obsSyncFovInput();

      // ========== フルスクリーン (旧 /test/space から継承) ==========
      //   ・obs-fullscreen ボタン: html 要素で requestFullscreen
      //   ・解除は Enter キー (fs-exit-btn は廃止済み) — window keydown handler で処理
      //   ・fullscreenchange 監視: body.fs-mode class を付け外し
      //       → CSS で status/panel/log/ui-toggle 一括非表示
      //   ・resize もイベント経由で呼ばれるが念のため手動更新
      _bind('obs-fullscreen', 'click', () => {
        const el = document.documentElement;
        if (el.requestFullscreen) el.requestFullscreen().catch((e) => log('fullscreen err: ' + e.message, 'err'));
        else log('requestFullscreen 非対応ブラウザ', 'err');
      });
      // ⌥ (Option/Alt) + Shift + Enter: obs-fullscreen ショートカット (observer only)
      window.addEventListener('keydown', (e) => {
        if (ROLE !== 'observer') return;
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
        if (!(e.altKey && e.shiftKey) || (e.code !== 'Enter' && e.code !== 'NumpadEnter')) return;
        e.preventDefault();
        const el = document.documentElement;
        if (el.requestFullscreen) el.requestFullscreen().catch((err) => log('fullscreen err: ' + err.message, 'err'));
        else log('requestFullscreen 非対応ブラウザ', 'err');
      });
      // Enter キー: フルスクリーン中なら解除 (INPUT/SELECT フォーカス中は無視)
      window.addEventListener('keydown', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
        if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
        if (document.fullscreenElement) {
          e.preventDefault();
          if (document.exitFullscreen) document.exitFullscreen();
        }
      });
      document.addEventListener('fullscreenchange', () => {
        const active = !!document.fullscreenElement;
        document.body.classList.toggle('fs-mode', active);
        // canvas レイアウト再適用 (letterbox / 全体) + サイズ確定
        applyCanvasLayout();
        log('fullscreen ' + (active ? 'ON' : 'OFF'), 'ok');
        // canvas 物理サイズが変化 → 実効サイズを再計算 → self avatar 再構築 + emit
        //   ※ fullscreenchange は FS 遷移「開始時」にも発火することがあり、直後の
        //      canvas サイズはまだ切替わっていないケースがある。
        //   → 実際に canvas rect が安定するまで rAF ×2 + 250ms 待って rebuild。
        //      更にサイズが後から動く場合に備え、複数回チェックして変化があれば追加 rebuild。
        const tag = 'fullscreen ' + (active ? 'ON' : 'OFF');
        let lastW = 0, lastH = 0, attempts = 0;
        const settle = () => {
          const r = renderer.domElement.getBoundingClientRect();
          if (Math.abs(r.width - lastW) > 0.5 || Math.abs(r.height - lastH) > 0.5) {
            lastW = r.width; lastH = r.height;
            computeAndApplyEffectiveSize(tag + ' settle#' + attempts);
            // 効果7 窓枠も fullscreen 遷移中のサイズ変化に追従させる
            applyCanvasLayout();
          }
          attempts++;
          if (attempts < 5) setTimeout(settle, 120);
        };
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(settle, 50)));
      });
      // F キーでもフルスクリーン切替 (旧 /test/space 準拠)
      window.addEventListener('keydown', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
        if (e.code === 'KeyF') {
          if (document.fullscreenElement) document.exitFullscreen();
          else document.documentElement.requestFullscreen().catch(() => {});
        }
      });
    }

    // ============================================================
    // MASTER セットアップ (クライアント選択 + 強制ポーズ + Off-Axis + viewerEye)
    // ============================================================
    function setupMaster() {
      // TransformControls ギズモの遅延初期化 (TransformControls スクリプトロード後)
      _initMasterGizmos();
      // ペイントモード toggle (木 / 川 / 空) — exclusive
      const _paintBtns = Array.from(document.querySelectorAll('.m-paint-toggle'));
      function _syncMasterPaintButtons() {
        const cur = window.__currentPaintMode || null;
        _paintBtns.forEach((btn) => {
          const on = (btn.dataset.mode === cur);
          btn.style.background = on ? '#22c55e' : '#475569';
          btn.style.color      = on ? '#052e16' : 'white';
        });
      }
      window.__syncMasterPaintButtons = _syncMasterPaintButtons;
      _paintBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!socket || !socket.connected) return;
          const m = btn.dataset.mode;
          const next = (window.__currentPaintMode === m) ? null : m;
          socket.emit('paintMode', { mode: next });
        });
      });
      _syncMasterPaintButtons();
      // ========== dirty フラグ ヘルパ (input echo 焼き潰し防止) ==========
      //   ・全 master 入力欄で `input` イベント → dirty=true
      //   ・socket echo (viewerEye / moveConfig / fogConfig / forcePose) 受信時、
      //     dirty ならその field を上書きしない
      //   ・apply 完了で該当 field をクリア
      const _mDirty = {};
      function _mMarkDirty(id) { _mDirty[id] = true; }
      function _mIsDirty(id) { return !!_mDirty[id]; }
      function _mClearDirty(...ids) {
        if (ids.length === 0) { for (const k in _mDirty) _mDirty[k] = false; return; }
        for (const id of ids) _mDirty[id] = false;
      }
      // window に露出して socket ハンドラから参照可能に
      window.__mIsDirty = _mIsDirty;
      // input イベント一括登録
      ['m-x','m-y','m-z','m-yaw','m-pitch','m-roll',
       've-x','ve-y','ve-z',
       'm-move-sens','m-fog-density'
      ].forEach((id) => _bind(id, 'input', () => _mMarkDirty(id)));

      // ボタンを mousedown で即発火する共通バインダ
      //   click は mouseup 相当で focus 抜けの後に走るため、mousedown で先手
      function bindApplyMousedown(btnId, applyFn) {
        const btn = _by(btnId);
        if (!btn) return;
        btn.addEventListener('mousedown',  (e) => { e.preventDefault(); applyFn(); });
        btn.addEventListener('touchstart', (e) => { e.preventDefault(); applyFn(); }, { passive: false });
      }

      // Enter で直接 apply + blur を仕込む共通バインダ
      function bindEnterApply(inputIds, applyFn) {
        inputIds.forEach((id) => {
          _bind(id, 'keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              applyFn();
              if (e.target && typeof e.target.blur === 'function') e.target.blur();
            }
          });
        });
      }

      // クライアント選択
      //   ドロップダウン値の prefix で分岐:
      //     ・'av:<id>'  → クライアント (avatar) 選択 → selectedClientId 更新
      //     ・'obj:<id>' → シーンオブジェクト選択 → selectObject(sphere)
      //     ・空          → 選択解除
      const selEl = _by('m-client-select');
      _bind('m-client-select', 'change', () => {
        const raw = selEl ? selEl.value : '';
        if (raw.indexOf('av:') === 0) {
          selectedClientId = raw.substring(3);
          selectObject(null);
        } else if (raw.indexOf('obj:') === 0) {
          const oid = raw.substring(4);
          selectedClientId = '';
          const rec = sceneLightObjects.get(oid);
          if (rec) selectObject(rec.sphere);
        } else {
          selectedClientId = '';
          selectObject(null);
        }
        readCurrentToInputs();
        if (window.__syncMasterTagButtons)  window.__syncMasterTagButtons();
        if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();
      });

      // ========== カスタムタグ付与 (hole_test 等) ==========
      //   ・選択中クライアントに entryTag がある (= observer) 時のみ行を表示
      //   ・ボタンクリックで avatarTag emit (server 経由で全クライアント反映)
      //   ・ボタン状態は選択中クライアントの customTags を反映
      const _tagRow = _by('m-avatar-tags-row');
      const _tagBtns = _tagRow ? Array.from(_tagRow.querySelectorAll('.m-tag-toggle')) : [];
      window.__syncMasterTagButtons = function() {
        if (!_tagRow) return;
        const a = selectedClientId ? avatars.get(selectedClientId) : null;
        const hasEntry = !!(a && a.entryTag);
        _tagRow.style.display = hasEntry ? 'flex' : 'none';
        if (!hasEntry) return;
        const cur = (a.customTags || []);
        _tagBtns.forEach((btn) => {
          const tag = btn.getAttribute('data-tag');
          const on  = cur.indexOf(tag) >= 0;
          btn.classList.toggle('on', on);
          btn.textContent = tag + (on ? ' ✓' : '');
        });
      };
      // クリックで tag ON/OFF を送信
      _tagBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!selectedClientId) { log('未選択', 'err'); return; }
          const a = avatars.get(selectedClientId);
          if (!a || !a.entryTag) { log('entry tag 無しには付与不可', 'err'); return; }
          const tag = btn.getAttribute('data-tag');
          const cur = a.customTags || [];
          const nextOn = (cur.indexOf(tag) < 0);
          if (socket && socket.connected) {
            socket.emit('avatarTag', { targetId: selectedClientId, tag, on: nextOn });
          }
          log('avatarTag → ' + a.entryTag + ' ' + tag + ' = ' + (nextOn ? 'ON' : 'OFF'), 'ok');
        });
      });
      // 起動時にも 1 度呼んで初期非表示に
      if (window.__syncMasterTagButtons) window.__syncMasterTagButtons();

      // 適用 (強制ポーズ)
      function applyForcePose() {
        if (!selectedClientId) { log('未選択', 'err'); return; }
        const x = parseFloat((_by('m-x') || {}).value) || 0;
        const y = parseFloat((_by('m-y') || {}).value) || 0;
        const z = parseFloat((_by('m-z') || {}).value) || 0;
        const yaw   = THREE.MathUtils.degToRad(parseFloat((_by('m-yaw')   || {}).value) || 0);
        const pitch = THREE.MathUtils.degToRad(parseFloat((_by('m-pitch') || {}).value) || 0);
        const roll  = THREE.MathUtils.degToRad(parseFloat((_by('m-roll')  || {}).value) || 0);
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
        if (socket && socket.connected) {
          socket.emit('controlPose', {
            targetId: selectedClientId,
            x, y, z,
            qx: q.x, qy: q.y, qz: q.z, qw: q.w,
          });
        }
        log('force pose → ' + selectedClientId.substring(0, 6), 'ok');
      }
      bindApplyMousedown('m-apply', () => {
        applyForcePose();
        _mClearDirty('m-x','m-y','m-z','m-yaw','m-pitch','m-roll');
      });
      bindEnterApply(['m-x','m-y','m-z','m-yaw','m-pitch','m-roll'], () => {
        applyForcePose();
        _mClearDirty('m-x','m-y','m-z','m-yaw','m-pitch','m-roll');
      });

      // 現在値読込
      function readCurrentToInputs() {
        if (!selectedClientId) return;
        const a = avatars.get(selectedClientId);
        if (!a) return;
        const p = a.grp.position;
        const set = (id, v) => { const el = _by(id); if (el) el.value = v; };
        set('m-x', p.x.toFixed(2));
        set('m-y', p.y.toFixed(2));
        set('m-z', p.z.toFixed(2));
        const e = new THREE.Euler().setFromQuaternion(a.grp.quaternion, 'YXZ');
        set('m-yaw',   THREE.MathUtils.radToDeg(e.y).toFixed(0));
        set('m-pitch', THREE.MathUtils.radToDeg(e.x).toFixed(0));
        set('m-roll',  THREE.MathUtils.radToDeg(e.z).toFixed(0));
      }
      _bind('m-readcurrent', 'click', () => {
        _mClearDirty('m-x','m-y','m-z','m-yaw','m-pitch','m-roll');
        readCurrentToInputs();
      });

      // Off-Axis (選択中クライアントの display.offaxis をトグル)
      const _masterDisplayCache = new Map(); // id → display
      window.syncMasterOaBtn = function(display) {
        if (display) _masterDisplayCache.set(selectedClientId, display);
        const d = _masterDisplayCache.get(selectedClientId) || {};
        const btn = _by('m-offaxis-toggle');
        if (btn) {
          btn.textContent = d.offaxis ? 'ON' : 'OFF';
          btn.style.background = d.offaxis ? '#06b6d4' : '#475569';
          btn.style.color = d.offaxis ? '#083344' : 'white';
        }
        const ds = _by('m-display-size');
        if (ds) {
          if (typeof d.width === 'number' && typeof d.height === 'number') {
            ds.textContent = 'サイズ: ' + d.width.toFixed(2) + '×' + d.height.toFixed(2) + 'm';
          } else {
            ds.textContent = 'サイズ: --';
          }
        }
      };
      _bind('m-offaxis-toggle', 'click', () => {
        if (!selectedClientId) { log('未選択', 'err'); return; }
        const cur = _masterDisplayCache.get(selectedClientId) || { offaxis: false };
        const newVal = !cur.offaxis;
        if (socket && socket.connected) {
          socket.emit('displayConfig', { targetId: selectedClientId, offaxis: newVal });
        }
        log('master offaxis[' + selectedClientId.substring(0, 6) + '] → ' + (newVal ? 'ON' : 'OFF'), 'ok');
      });

      // 全オブザーバーに一括適用 (master / camera role は対象外)
      //   ・ローカル状態 _allObsOffaxisOn を保持してトグル
      //   ・現入室中の observer に即座に displayConfig を emit (即時適用)
      //   ・後から入室する observer への自動適用はしない (必要ならもう一度押す)
      let _allObsOffaxisOn = false;
      function _syncAllObsOffaxisBtn() {
        const b = _by('m-offaxis-all-toggle');
        if (!b) return;
        b.textContent = '全 observer: ' + (_allObsOffaxisOn ? 'ON' : 'OFF');
        b.style.background = _allObsOffaxisOn ? '#06b6d4' : '#475569';
        b.style.color      = _allObsOffaxisOn ? '#083344' : 'white';
      }
      _syncAllObsOffaxisBtn();
      _bind('m-offaxis-all-toggle', 'click', () => {
        _allObsOffaxisOn = !_allObsOffaxisOn;
        _syncAllObsOffaxisBtn();
        if (!socket || !socket.connected) return;
        let cnt = 0;
        avatars.forEach((a, aid) => {
          if (!a || a.role !== 'observer') return;   // master / camera は除外
          socket.emit('displayConfig', { targetId: aid, offaxis: _allObsOffaxisOn });
          cnt++;
        });
        log('master offaxis ALL observers (' + cnt + ') → ' + (_allObsOffaxisOn ? 'ON' : 'OFF'), 'ok');
      });

      // viewerEye
      function applyViewerEye() {
        const x = parseFloat((_by('ve-x') || {}).value) || 0;
        const y = parseFloat((_by('ve-y') || {}).value) || 1.3;
        const z = parseFloat((_by('ve-z') || {}).value) || 0;
        if (socket && socket.connected) socket.emit('viewerEye', { x, y, z });
        _mClearDirty('ve-x','ve-y','ve-z');
        log('viewerEye → (' + x + ',' + y + ',' + z + ')', 'ok');
      }
      bindApplyMousedown('ve-apply', applyViewerEye);
      bindEnterApply(['ve-x','ve-y','ve-z'], applyViewerEye);

      // 移動感度 (master が変更 → server 経由で全クライアントに配信)
      function applyMoveSens() {
        const el = _by('m-move-sens');
        if (!el) return;
        const v = parseFloat(el.value);
        if (isNaN(v)) return;
        if (socket && socket.connected) socket.emit('moveConfig', { sensitivity: v });
        _mClearDirty('m-move-sens');
        log('move sens emit → ' + v + ' px/m', 'ok');
      }
      bindApplyMousedown('m-move-sens-apply', applyMoveSens);
      bindEnterApply(['m-move-sens'], applyMoveSens);

      // FogExp2 密度 (master が変更 → server 経由で全クライアントに配信)
      function applyFogDensity() {
        const el = _by('m-fog-density');
        if (!el) return;
        const d = parseFloat(el.value);
        if (isNaN(d)) return;
        if (socket && socket.connected) socket.emit('fogConfig', { density: d });
        _mClearDirty('m-fog-density');
        log('fog density emit → ' + d.toFixed(3), 'ok');
      }
      bindApplyMousedown('m-fog-apply', applyFogDensity);
      bindEnterApply(['m-fog-density'], applyFogDensity);

      // ==================================================
      // 右クリック コンテキストメニュー (master のみ)
      // ==================================================
      const cmenu = document.getElementById('context-menu');
      function hideContextMenu() { if (cmenu) cmenu.style.display = 'none'; }
      if (renderer && renderer.domElement) {
        renderer.domElement.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (!cmenu) return;
          // 画面端で切れないよう左上位置を軽くクランプ
          const menuW = 160, menuH = 60;
          const x = Math.min(e.clientX, window.innerWidth  - menuW - 6);
          const y = Math.min(e.clientY, window.innerHeight - menuH - 6);
          cmenu.style.left = x + 'px';
          cmenu.style.top  = y + 'px';
          cmenu.style.display = 'block';
        });
      }
      // 外側クリック / Esc で閉じる
      document.addEventListener('click', (e) => {
        if (!cmenu) return;
        if (!cmenu.contains(e.target)) hideContextMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideContextMenu();
      });
      // メニュー項目クリック
      if (cmenu) {
        cmenu.querySelectorAll('button[data-action]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.getAttribute('data-action');
            if (action === 'light') {
              if (socket && socket.connected) {
                socket.emit('sceneObjectCreate', { type: 'light', x: 0, y: 2, z: 0 });
              }
              log('sceneObjectCreate → light (0,2,0)', 'ok');
            }
            hideContextMenu();
          });
        });
      }

      // ==================================================
      // 選択中シーンオブジェクトの光強度スライダー
      // ==================================================
      const _lightRow = _by('m-light-intensity-row');
      const _lightInp = _by('m-light-intensity');
      const _lightVal = _by('m-light-intensity-val');
      // 選択中の scene light object id を返す (selectedObject 経由)
      function _currentSelectedLightId() {
        if (!selectedObject) return null;
        const id = selectedObject.userData && selectedObject.userData.sceneObjectId;
        if (!id) return null;
        const rec = sceneLightObjects.get(id);
        if (!rec) return null;
        return (rec.tags.indexOf('light') >= 0) ? id : null;
      }
      // スライダー UI 状態を選択中オブジェクトの config.intensity に同期
      window.__syncMasterLightSlider = function() {
        if (!_lightRow) return;
        const id = _currentSelectedLightId();
        if (!id) { _lightRow.style.display = 'none'; return; }
        const rec = sceneLightObjects.get(id);
        if (!rec || !rec.config || typeof rec.config.intensity !== 'number') {
          _lightRow.style.display = 'none';
          return;
        }
        _lightRow.style.display = 'flex';
        if (_lightInp) _lightInp.value = String(rec.config.intensity);
        if (_lightVal) _lightVal.textContent = rec.config.intensity.toFixed(2);
      };
      // スライダー変更で intensity を server にリアルタイム送信 (スロットル 50ms)
      let _lightThrottle = 0;
      if (_lightInp) {
        _lightInp.addEventListener('input', () => {
          const id = _currentSelectedLightId();
          if (!id) return;
          const v = parseFloat(_lightInp.value);
          if (!isFinite(v)) return;
          const rec = sceneLightObjects.get(id);
          rec.config.intensity = v;
          if (rec.light) rec.light.intensity = v;
          if (_lightVal) _lightVal.textContent = v.toFixed(2);
          const now = performance.now();
          if (now - _lightThrottle < 50) return;
          _lightThrottle = now;
          if (socket && socket.connected) {
            socket.emit('sceneObjectConfig', { id, config: { intensity: v } });
          }
        });
        _lightInp.addEventListener('change', () => {
          const id = _currentSelectedLightId();
          if (!id) return;
          const v = parseFloat(_lightInp.value);
          if (!isFinite(v)) return;
          if (socket && socket.connected) {
            socket.emit('sceneObjectConfig', { id, config: { intensity: v } });
          }
        });
      }
      // 選択変化に反応 (selectObject をラップ)
      const _origSelectObject = selectObject;
      // 上書き不可なので、代替として updateSelectionHint 拡張
      const _origUpdateSelectionHint = window.__origUpdateSelectionHint || null;
      // 毎フレーム selectedObject を軽く監視 (簡素化) — 選択切替時のみ動く
      let _lastSelHint = null;
      updaters.push(() => {
        const cur = selectedObject;
        if (cur !== _lastSelHint) {
          _lastSelHint = cur;
          if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();
        }
      });
      if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();

      // ==================================================
      // space3 環境光 スライダー (AmbientLight 強度、全クライアント配信)
      //   light タグ PointLight とは別系統。全体ベース照度を制御。
      // ==================================================
      const _ambInp = _by('m-scene-ambient');
      const _ambVal = _by('m-scene-ambient-val');
      window.__syncMasterAmbientSlider = function(intensity) {
        if (!_ambInp || !_ambVal) return;
        if (typeof intensity !== 'number') intensity = sceneAmbient ? sceneAmbient.intensity : 0.87;
        _ambInp.value = String(intensity);
        _ambVal.textContent = intensity.toFixed(2);
      };
      let _ambThrottle = 0;
      if (_ambInp) {
        _ambInp.addEventListener('input', () => {
          const v = parseFloat(_ambInp.value);
          if (!isFinite(v)) return;
          if (sceneAmbient) sceneAmbient.intensity = v;
          if (_ambVal) _ambVal.textContent = v.toFixed(2);
          const now = performance.now();
          if (now - _ambThrottle < 50) return;
          _ambThrottle = now;
          if (socket && socket.connected) socket.emit('sceneAmbient', { intensity: v });
        });
        _ambInp.addEventListener('change', () => {
          const v = parseFloat(_ambInp.value);
          if (!isFinite(v)) return;
          if (socket && socket.connected) socket.emit('sceneAmbient', { intensity: v });
        });
      }
      if (window.__syncMasterAmbientSlider) window.__syncMasterAmbientSlider();

      // ==================================================
      // 平行光源 (DirectionalLight) 強度スライダー (0-3)
      // ==================================================
      const _dirInp = _by('m-scene-dir');
      const _dirVal = _by('m-scene-dir-val');
      window.__syncMasterDirSlider = function(intensity) {
        if (!_dirInp || !_dirVal) return;
        if (typeof intensity !== 'number') intensity = dirLight ? dirLight.intensity : 1.0;
        _dirInp.value = String(intensity);
        _dirVal.textContent = intensity.toFixed(2);
      };
      let _dirThrottle = 0;
      if (_dirInp) {
        _dirInp.addEventListener('input', () => {
          const v = parseFloat(_dirInp.value);
          if (!isFinite(v)) return;
          if (dirLight) dirLight.intensity = v;
          if (_dirVal) _dirVal.textContent = v.toFixed(2);
          const now = performance.now();
          if (now - _dirThrottle < 50) return;
          _dirThrottle = now;
          if (socket && socket.connected) socket.emit('sceneDirLight', { intensity: v });
        });
        _dirInp.addEventListener('change', () => {
          const v = parseFloat(_dirInp.value);
          if (!isFinite(v)) return;
          if (socket && socket.connected) socket.emit('sceneDirLight', { intensity: v });
        });
      }
      if (window.__syncMasterDirSlider) window.__syncMasterDirSlider();

      // ==================================================
      // PointLight 強度スライダー (0-5)
      // ==================================================
      const _ptInp = _by('m-scene-point');
      const _ptVal = _by('m-scene-point-val');
      window.__syncMasterPointSlider = function(intensity) {
        if (!_ptInp || !_ptVal) return;
        if (typeof intensity !== 'number') intensity = point ? point.intensity : 0.0;
        _ptInp.value = String(intensity);
        _ptVal.textContent = intensity.toFixed(2);
      };
      let _ptThrottle = 0;
      if (_ptInp) {
        _ptInp.addEventListener('input', () => {
          const v = parseFloat(_ptInp.value);
          if (!isFinite(v)) return;
          if (point) point.intensity = v;
          if (_gridLightUni) _gridLightUni.uPointIntensity.value = v;
          if (_ptVal) _ptVal.textContent = v.toFixed(2);
          const now = performance.now();
          if (now - _ptThrottle < 50) return;
          _ptThrottle = now;
          if (socket && socket.connected) socket.emit('scenePointLight', { intensity: v });
        });
        _ptInp.addEventListener('change', () => {
          const v = parseFloat(_ptInp.value);
          if (!isFinite(v)) return;
          if (socket && socket.connected) socket.emit('scenePointLight', { intensity: v });
        });
      }
      if (window.__syncMasterPointSlider) window.__syncMasterPointSlider();

      // ==================================================
      // 窓枠内面ライト強度スライダー (0〜10、マスターローカル、同期なし)
      //   スライダー値 10 = 現状 (基準値)。window.__setFrameLightLevel を介して反映
      // ==================================================
      const _flInp = _by('m-frame-light');
      const _flVal = _by('m-frame-light-val');
      if (_flInp) {
        _flInp.addEventListener('input', () => {
          const n = parseInt(_flInp.value, 10);
          if (!isFinite(n)) return;
          if (typeof window.__setFrameLightLevel === 'function') {
            window.__setFrameLightLevel(n);
          }
          if (_flVal) _flVal.textContent = String(n);
        });
      }

      // ==================================================
      // 窓枠グリッドエディタ (20×10、マスターローカル、同期なし)
      //   各セルをクリックで開閉トグル、黄=open 灰=closed
      // ==================================================
      const _gridEditor = _by('m-frame-grid-editor');
      if (_gridEditor && typeof window.__frameGridDims === 'function'
          && typeof window.__toggleFrameCell === 'function'
          && typeof window.__getFrameCellState === 'function') {
        const dims = window.__frameGridDims();
        _gridEditor.style.gridTemplateColumns = 'repeat(' + dims.cols + ',14px)';
        const colOpen  = '#fef3c7';   // 開 (黄)
        const colClose = '#475569';   // 閉 (灰)
        const _refreshGridEditorCells = () => {
          _gridEditor.querySelectorAll('[data-row]').forEach((cell) => {
            const r = parseInt(cell.dataset.row, 10);
            const c = parseInt(cell.dataset.col, 10);
            cell.style.background = window.__getFrameCellState(r, c) ? colOpen : colClose;
          });
        };
        // 自動生成 seed 受信時にグリッドエディタ UI も同期させるため global 公開
        window.__refreshFrameGridEditorUI = _refreshGridEditorCells;
        // 20×10 セル生成
        for (let r = 0; r < dims.rows; r++) {
          for (let c = 0; c < dims.cols; c++) {
            const cell = document.createElement('div');
            cell.dataset.row = r;
            cell.dataset.col = c;
            cell.style.width = '14px';
            cell.style.height = '14px';
            cell.style.cursor = 'pointer';
            cell.style.borderRadius = '2px';
            cell.style.background = window.__getFrameCellState(r, c) ? colOpen : colClose;
            cell.addEventListener('click', () => {
              window.__toggleFrameCell(r, c);
              cell.style.background = window.__getFrameCellState(r, c) ? colOpen : colClose;
            });
            _gridEditor.appendChild(cell);
          }
        }
        _bind('m-frame-grid-all-open',  'click', () => { window.__setAllFrameCells(true);  _refreshGridEditorCells(); });
        _bind('m-frame-grid-all-close', 'click', () => { window.__setAllFrameCells(false); _refreshGridEditorCells(); });
        _bind('m-frame-grid-invert',    'click', () => { window.__invertFrameCells();      _refreshGridEditorCells(); });
        // 隣接セル融合トグル (案 GR-B の ON/OFF)
        const _mergeBtn = _by('m-frame-grid-merge');
        if (_mergeBtn && typeof window.__setFrameMergeAdjacent === 'function') {
          _mergeBtn.addEventListener('click', () => {
            const next = _mergeBtn.dataset.on !== '1';
            window.__setFrameMergeAdjacent(next);
            _mergeBtn.dataset.on = next ? '1' : '0';
            _mergeBtn.textContent = '隣接セル融合: ' + (next ? 'ON' : 'OFF');
            _mergeBtn.style.background = next ? '#22c55e' : '#475569';
            _mergeBtn.style.color = next ? '#052e16' : 'white';
          });
        }
      }

      // ==================================================
      // 移動 Box 質量 (cube 選択 + 数値入力、Enter で即時適用)
      //   ・cubeMass イベントで全クライアントに配信、物理 tick の空気抵抗で反映
      // ==================================================
      const _cubeSel  = _by('m-cube-select');
      const _cubeMass = _by('m-cube-mass');
      const _cubeMassCur = _by('m-cube-mass-current');
      window.__syncMasterMassInput = function() {
        if (!_cubeSel || !_cubeMass) return;
        const name = _cubeSel.value;
        if (name === '__all') {
          // 全ての cube の質量が同一ならそれを、異なれば "混在" 表示
          //   movableCubes が空 (移動オブジェクト削除中) の場合は '--' 表示にして toFixed を回避
          if (movableCubes.length === 0) {
            _cubeMass.value = '';
            if (_cubeMassCur) _cubeMassCur.textContent = '--';
            return;
          }
          const masses = movableCubes.map((m) => (m.userData && typeof m.userData.mass === 'number') ? m.userData.mass : NaN);
          const same = masses.every((v) => v === masses[0]);
          _cubeMass.value = (same && isFinite(masses[0])) ? String(masses[0]) : '';
          if (_cubeMassCur) _cubeMassCur.textContent = (same && isFinite(masses[0])) ? masses[0].toFixed(2) : '混在';
          return;
        }
        const c = movableCubes.find((m) => m.name === name);
        if (!c || !c.userData || typeof c.userData.mass !== 'number') {
          _cubeMass.value = '';
          if (_cubeMassCur) _cubeMassCur.textContent = '--';
          return;
        }
        _cubeMass.value = String(c.userData.mass);
        if (_cubeMassCur) _cubeMassCur.textContent = c.userData.mass.toFixed(2);
      };
      function _applyCubeMass() {
        if (!_cubeSel || !_cubeMass) return;
        const name = _cubeSel.value;
        const v = parseFloat(_cubeMass.value);
        if (!isFinite(v) || v < 0.01 || v > 1000) {
          log('質量が不正 (0.01 〜 1000)', 'err');
          return;
        }
        if (name === '__all') {
          // 全 cube に順次配信
          movableCubes.forEach((c) => {
            if (socket && socket.connected) {
              socket.emit('cubeMass', { name: c.name, mass: v });
            }
          });
          log('cubeMass emit (all): ' + v.toFixed(2) + ' kg × ' + movableCubes.length, 'ok');
        } else {
          if (socket && socket.connected) {
            socket.emit('cubeMass', { name, mass: v });
          }
          log('cubeMass emit: ' + name + ' = ' + v.toFixed(2) + ' kg', 'ok');
        }
      }
      if (_cubeSel) {
        _cubeSel.addEventListener('change', () => {
          if (window.__syncMasterMassInput) window.__syncMasterMassInput();
        });
      }
      if (_cubeMass) {
        _cubeMass.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            _applyCubeMass();
            if (e.target && e.target.blur) e.target.blur();
          }
        });
      }
      _bind('m-cube-mass-apply', 'click', _applyCubeMass);
      if (window.__syncMasterMassInput) window.__syncMasterMassInput();

      // ==================================================
      // ドラッグ感度 (Enter で適用、ローカル設定)
      //   _dragSensitivity は _pressCheck の cubeGrab 内で displacement 倍率として使う
      // ==================================================
      const _dragSensInp = _by('m-drag-sens');
      const _dragSensCur = _by('m-drag-sens-current');
      function _applyDragSens() {
        if (!_dragSensInp) return;
        const v = parseFloat(_dragSensInp.value);
        if (!isFinite(v) || v < 0.1 || v > 10) {
          log('ドラッグ感度が不正 (0.1 〜 10)', 'err');
          return;
        }
        window.__dragSensitivity = v;
        if (_dragSensCur) _dragSensCur.textContent = v.toFixed(2);
        log('ドラッグ感度 → ' + v.toFixed(2) + '×', 'ok');
      }
      if (_dragSensInp) {
        _dragSensInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            _applyDragSens();
            if (e.target && e.target.blur) e.target.blur();
          }
        });
      }
      _bind('m-drag-sens-apply', 'click', _applyDragSens);
      _applyDragSens();

      // ==================================================
      // 空間リセット (master 専用): 塗り + Box 位置を全クライアントで初期化
      // ==================================================
      _bind('m-reset-space', 'click', () => {
        if (socket && socket.connected) {
          socket.emit('resetAtlas2');   // space3 と履歴を分離するため space2 専用イベント名
          log('resetSpace emit', 'ok');
        }
      });

      // ==================================================
      // materialBox 液体パラメータ (ローカル表示のみ、サーバー同期なし)
      // ==================================================
      const _matFreqInput = _by('m-matbox-freq');
      const _matFreqVal   = _by('m-matbox-freq-val');
      function _applyMatFreq() {
        if (!_matFreqInput) return;
        const v = parseFloat(_matFreqInput.value);
        if (!isFinite(v)) return;
        if (window.__matShader && window.__matShader.uniforms && window.__matShader.uniforms.uFreq) {
          window.__matShader.uniforms.uFreq.value = v;
        }
        if (_matFreqVal) _matFreqVal.textContent = v.toFixed(2);
      }
      if (_matFreqInput) {
        _matFreqInput.addEventListener('input', _applyMatFreq);
        _applyMatFreq();
      }

      // ==================================================
      // 検証用トグル (効果1〜3): 実装内容の効果 ON/OFF 確認
      //   ・master 側ボタンクリック → socket.emit('effectState') → サーバーが全体に broadcast
      //   ・受信側 (全ロール) で window.__effect[n] を更新 + 必要なら効果を適用
      //     - 効果1: ON=VR 空間 / OFF=AR passthrough (camera role のみ即時切替)
      //     - 効果2, 3: 未割当 (指示待ち)
      //   ・ボタン見た目の更新は socket.on('effectState') 側で行う (サーバー往復後に反映)
      // ==================================================
      window.__effect = window.__effect || { 1: false, 2: false, 3: false, 4: false, 5: false, 6: false, 7: false, 8: false, 9: false, 10: false, 11: false, 12: false, 13: false, 14: false, 15: false, 16: false, 17: false };
      // モード切替ボタン (球体/平面) — master のみ送信、全クライアント同期
      ['sphere', 'plane'].forEach((m) => {
        const btn = document.getElementById('m-mode-' + m);
        if (!btn) return;
        btn.addEventListener('click', () => {
          if (socket && socket.connected) socket.emit('sceneMode', m);
        });
      });
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].forEach((n) => {
        const btn = document.getElementById('m-effect-' + n);
        if (!btn) return;
        btn.addEventListener('click', () => {
          const next = btn.dataset.on !== '1';
          if (socket && socket.connected) {
            socket.emit('effectState', { effect: n, on: next });
          }
        });
      });

      // ==================================================
      // スカイドーム診断 UI (マスターローカル専用、他クライアントに同期しない)
      //   window.__skyUniforms (= Google テーマの skyUniforms) を直接書換
      // ==================================================
      const _skyColorBindings = [
        { id: 'top', inp: 'm-sky-top', valSpan: 'm-sky-top-val', uniform: 'uTopColor', defHex: '#87ceeb' },
        { id: 'mid', inp: 'm-sky-mid', valSpan: 'm-sky-mid-val', uniform: 'uMidColor', defHex: '#d9effb' },
        { id: 'bot', inp: 'm-sky-bot', valSpan: 'm-sky-bot-val', uniform: 'uBottomColor', defHex: '#edf7fc' },
      ];
      _skyColorBindings.forEach((b) => {
        const inp = document.getElementById(b.inp);
        const val = document.getElementById(b.valSpan);
        if (!inp) return;
        inp.addEventListener('input', () => {
          if (val) val.textContent = inp.value;
          if (window.__skyUniforms && window.__skyUniforms[b.uniform]) {
            window.__skyUniforms[b.uniform].value.set(inp.value);
          }
        });
      });
      const _skyThreshBindings = [
        { inp: 'm-sky-g1a', valSpan: 'm-sky-g1a-val', uniform: 'uG1Start', defVal: 0.65 },
        { inp: 'm-sky-g1b', valSpan: 'm-sky-g1b-val', uniform: 'uG1End',   defVal: 0.85 },
        { inp: 'm-sky-g2a', valSpan: 'm-sky-g2a-val', uniform: 'uG2Start', defVal: 0.85 },
        { inp: 'm-sky-g2b', valSpan: 'm-sky-g2b-val', uniform: 'uG2End',   defVal: 1.00 },
      ];
      _skyThreshBindings.forEach((b) => {
        const inp = document.getElementById(b.inp);
        const val = document.getElementById(b.valSpan);
        if (!inp) return;
        inp.addEventListener('input', () => {
          const v = parseFloat(inp.value);
          if (!isFinite(v)) return;
          if (val) val.textContent = v.toFixed(2);
          if (window.__skyUniforms && window.__skyUniforms[b.uniform]) {
            window.__skyUniforms[b.uniform].value = v;
          }
        });
      });
      const _skyResetBtn = document.getElementById('m-sky-reset');
      if (_skyResetBtn) {
        _skyResetBtn.addEventListener('click', () => {
          _skyColorBindings.forEach((b) => {
            const inp = document.getElementById(b.inp);
            const val = document.getElementById(b.valSpan);
            if (inp) inp.value = b.defHex;
            if (val) val.textContent = b.defHex;
            if (window.__skyUniforms && window.__skyUniforms[b.uniform]) {
              window.__skyUniforms[b.uniform].value.set(b.defHex);
            }
          });
          _skyThreshBindings.forEach((b) => {
            const inp = document.getElementById(b.inp);
            const val = document.getElementById(b.valSpan);
            if (inp) inp.value = String(b.defVal);
            if (val) val.textContent = b.defVal.toFixed(2);
            if (window.__skyUniforms && window.__skyUniforms[b.uniform]) {
              window.__skyUniforms[b.uniform].value = b.defVal;
            }
          });
        });
      }
    }

    // ========== クライアント選択ドロップダウン ==========
    function rebuildClientSelect() {
      const sel = document.getElementById('m-client-select');
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = '<option value="">-- 未選択 --</option>';
      // 並び順: entryTag 番号昇順 → 無タグ (role 別)
      const list = Array.from(avatars.entries());
      list.sort((A, B) => {
        const na = (A[1].entryTag || '').replace('#', '');
        const nb = (B[1].entryTag || '').replace('#', '');
        const ia = na ? parseInt(na, 10) : Infinity;
        const ib = nb ? parseInt(nb, 10) : Infinity;
        if (ia !== ib) return ia - ib;
        return A[0].localeCompare(B[0]);
      });
      list.forEach(([id, a]) => {
        const opt = document.createElement('option');
        opt.value = 'av:' + id;
        const tag  = a.entryTag ? a.entryTag + ' ' : '';
        const role = (a.role || '?').substring(0, 3);
        const cust = (a.customTags && a.customTags.length) ? ' [' + a.customTags.join(',') + ']' : '';
        opt.textContent = tag + role + ' ' + id.substring(0, 6) + cust;
        sel.appendChild(opt);
      });
      // シーンオブジェクト (light タグ持ち) も選択肢に追加
      const objList = Array.from(sceneLightObjects.entries())
        .filter(([, rec]) => rec.tags.indexOf('light') >= 0);
      if (objList.length) {
        const sep = document.createElement('option');
        sep.disabled = true;
        sep.textContent = '── scene objects ──';
        sel.appendChild(sep);
        objList.forEach(([id, rec]) => {
          const opt = document.createElement('option');
          opt.value = 'obj:' + id;
          const p = rec.grp.position;
          opt.textContent = '💡 ' + id + ' (' + p.x.toFixed(1) + ',' + p.y.toFixed(1) + ',' + p.z.toFixed(1) + ')';
          sel.appendChild(opt);
        });
      }
      if (prev && Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
      // 選択済み client の tag ボタン UI も再同期
      if (window.__syncMasterTagButtons) window.__syncMasterTagButtons();
      if (window.__syncMasterLightSlider) window.__syncMasterLightSlider();
    }

    // ========== UI 表示切替 + フルスクリーン連動 ==========
    //   ・非表示にした瞬間に requestFullscreen (物理ビューポート全域を canvas で使う)
    //   ・再度押したら exitFullscreen + UI 復帰
    //   ・ユーザーが Safari 側ジェスチャー等で fullscreen 解除した時は
    //     fullscreenchange handler で UI を自動復帰させる (下記グローバルハンドラ)
    _bind('ui-toggle', 'click', async () => {
      const btn = _by('ui-toggle');
      const nextHidden = !document.body.classList.contains('ui-hidden');
      document.body.classList.toggle('ui-hidden', nextHidden);
      if (btn) btn.textContent = nextHidden ? '◉' : 'UI';
      // Fullscreen 要求 (標準 API と Safari 用 webkit-prefix 両方に対応)
      //   iOS 17+ Safari は標準 API に対応、iOS 16 以前は不可 (video 以外は非対応)。
      //   非対応環境ではエラーログを残し、ユーザーには「ホーム画面追加で PWA 化」を案内。
      const el  = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen;
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      try {
        if (nextHidden) {
          if (!fsEl && typeof req === 'function') {
            await req.call(el);
          } else if (!req) {
            log('requestFullscreen 非対応 (iOS 16 以前など)。ホーム画面追加で PWA 化を推奨', 'err');
          }
        } else {
          if (fsEl && typeof exit === 'function') {
            await exit.call(document);
          }
        }
      } catch (e) {
        log('fullscreen err: ' + (e && e.message ? e.message : e), 'err');
      }
    });
    // 全ロール共通の fullscreenchange 監視:
    //   ・canvas サイズを viewport 変化に追随 (camera ロールでも動く)
    //   ・fullscreen 解除時に UI 非表示状態も自動復帰
    //   ※ fs-mode class の付与は setupObserver 側の handler が担当 (observer/master のみ)
    //     camera ロールでは fs-mode を付けないので ui-toggle が残り、再タップで戻せる
    function _onFsChange() {
      const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
      if (typeof camera !== 'undefined') {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
      }
      if (typeof renderer !== 'undefined') {
        renderer.setSize(window.innerWidth, window.innerHeight);
      }
      // 外部要因 (ジェスチャー / Esc / fs-exit-btn) で解除された時は UI 状態も戻す
      if (!active && document.body.classList.contains('ui-hidden')) {
        document.body.classList.remove('ui-hidden');
        const btn = _by('ui-toggle');
        if (btn) btn.textContent = 'UI';
      }
    }
    document.addEventListener('fullscreenchange', _onFsChange);
    document.addEventListener('webkitfullscreenchange', _onFsChange);

    // ========================================================
    // オフアクシス投影 (/test/space から移植)
    //   eye:           共通視点 (Vector3)
    //   displayCenter: 画面中心の world 座標 (Vector3)
    //   displayQuat:   画面向き。ローカル: 右=+X, 上=+Y, 法線 (視聴者側)=+Z
    //   w, h:          物理サイズ (m)
    //   near, far:     クリップ面
    //   戻り値: true=適用成功、false=退化 (eye が画面上)
    // ========================================================
    const _ax = new THREE.Vector3(), _ay = new THREE.Vector3(), _az = new THREE.Vector3();
    const _va = new THREE.Vector3(), _vb = new THREE.Vector3(), _vc = new THREE.Vector3();
    const _camLookMat = new THREE.Matrix4();
    const _oaSavePos   = new THREE.Vector3();
    const _oaSaveQuat  = new THREE.Quaternion();
    const _oaDispCenter = new THREE.Vector3();
    const _oaDispQuat   = new THREE.Quaternion();
    const _oaEye        = new THREE.Vector3();
    const _oaTmp        = new THREE.Vector3();
    const CAM_WINDOW_DIST = 0.20;   // スマホ: 画面が視線 20cm 前にあると仮定
    const _oaFlipQ = new THREE.Quaternion(0, 1, 0, 0); // Y 軸 180° (Observer の avatar 反転用)
    let _oaLastState = null;

    function applyOffAxisProjection(cam, eye, displayCenter, displayQuat, w, h, near, far) {
      _ax.set(1, 0, 0).applyQuaternion(displayQuat); // right
      _ay.set(0, 1, 0).applyQuaternion(displayQuat); // up
      _az.set(0, 0, 1).applyQuaternion(displayQuat); // normal (viewer side)
      const hw = w * 0.5, hh = h * 0.5;
      _va.copy(displayCenter).addScaledVector(_ax, -hw).addScaledVector(_ay, -hh).sub(eye);
      _vb.copy(displayCenter).addScaledVector(_ax, +hw).addScaledVector(_ay, -hh).sub(eye);
      _vc.copy(displayCenter).addScaledVector(_ax, -hw).addScaledVector(_ay, +hh).sub(eye);
      let d = -_va.dot(_az);
      // eye が画面裏側なら Y 軸 180° 回転で自動補正
      if (d <= 0.001) {
        _az.negate(); _ax.negate();
        _va.copy(displayCenter).addScaledVector(_ax, -hw).addScaledVector(_ay, -hh).sub(eye);
        _vb.copy(displayCenter).addScaledVector(_ax, +hw).addScaledVector(_ay, -hh).sub(eye);
        _vc.copy(displayCenter).addScaledVector(_ax, -hw).addScaledVector(_ay, +hh).sub(eye);
        d = -_va.dot(_az);
        if (d <= 0.001) return false;
      }
      const k = near / d;
      const l = _va.dot(_ax) * k;
      const r = _vb.dot(_ax) * k;
      const b = _va.dot(_ay) * k;
      const t = _vc.dot(_ay) * k;
      cam.projectionMatrix.makePerspective(l, r, t, b, near, far);
      if (cam.projectionMatrixInverse) {
        cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      }
      // カメラ位置 = eye、向き = 画面法線と正対
      cam.position.copy(eye);
      _camLookMat.lookAt(eye, _va.copy(eye).sub(_az), _ay);
      cam.quaternion.setFromRotationMatrix(_camLookMat);
      cam.matrixWorldNeedsUpdate = true;
      return true;
    }

    // ========== メインループ ==========
    const clock = new THREE.Clock();

    function tick() {
      requestAnimationFrame(tick);
      const dt = Math.min(clock.getDelta(), 0.1);
      // camera role: DeviceOrientation で毎フレーム camera.quaternion 更新
      if (_cameraTickFn) _cameraTickFn();
      for (const fn of updaters) fn(dt);
      sendPoseThrottled();
      // 自 avatar は非表示にしたため、毎フレーム追従処理は削除
      // ステータス表示 (10Hz に間引き — 毎フレーム DOM write は style recalc を誘発)
      if (window.__statusLastT == null) window.__statusLastT = 0;
      const _nowStatus = performance.now();
      if (_nowStatus - window.__statusLastT >= 100) {
        window.__statusLastT = _nowStatus;
        const cnt = document.getElementById('count');
        const mp = document.getElementById('my-pos');
        if (cnt) cnt.textContent = String(avatars.size + (state.entered ? 1 : 0));
        if (mp) mp.textContent =
          camera.position.x.toFixed(1) + ',' +
          camera.position.y.toFixed(1) + ',' +
          camera.position.z.toFixed(1);
      }

      // rope 更新は削除 (window.__updateRopes は no-op)


      // ========== materialBox pre-pass: 条件付き実行 (フレームレート向上) ==========
      //   旧: 毎フレーム scene をフル描画 (RT 向け) → 1 フレーム 2 回描画で高負荷
      //   新: (a) materialBox.visible が false → skip
      //       (b) materialBox が camera から 15m 以上離れている → skip
      //       (c) それ以外も 20Hz に間引き (clock から _mbLastT 比較)
      if (window.__materialBox && window.__matBgRT && window.__matShader) {
        const _mb = window.__materialBox;
        const _ic = window.__innerCube;
        if (_ic) {
          _ic.position.copy(_mb.position);
          _ic.quaternion.copy(_mb.quaternion);
        }
        const _mbVis = _mb.visible !== false;
        const _mbDist = _mb.position.distanceTo(camera.position);
        const _nowMs  = performance.now();
        if (window.__mbLastT == null) window.__mbLastT = 0;
        const _mbDue = (_nowMs - window.__mbLastT) >= (1000 / 20);   // 20Hz 上限
        if (_mbVis && _mbDist < 15 && _mbDue) {
          window.__mbLastT = _nowMs;
          const _mbWasVisible = _mb.visible;
          _mb.visible = false;
          renderer.setRenderTarget(window.__matBgRT);
          renderer.clear();
          renderer.render(scene, camera);
          renderer.setRenderTarget(null);
          _mb.visible = _mbWasVisible;
          window.__matShader.uniforms.uTime.value = clock.getElapsedTime();
        }
      }

      // ========== 効果2: スマホ UI モード (camera role のみ) → スプレー缶 UI シーンを描画 ==========
      //   メインシーンの代わりに _ui2Scene (スプレー缶の 3D UI) を描画。
      //   浮遊アニメ + 影連動は _ui2AnimUpdate で毎フレーム適用。
      //   スプレーボタンや pose 送信は updaters 側で通常通り動作。
      if (ROLE === 'camera' && window.__effect && window.__effect[2]) {
        _ensureUi2Scene();
        if (_ui2Scene && _ui2Camera) {
          _ui2AnimUpdate(clock.getElapsedTime(), dt);
          _ui2UpdateTransition(dt);
          _ui2UpdateLabelFollow();
          renderer.render(_ui2Scene, _ui2Camera);
        }
        return;
      }
      // ========== render: myDisplay.offaxis で分岐 ==========
      // プレートタグ付きオブザーバー: off-axis トグルに関わらず plate を display として恒常採用
      //   (space3 の Canvas 同期と同等思想: タグが設定された瞬間に plate が自身の "表示 canvas" に昇格)
      let _plateGrpForDisplay = null;
      if (ROLE === 'observer' && typeof window.__getMyPlateGrp === 'function') {
        _plateGrpForDisplay = window.__getMyPlateGrp();
      }
      // 面スナップパネル (top/left/right) ─ off-axis とは独立、タグが付いた瞬間に avatar の
      //   位置/向きを apex へ瞬間移動 (スナップ)。view projection は通常 perspective のまま。
      let _faceGrpForDisplay = null;
      if (!_plateGrpForDisplay && ROLE === 'observer' && typeof window.__getMyFacePanel === 'function') {
        _faceGrpForDisplay = window.__getMyFacePanel();
      }
      // ===== snap タグ: 壁ボックス内で視線先の壁面に camera.position をスナップ =====
      //   ・対象: observer / master / camera 全ロール (自身に snap タグがあれば発動)
      //   ・法線方向のみロック (壁面に沿ったスライドは自由)
      //   ・camera.quaternion は壁正対方向 (normal 方向を forward) に強制
      //   ・box 内側 (|x|≤1.5, 0≤y≤3, |z|≤1.5) でのみ発動 (外側では解除してキャッシュクリア)
      //   ・向きキャッシュ: 以前選んだ面が視野内なら継続、外れたら random で再選択
      let _snapApplied = false;
      if (myId != null) {
        const _self = avatars.get(myId);
        const _hasSnap = !!(_self && _self.customTags && _self.customTags.indexOf('snap') >= 0);
        // overview 遷移中は self-snap をローカルで一時停止 (blend アニメーションを優先)
        const _snapSuspended = !!(typeof _sphWorld !== 'undefined' && _sphWorld && _sphWorld.snapSuspended);
        if (_hasSnap && !_snapSuspended) {
          // 動的 wall-box 内部判定 (sphere モード / yaw 回転に対応)
          const _inside = _wallBoxContains(camera.position);
          if (_inside) {
            const _fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
            // 内側から壁を見ている場合: forward と外向き normal の内積 > 0
            const _visible = [];
            for (let i = 0; i < _snapWallFaces.length; i++) {
              const f = _snapWallFaces[i];
              if (_fwd.dot(f.normal) > 0.1) _visible.push(f);
            }
            if (_visible.length > 0) {
              let _picked = _snapSelfCache;
              // 新規 face 選択を検知 (snap 初期発火 or 別 face への切替)
              let _isFreshPick = false;
              // A/F 強制面 (window.__forcedSnapFace) 最優先
              if (window.__forcedSnapFace) {
                const _forced = _snapWallFaces.find((f) => f.name === window.__forcedSnapFace);
                if (_forced && _picked !== _forced) {
                  _picked = _forced;
                  _snapSelfCache = _picked;
                  _isFreshPick = true;
                }
              }
              if (!_picked || _visible.indexOf(_picked) < 0) {
                if (window.__forcedSnapFace) {
                  // 強制面が視界外でも強制固定 (観測者が反対を向いていても戻す)
                  const _forced = _snapWallFaces.find((f) => f.name === window.__forcedSnapFace);
                  if (_forced) {
                    _picked = _forced;
                    _snapSelfCache = _picked;
                    _isFreshPick = true;
                  }
                } else {
                  _picked = (_visible.length === 1)
                    ? _visible[0]
                    : _visible[Math.floor(Math.random() * _visible.length)];
                  _snapSelfCache = _picked;
                  _isFreshPick = true;
                }
              }
              // wall-box local 空間で face 法線軸を ±h に lock、他 2 軸を [-h, h] にクランプ
              _wbInvQ.copy(_wallBox.quaternion).invert();
              _wbTmp.copy(camera.position).sub(_wallBox.position).applyQuaternion(_wbInvQ);
              const _ln = _wallBoxPickedLocalNormal(_picked.name);
              const _h  = WALLBOX_HALF;
              if (_isFreshPick) {
                // 新規選択時: 面中心 (tangent 軸 = 0) + 法線軸 ±h に強制配置
                _wbTmp.set(0, 0, 0);
              }
              if (_ln) {
                if (Math.abs(_ln.x) > 0.5)      _wbTmp.x = _ln.x * _h;
                else if (Math.abs(_ln.y) > 0.5) _wbTmp.y = _ln.y * _h;
                else if (Math.abs(_ln.z) > 0.5) _wbTmp.z = _ln.z * _h;
              }
              _wbTmp.x = Math.max(-_h, Math.min(_h, _wbTmp.x));
              _wbTmp.y = Math.max(-_h, Math.min(_h, _wbTmp.y));
              _wbTmp.z = Math.max(-_h, Math.min(_h, _wbTmp.z));
              camera.position.copy(_wbTmp).applyQuaternion(_wallBox.quaternion).add(_wallBox.position);
              // 壁正対方向 (= 外向き normal 方向) を forward に
              const _lookTarget = new THREE.Vector3().copy(camera.position).addScaledVector(_picked.normal, 10);
              camera.lookAt(_lookTarget);
              // observer の yaw/pitch を再同期 (マウス drag 後のジャンプ防止)
              if (typeof window.__obsResync === 'function') window.__obsResync();
              _snapApplied = true;
              // サーバーへ現在の snap 面を通知 (変化時のみ)
              if (_snapLastSentFace !== _picked.name) {
                if (typeof socket !== 'undefined' && socket && socket.emit) {
                  socket.emit('snapFace', { face: _picked.name });
                }
                _snapLastSentFace = _picked.name;
              }
            }
          } else {
            _snapSelfCache = null;
          }
        } else {
          _snapSelfCache = null;
        }
        // snap が今フレームで適用されなかった → サーバーに null を通知 (1 回のみ)
        if (!_snapApplied && _snapLastSentFace !== null) {
          if (typeof socket !== 'undefined' && socket && socket.emit) {
            socket.emit('snapFace', { face: null });
          }
          _snapLastSentFace = null;
        }
      }
      // 面タグ ON → camera position/quaternion を apex へ毎フレーム snap (off-axis とは無関係)
      //   snap タグ適用時はスキップ (snap が優先)
      if (!_snapApplied && _faceGrpForDisplay && _faceGrpForDisplay.userData.faceMesh) {
        _faceGrpForDisplay.updateMatrixWorld(true);
        const fMesh = _faceGrpForDisplay.userData.faceMesh;
        fMesh.updateMatrixWorld(true);
        const fCenter = new THREE.Vector3().setFromMatrixPosition(fMesh.matrixWorld);
        // apex 方向 = panel → viewerEye
        const vEye = new THREE.Vector3(viewerEye.x, viewerEye.y, viewerEye.z);
        const toViewer = new THREE.Vector3().subVectors(vEye, fCenter).normalize();
        const apexPos = fCenter.clone().addScaledVector(toViewer, FACE_APEX_OFFSET);
        camera.position.copy(apexPos);
        camera.lookAt(fCenter);
      }
      // overview 遷移中は off-axis 投影も一時停止 (blend アニメーションを優先)
      const _oaSuspended = !!(typeof _sphWorld !== 'undefined' && _sphWorld && _sphWorld.snapSuspended);
      const _useOffAxis = !_oaSuspended && ((_plateGrpForDisplay != null) || myDisplay.offaxis);
      if (_useOffAxis) {
        // ユーザー由来の姿勢を退避
        _oaSavePos.copy(camera.position);
        _oaSaveQuat.copy(camera.quaternion);
        let _usedPlate = false;
        let _plateW = myDisplay.width, _plateH = myDisplay.height;
        if (_plateGrpForDisplay && _plateGrpForDisplay.userData && _plateGrpForDisplay.userData.plateMesh) {
          // plate の world transform
          const pMesh = _plateGrpForDisplay.userData.plateMesh;
          pMesh.updateMatrixWorld(true);
          const pCenter = new THREE.Vector3().setFromMatrixPosition(pMesh.matrixWorld);
          const pQuat   = new THREE.Quaternion().setFromRotationMatrix(pMesh.matrixWorld);
          // outer 方向 = plate の local -Z を world へ (= L 字凸角方向)
          const outer = new THREE.Vector3(0, 0, -1).applyQuaternion(pQuat).normalize();
          _oaDispCenter.copy(pCenter);
          _oaDispQuat.copy(pQuat);   // applyOffAxisProjection 側で eye 裏面時に自動反転されるのでそのまま
          _oaEye.copy(pCenter).addScaledVector(outer, PLATE_APEX_OFFSET);
          _plateW = PLATE_W;
          _plateH = PLATE_H;
          // 観測者の "物理的" 位置も apex に瞬間移動: pose 送信で他クライアントが avatar を plate 位置に描画できるようにする
          camera.position.copy(_oaEye);
          camera.lookAt(pCenter);   // 画面法線と正対
          _oaSavePos.copy(camera.position);
          _oaSaveQuat.copy(camera.quaternion);
          _usedPlate = true;
        }
        // 面タグ snap は off-axis block の外 (上方) で済ませてあるため、ここでは何もしない
        let _usedWallBoxFace = false;
        if (!_usedPlate) {
          // ===== sphere モード: wall-box の 1 面を display として使用 =====
          //   FORCED_FACE 指定時はその面固定 (2 画面 L 字構成)、未指定なら視線最前面を自動選択
          if (_sphWorld && _sphWorld.active && ROLE !== 'camera') {
            let _pickedFace = null;
            // 仕様 5=y: window.__forcedSnapFace が URL FORCED_FACE パラメータより優先
            const _effFace = window.__forcedSnapFace || FORCED_FACE;
            if (_effFace) {
              for (let i = 0; i < _snapWallFaces.length; i++) {
                if (_snapWallFaces[i].name === _effFace) { _pickedFace = _snapWallFaces[i]; break; }
              }
            } else {
              // 視線最前面 = camera forward と face.normal の内積が最大 (= 最も正対) の face
              const _fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(_oaSaveQuat);
              let _best = -Infinity;
              for (let i = 0; i < _snapWallFaces.length; i++) {
                const f = _snapWallFaces[i];
                const d = _fwd.dot(f.normal);
                if (d > _best) { _best = d; _pickedFace = f; }
              }
            }
            if (_pickedFace) {
              // 案 M2:
              //   display center: self-snap が camera を face 平面にロック済なら _oaSavePos (/snap drag 反映)、
              //                   snap タグ OFF (master プレビュー等) では face 幾何中心にフォールバック
              //   display quaternion: face.normal + world +Y から明示 basis 構築 (camera.quaternion 非依存)
              const _hasSelfSnap = (myId != null && typeof avatars !== 'undefined' && avatars.get(myId) &&
                                    avatars.get(myId).customTags &&
                                    avatars.get(myId).customTags.indexOf('snap') >= 0);
              if (_hasSelfSnap) {
                _oaDispCenter.copy(_oaSavePos);
              } else {
                _oaDispCenter.copy(_pickedFace.center);
              }
              // face.normal を **viewer 側へ反転** (= wall-box 内向き) してから basis 構築
              //   wall-box 中心に viewer がいる構成では face 外向き法線は viewer と反対側を向くため、
              //   display plane を viewer と正対させるには内向き法線を使う必要がある。
              //   これで くの字 L 字配置で display 右軸が物理 L の右方向に一致し、
              //   2 画面の corner edge が連続した孤を描く。
              const _normalInward = _pickedFace.normal.clone().negate();
              const _upRef = (Math.abs(_normalInward.y) > 0.9)
                ? new THREE.Vector3(0, 0, -1)
                : new THREE.Vector3(0, 1, 0);
              const _rightTmp = new THREE.Vector3().crossVectors(_upRef, _normalInward).normalize();
              const _upTmp    = new THREE.Vector3().crossVectors(_normalInward, _rightTmp).normalize();
              const _basisMat = new THREE.Matrix4().makeBasis(_rightTmp, _upTmp, _normalInward);
              _oaDispQuat.setFromRotationMatrix(_basisMat);
              _oaEye.set(viewerEye.x, viewerEye.y, viewerEye.z);
              _plateW = WALLBOX_SIZE;
              _plateH = WALLBOX_SIZE;
              _usedWallBoxFace = true;
            }
          }
          if (!_usedWallBoxFace) {
            if (ROLE === 'camera') {
              // スマホ: eye = 自分の位置、画面 = 視線 20cm 前方、画面姿勢 = camera 姿勢
              _oaEye.copy(_oaSavePos);
              _oaTmp.set(0, 0, -1).applyQuaternion(_oaSaveQuat);
              _oaDispCenter.copy(_oaSavePos).addScaledVector(_oaTmp, CAM_WINDOW_DIST);
              _oaDispQuat.copy(_oaSaveQuat);
            } else {
              // observer / master: eye = viewerEye (共通固定点)、画面 = アバター位置
              _oaDispCenter.copy(_oaSavePos);
              _oaEye.set(viewerEye.x, viewerEye.y, viewerEye.z);
              _oaDispQuat.copy(_oaSaveQuat).multiply(_oaFlipQ);
            }
          }
        }
        const ok = applyOffAxisProjection(
          camera, _oaEye, _oaDispCenter, _oaDispQuat,
          _plateW, _plateH,
          0.05, 500
        );
        // 状態遷移時のみ 1 回ログ (毎フレーム log を吐くのを回避)
        //   有効 FOV も明示: FOV_h = 2 × atan(halfW / d)
        //   canvas の実際の pixel サイズも表示 (frustum aspect と一致すべき)
        const st = ok ? 'ok' : 'fail';
        if (_oaLastState !== st) {
          _oaLastState = st;
          try {
            const dE = _oaEye.distanceTo(_oaDispCenter);
            const hFov = 2 * Math.atan(myDisplay.width * 0.5 / dE);
            const vFov = 2 * Math.atan(myDisplay.height * 0.5 / dE);
            const cvRect = renderer.domElement.getBoundingClientRect();
            const dispAspect = myDisplay.width / myDisplay.height;
            const cvAspect   = cvRect.width / cvRect.height;
            log('off-axis ' + (ok ? 'OK' : 'FAIL') +
                ' role=' + ROLE +
                ' eye=(' + _oaEye.x.toFixed(2) + ',' + _oaEye.y.toFixed(2) + ',' + _oaEye.z.toFixed(2) + ')' +
                ' disp=(' + _oaDispCenter.x.toFixed(2) + ',' + _oaDispCenter.y.toFixed(2) + ',' + _oaDispCenter.z.toFixed(2) + ')' +
                ' dist=' + dE.toFixed(3) + 'm' +
                ' W×H=' + myDisplay.width.toFixed(3) + '×' + myDisplay.height.toFixed(3) + 'm' +
                ' → h/vFOV=' + THREE.MathUtils.radToDeg(hFov).toFixed(1) + '°/' + THREE.MathUtils.radToDeg(vFov).toFixed(1) + '°' +
                ' canvas=' + Math.round(cvRect.width) + '×' + Math.round(cvRect.height) + 'px' +
                ' aspect(disp/canvas)=' + dispAspect.toFixed(3) + '/' + cvAspect.toFixed(3),
              ok ? 'ok' : 'err');
          } catch (_) {}
        }
        if (!ok) camera.updateProjectionMatrix();
        // observer のカメラは PLATE_LAYER を enable していないため、プレート群は自動的に
        //   自身視点のレンダーから除外される。追加の mesh.visible 操作は不要。
        _renderMain();
        // 復元: ユーザー由来の姿勢を戻す (次フレームの操作が正しく効く)
        camera.position.copy(_oaSavePos);
        camera.quaternion.copy(_oaSaveQuat);
      } else {
        // 通常の対称 perspective に復帰
        if (_oaLastState !== null) {
          _oaLastState = null;
          camera.aspect = window.innerWidth / window.innerHeight;
          camera.updateProjectionMatrix();
          log('off-axis OFF (通常 perspective 復帰)', 'ok');
        }
        _renderMain();
      }
      // 試験: bloom 有効なら composer 経由、無効なら従来通り renderer.render
      //   どちらの経路でも最終出力後に効果7 の窓枠オーバーレイを重畳
      function _renderMain() {
        if (window.__paintBloomEnabled) {
          const composer = _ensureBloomComposer();
          if (composer) {
            composer.render();
            _renderWindowFrameOverlay();
            return;
          }
        }
        renderer.render(scene, camera);
        _renderWindowFrameOverlay();
      }
    }
    // 初期モード (sphere) を適用 — 既存 scene.children を全部非表示にしてから render 開始
    //   これにより平面モードがリロード時に一瞬映る問題を回避
    try { if (typeof _setSceneMode === 'function') _setSceneMode('sphere'); } catch (_) {}
    tick();

    // space3: 自動 refresh は入室時 (socket 'init' 内で 1 回) のみ。
    //   以降は observer panel の「対角インチ + 解像度」入力 → Enter で正確値を明示指定する運用。
    //   window の load/pageshow/orientationchange/resize リスナは撤去。

    log('space2 ready (role=' + ROLE + ')', 'ok');
  }
})();
