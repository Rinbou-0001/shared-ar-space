// space2-youtube.js — /space2/youtube スマホ専用ページ用クライアント
//   ・youtube-ui-study を iframe で表示
//   ・iframe 内の touch / click / scroll / DOM 変化を捕捉 → Energy/Tension/Flow 算出
//   ・1Hz で envParams emit (他クライアントの効果10 系統に取込まれる)
//   ・特定の UI 要素クリック (video-card / brand / chip / side-item / search submit) で
//     siteAction emit → 他クライアントの space2.js がリアクション
//   ・pose は emit しない (world に avatar として出現しない、純粋な入力デバイス扱い)

(function () {
  'use strict';

  let socket = null;
  let myId = null;
  const iframe = document.getElementById('site-frame');

  // ===== 画面内 radial wave (2D canvas オーバーレイ) =====
  //   ・短辺 12 分割のセルグリッドで動画選択時に 1 発発火
  //   ・pulse 中心 = タップ位置、色 = videoId ハッシュから RADIAL_COLOR_PRESETS に決定論選択
  //   ・pointer-events: none で iframe 操作を妨げない
  //   ・ローカルのみ描画 (サーバー broadcast なし)
  const RW2D = {
    canvas: null, ctx: null,
    cols: 12, rows: 0, cellPx: 0,
    pulses: [],
    lastTap: { x: 0, y: 0 },
    // 3D 側の RADIAL_COLOR_PRESETS と同一順・同一値
    COLORS: [0x22d3ee, 0xf472b6, 0xa78bfa, 0xfacc15, 0x4ade80,
             0xf97316, 0x60a5fa, 0xef4444, 0xec4899, 0x14b8a6],
    PULSE_LIFETIME: 3.0,    // sec
    PULSE_SPEED: 10,        // cells/sec
    RING_WIDTH: 2.5,        // cells
    MAX_PULSES: 4,
  };
  function _rw2dColorFromVideoId(vid) {
    if (!vid) return RW2D.COLORS[0];
    let hash = 0;
    for (let i = 0; i < vid.length; i++) {
      hash = ((hash << 5) - hash) + vid.charCodeAt(i);
      hash |= 0;
    }
    return RW2D.COLORS[Math.abs(hash) % RW2D.COLORS.length];
  }
  function _rw2dResize() {
    if (!RW2D.canvas) return;
    RW2D.canvas.width = window.innerWidth;
    RW2D.canvas.height = window.innerHeight;
    const shortEdge = Math.min(window.innerWidth, window.innerHeight);
    RW2D.cellPx = shortEdge / 12;
    RW2D.cols = Math.ceil(window.innerWidth / RW2D.cellPx);
    RW2D.rows = Math.ceil(window.innerHeight / RW2D.cellPx);
  }
  function _rw2dFirePulse(tapX, tapY, videoId, colorOverride) {
    if (!RW2D.ctx) return;
    const cx = tapX / RW2D.cellPx;
    const cy = tapY / RW2D.cellPx;
    const color = (typeof colorOverride === 'number')
      ? colorOverride
      : _rw2dColorFromVideoId(videoId);
    RW2D.pulses.push({
      cx: cx, cy: cy,
      birthT: performance.now() / 1000,
      r: (color >> 16) & 0xff, g: (color >> 8) & 0xff, b: color & 0xff,
    });
    while (RW2D.pulses.length > RW2D.MAX_PULSES) RW2D.pulses.shift();
  }
  // 画面端から発火するランダム位置ピッカー (他クライアントからの channel-subscribe/like 受信時に使用)
  function _rw2dPickEdgePos() {
    const side = Math.floor(Math.random() * 4);
    switch (side) {
      case 0: return { x: Math.random() * window.innerWidth, y: 0 };                     // top
      case 1: return { x: window.innerWidth,                y: Math.random() * window.innerHeight };  // right
      case 2: return { x: Math.random() * window.innerWidth, y: window.innerHeight };     // bottom
      default: return { x: 0,                                y: Math.random() * window.innerHeight }; // left
    }
  }
  function _rw2dRender() {
    requestAnimationFrame(_rw2dRender);
    const ctx = RW2D.ctx;
    if (!ctx) return;
    const now = performance.now() / 1000;
    ctx.clearRect(0, 0, RW2D.canvas.width, RW2D.canvas.height);
    // 期限切れ pulse 削除
    RW2D.pulses = RW2D.pulses.filter(p => (now - p.birthT) < RW2D.PULSE_LIFETIME);
    if (RW2D.pulses.length === 0) return;
    const cellPx = RW2D.cellPx;
    for (let i = 0; i < RW2D.cols; i++) {
      for (let j = 0; j < RW2D.rows; j++) {
        const ccx = i + 0.5, ccy = j + 0.5;
        let bestAlpha = 0, bestR = 0, bestG = 0, bestB = 0;
        for (const p of RW2D.pulses) {
          const age = now - p.birthT;
          const radius = age * RW2D.PULSE_SPEED;
          const dist = Math.hypot(ccx - p.cx, ccy - p.cy);
          const ringDist = Math.abs(dist - radius);
          const ring = Math.max(0, 1 - ringDist / RW2D.RING_WIDTH);
          const lifeFade = 1 - age / RW2D.PULSE_LIFETIME;
          const alpha = ring * lifeFade;
          if (alpha > bestAlpha) { bestAlpha = alpha; bestR = p.r; bestG = p.g; bestB = p.b; }
        }
        if (bestAlpha > 0.02) {
          ctx.fillStyle = 'rgba(' + bestR + ',' + bestG + ',' + bestB + ',' + bestAlpha.toFixed(3) + ')';
          ctx.fillRect(i * cellPx, j * cellPx, cellPx, cellPx);
        }
      }
    }
  }
  // 初期化 (DOM 準備後)
  function _rw2dInit() {
    RW2D.canvas = document.getElementById('radial-wave-canvas');
    if (!RW2D.canvas) return;
    RW2D.ctx = RW2D.canvas.getContext('2d');
    _rw2dResize();
    RW2D.lastTap.x = window.innerWidth / 2;
    RW2D.lastTap.y = window.innerHeight / 2;
    window.addEventListener('resize', _rw2dResize);
    requestAnimationFrame(_rw2dRender);
  }
  _rw2dInit();

  // Energy 計算用 state (space2.js Phase 1 とほぼ同一構造)
  const _env = {
    mouse: { x: 0, y: 0, lastX: 0, lastY: 0, prevSpeed: 0 },
    scroll: { wheelAccum: 0 },
    touchCount: 0, clickCount: 0, mutationCount: 0,
    smooth: { V: 0, A: 0, C: 0, S: 0, F: 0 },
    alpha: { V: 0.3, A: 0.3, C: 0.2, S: 0.3, F: 0.15 },
    velHist: [],   // [{t, v}]
    params: { energy: 0, tension: 0, flow: 0 },
    mutObs: null,
    attached: false, attachedWin: null, attachedDoc: null,   // doc も記憶 (navigation 検知)
  };

  function log(msg) {
    const el = document.getElementById('log');
    if (el) {
      const d = document.createElement('div');
      d.textContent = msg;
      el.appendChild(d);
      while (el.children.length > 6) el.removeChild(el.firstChild);
    }
    console.log('[yt]', msg);
  }
  function setStatus(txt) {
    const el = document.getElementById('status');
    if (el) el.textContent = txt;
  }
  function ema(prev, cur, a) { return prev + a * (cur - prev); }

  // ==== iframe イベント捕捉 ====
  function attachToIframe() {
    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) {
        log('iframe not ready, retry 200ms');
        setTimeout(attachToIframe, 200);
        return;
      }
      // doc が null か about:blank 相当の空 body ならスキップ (youtube-ui-study 読込完了を待つ)
      if (!doc.body || doc.body.children.length === 0) {
        log('doc.body empty (likely about:blank), retry 200ms');
        setTimeout(attachToIframe, 200);
        return;
      }
      // doc ベースの短絡 (contentWindow は navigation で再利用されるが doc は差替わる)
      if (_env.attached && _env.attachedDoc === doc) {
        log('already attached to this doc, skip');
        return;
      }
      detachFromIframe();
      // Energy 用イベント (touch 優先、mouse / click も fallback)
      win.addEventListener('touchstart', _onTouch, { passive: true });
      win.addEventListener('touchmove',  _onTouchMove, { passive: true });
      win.addEventListener('mousemove',  _onMouseMove, { passive: true });
      win.addEventListener('click',      _onClick,     { passive: true });
      win.addEventListener('scroll',     _onScroll,    { passive: true, capture: true });
      win.addEventListener('wheel',      _onWheel,     { passive: true });
      _env.attached = true;
      _env.attachedWin = win;
      _env.attachedDoc = doc;
      log('iframe listeners attached (touch/mouse/click/scroll)');
      // MutationObserver (body or documentElement fallback)
      const target = doc.body || doc.documentElement;
      if (target) {
        if (!_env.mutObs) {
          _env.mutObs = new MutationObserver((muts) => { _env.mutationCount += muts.length; });
        } else {
          _env.mutObs.disconnect();
        }
        _env.mutObs.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
        log('MutationObserver attached (' + (target === doc.body ? 'body' : 'documentElement') + ')');
      } else {
        log('MutationObserver skip: no body/documentElement');
      }
      // 特定インタラクション用 delegation (body に 1 つ、navigate で新 body になっても attach する時に再登録)
      attachSpecificListeners(doc);
    } catch (err) {
      log('attach err: ' + err.message);
    }
  }
  function detachFromIframe() {
    const win = _env.attachedWin;
    if (!win) return;
    try {
      win.removeEventListener('touchstart', _onTouch);
      win.removeEventListener('touchmove',  _onTouchMove);
      win.removeEventListener('mousemove',  _onMouseMove);
      win.removeEventListener('click',      _onClick);
      win.removeEventListener('scroll',     _onScroll, { capture: true });
      win.removeEventListener('wheel',      _onWheel);
    } catch (_) {}
    // Shorts hashchange handler も剥離
    if (_env.shortsHashHandler && _env.shortsHashWin) {
      try { _env.shortsHashWin.removeEventListener('hashchange', _env.shortsHashHandler); } catch(_) {}
      _env.shortsHashHandler = null;
      _env.shortsHashWin = null;
    }
    // Playback ポーラー停止
    if (_env.playbackPoller) {
      try { clearInterval(_env.playbackPoller); } catch(_) {}
      _env.playbackPoller = null;
    }
    if (_env.mutObs) { try { _env.mutObs.disconnect(); } catch(_) {} }
    _env.attached = false;
    _env.attachedWin = null;
    _env.attachedDoc = null;
  }

  function _onTouch(e) {
    _env.touchCount++;
    const t = e.touches && e.touches[0];
    if (t) { _env.mouse.x = t.clientX; _env.mouse.y = t.clientY; }
  }
  function _onTouchMove(e) {
    const t = e.touches && e.touches[0];
    if (t) { _env.mouse.x = t.clientX; _env.mouse.y = t.clientY; }
  }
  function _onMouseMove(e) { _env.mouse.x = e.clientX; _env.mouse.y = e.clientY; }
  function _onClick() { _env.clickCount++; }
  function _onScroll() { _env.scroll.wheelAccum += 50; }
  function _onWheel(e) { _env.scroll.wheelAccum += Math.abs(e.deltaY || 0) + Math.abs(e.deltaX || 0); }

  // ==== 特定インタラクション (siteAction emit) ====
  //   対応 DOM: youtube-ui-study v3 (SPA, hash router)
  //   v3 構造マップ:
  //     ・動画カード     : <article class="video-card" data-watch="videoId">
  //                        タイトルは <p class="video-title">
  //     ・ロゴ          : <a class="brand" href="#home">
  //     ・カテゴリチップ  : <button class="chip" data-category="UI / UX">
  //     ・サイドナビ     : <a class="nav-link" href="#home">
  //                        (旧 .side-item からリネーム)
  //     ・推薦動画       : <div class="recommend" data-watch="videoId">
  //                        (旧 .recommendation + data-index からリネーム)
  //     ・検索フォーム    : <form id="searchForm"> + <input id="globalSearch">
  //                        (旧 #searchInput からリネーム)
  function attachSpecificListeners(doc) {
    // 既存 body に delegation (navigate のたびに doc.body が新しくなる場合は再 attach 必要だが、
    //   iframe.load で attachToIframe が再度呼ばれるためそこで処理)
    // --- タップ位置トラッキング (2D radial wave 発火位置に使用) ---
    //   iframe と parent canvas が共に全画面位置 (0,0) のため event.clientX/Y がそのまま canvas 座標
    doc.body.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) {
        RW2D.lastTap.x = e.touches[0].clientX;
        RW2D.lastTap.y = e.touches[0].clientY;
      }
    }, { capture: true, passive: true });
    doc.body.addEventListener('click', (e) => {
      // 常に click 位置を記録 (touchstart より後の pointer event にも対応)
      if (typeof e.clientX === 'number') { RW2D.lastTap.x = e.clientX; RW2D.lastTap.y = e.clientY; }

      // ===== チャンネル登録ボタン (orange radial wave、新規 ON のみ) =====
      //   YouTube UI v4: 未登録=「btn red」+「チャンネル登録」、登録済=「btn secondary」+「登録済み」
      //   classList.contains('red') で新規登録クリックを判定
      const subBtn = e.target.closest && e.target.closest('[data-subscribe]');
      if (subBtn) {
        const isNewSubscribe = subBtn.classList.contains('red');
        if (isNewSubscribe) {
          _rw2dFirePulse(RW2D.lastTap.x, RW2D.lastTap.y, null, 0xf97316);
          const chId = (subBtn.getAttribute('data-subscribe') || '').slice(0, 48);
          emitSiteAction({ action: 'channel-subscribe', target: chId });
          // info360-post は廃止 (/youtube からは コメント投稿のみ送信)
          log('channel-subscribe (NEW) → wave');
        }
        return;
      }

      const likeBtn = e.target.closest && e.target.closest('[data-like]');
      if (likeBtn) {
        const isNewLike = !likeBtn.classList.contains('on');
        if (isNewLike) {
          _rw2dFirePulse(RW2D.lastTap.x, RW2D.lastTap.y, null, 0xec4899);
          const vId = (likeBtn.getAttribute('data-like') || '').slice(0, 48);
          emitSiteAction({ action: 'channel-like', target: vId });
          // info360-post は廃止 (/youtube からは コメント投稿のみ送信)
          log('channel-like (NEW) → wave');
        }
        return;
      }

      // 推薦動画 (watch ページのサイドバー) — .video-card より先に判定 (.recommend 内に .video-card は無いが順序で保護)
      const rec = e.target.closest && e.target.closest('.recommend');
      if (rec) {
        const vid = rec.getAttribute('data-watch') || '';
        const title = (rec.querySelector('h4') || {}).textContent || '';
        // ★ クリック位置で即時 pulse 発火 (hashchange タイミング問題を回避)
        _rw2dFirePulse(e.clientX, e.clientY, vid);
        window.__clickPulseFiredForVid = vid;
        emitSiteAction({
          action: 'recommendation-select',
          target: vid.slice(0, 48),
          title: title.slice(0, 80),
        });
        log('rec-select ' + vid + ' "' + title.slice(0, 20) + '" pulse @(' + e.clientX + ',' + e.clientY + ')');
        return;
      }
      // 動画カード (home / grid / search-result / history-row / library)
      const card = e.target.closest && e.target.closest('.video-card');
      if (card) {
        const vid = card.getAttribute('data-watch') || '';
        const title = (card.querySelector('.video-title') || {}).textContent || '';
        _rw2dFirePulse(e.clientX, e.clientY, vid);
        window.__clickPulseFiredForVid = vid;
        emitSiteAction({
          action: 'video-select',
          target: vid.slice(0, 48),
          title: title.slice(0, 80),
        });
        // info360-post は廃止 (/youtube からは コメント投稿のみ送信)
        log('video-select ' + vid + ' "' + title.slice(0, 20) + '"');
        return;
      }
      // Shorts カード — v3 で新規追加、video-select 系として扱う
      const shortCard = e.target.closest && e.target.closest('.short-card');
      if (shortCard) {
        const href = shortCard.getAttribute('href') || '';
        const vid = href.replace('#shorts/', '').slice(0, 48);
        const title = (shortCard.querySelector('strong') || {}).textContent || '';
        _rw2dFirePulse(e.clientX, e.clientY, vid);
        window.__clickPulseFiredForVid = vid;
        emitSiteAction({
          action: 'video-select',
          target: vid,
          title: title.slice(0, 80),
        });
        log('shorts-select ' + vid + ' "' + title.slice(0, 20) + '" pulse @(' + e.clientX + ',' + e.clientY + ')');
        return;
      }
      // ロゴ (topbar の .brand)
      const brand = e.target.closest && e.target.closest('.brand');
      if (brand) {
        emitSiteAction({ action: 'logo-tap' });
        log('logo-tap');
        return;
      }
      // カテゴリチップ (home ページの絞り込み)
      const chip = e.target.closest && e.target.closest('.chip');
      if (chip) {
        const cat = chip.getAttribute('data-category') || chip.textContent.trim();
        emitSiteAction({ action: 'category', category: cat.slice(0, 48) });
        log('category: ' + cat);
        return;
      }
      // サイドナビ (v3 では .nav-link、旧 .side-item からリネーム)
      const nav = e.target.closest && e.target.closest('.nav-link');
      if (nav) {
        const t = (nav.querySelector('.nav-label') || nav).textContent.trim();
        emitSiteAction({ action: 'nav', target: t.slice(0, 48) });
        log('nav: ' + t);
        return;
      }
    }, true);
    // 動画 play/pause 状態検出 — [data-play] / [data-reel-tap] クリック後の .sim-player[data-playing] を読取
    //   bubble phase で iframe 内 app.js のハンドラが先に状態更新してから emit
    //   videoId は iframe の hash (#watch/X / #shorts/X) から抽出
    //   球体モード側 tree の pulse アニメに連動 (Q6=b)
    function _extractVidFromHash() {
      try {
        const h = (doc.defaultView && doc.defaultView.location && doc.defaultView.location.hash) || '';
        const m = h.match(/#(?:watch|shorts)\/([^?&]+)/);
        return m ? decodeURIComponent(m[1]) : '';
      } catch (_) { return ''; }
    }
    function _emitVideoPlayState(playerEl) {
      try {
        const vid = _extractVidFromHash();
        if (!vid || !playerEl) return;
        const playing = playerEl.dataset.playing === 'yes';
        emitSiteAction({ action: 'video-play-state', target: vid, playing: playing });
        log('[video-play-state] vid=' + vid.slice(0, 12) + ' playing=' + playing);
      } catch (_) {}
    }
    doc.addEventListener('click', (e) => {
      try {
        const btn = e.target && e.target.closest ? e.target.closest('[data-play]') : null;
        if (btn) {
          setTimeout(() => _emitVideoPlayState(btn.closest('.sim-player')), 0);
          return;
        }
        const tap = e.target && e.target.closest ? e.target.closest('[data-reel-tap]') : null;
        if (tap) {
          setTimeout(() => {
            const stage = tap.closest && tap.closest('.reel-stage');
            _emitVideoPlayState(stage && stage.querySelector('.sim-player'));
          }, 0);
        }
      } catch (_) {}
    }, false);
    // コメント投稿 submit 捕捉 — v7 対応: [data-yt-comment] form を監視 (返信は除外)
    //   youtube-ui-study v7 のコメントは [data-yt-comment] + data-parent (返信時は親コメント id)
    //   通常コメントのみ INFO360 へ送信 (返信は Q2=b 指示で無視)
    doc.addEventListener('submit', (e) => {
      try {
        const f = e.target;
        if (!f || !f.matches) return;
        const isYt = f.matches('[data-yt-comment]');
        const isLegacy = f.matches('[data-comment]');     // 旧互換 (v5 以前)
        if (!isYt && !isLegacy) return;
        const parent = isYt ? (f.getAttribute('data-parent') || '') : '';
        const input = f.elements && f.elements.comment;
        const text = (input && input.value || '').trim();
        if (!text) return;
        const vid = isYt ? (f.getAttribute('data-yt-comment') || '') : (f.getAttribute('data-comment') || '');
        // Q2 改修: yt-comment/yt-reply の emit は v7 app.js 側の postMessage に委譲
        //   (v7 YTStore.comment/reply が生成した実 ID を使用するため、ここでの事前生成は廃止)
        //   INFO360 送信は従来通り返信を除外して継続
        if (parent) {
          log('info360 skipped (reply, parent=' + parent.slice(0, 12) + ')');
          return;
        }
        emitSiteAction({
          action: 'info360-post',
          payload: {
            platform: 'YouTube',
            text: text.slice(0, 280),
            media: 'none',
            name: 'YouTube User', handle: '@youtube',
            postId: 'cm-' + vid + '-' + Date.now(),
            likes: 0, replies: 0, reposts: 0,
            topic: 'コメント'
          }
        });
        log('comment-submit "' + text.slice(0, 20) + '" → info360');
      } catch (err) { log('comment submit err: ' + err.message); }
    }, true);
    // 検索フォーム submit (v3: #searchForm + #globalSearch)
    const searchForm = doc.querySelector('#searchForm');
    if (searchForm) {
      searchForm.addEventListener('submit', () => {
        // v3 では #globalSearch、v1 では #searchInput。両対応にしておく
        const input = doc.querySelector('#globalSearch') || doc.querySelector('#searchInput');
        const q = input && input.value ? input.value.trim() : '';
        if (q) {
          emitSiteAction({ action: 'search', query: q.slice(0, 60) });
          log('search: ' + q);
        }
      });
    }
    // Shorts ページでの動画切替検出 (hashchange 経由)
    //   v3/v4 の SPA は location.hash = '#shorts/<videoId>' で動画遷移するため、
    //   以下の 5 種の遷移方法を 1 つのリスナーで統一的に検出可能:
    //     1. .short-card クリック (home シェルフ)
    //     2. .reel-nav a クリック (上下矢印ボタン)
    //     3. ArrowUp / ArrowDown キー
    //     4. マウスホイール
    //     5. タッチスワイプ (上下)
    //   新しい shorts 動画に移動するたびに video-select siteAction を発火 → master で radial wave
    //   重複発火防止: 同じ videoId は 1 回のみ
    const iframeWin = doc.defaultView;
    if (iframeWin) {
      // 旧 handler があれば除去 (多重 attach 対策)
      if (_env.shortsHashHandler) {
        try { iframeWin.removeEventListener('hashchange', _env.shortsHashHandler); } catch(_) {}
      }
      // ==== 動画連動立方体プール ====
      //   ・#watch/X or #shorts/X 遷移 → ランダム位置 + 現速度 で cube-spawn 発火
      //   ・以降動画の play/pause/speed 変化を 500ms 間隔で監視して cube-speed 発火
      //   ・前動画は hash 離脱で cube-despawn 発火
      let _lastVideoId = null;
      let _lastSpeedKey = null;   // "<playing>:<speed>" でコンボ比較
      // click 時点で pulse 済みの videoId (hashchange で重複発火防止、クロージャ内外から参照)
      if (typeof window.__clickPulseFiredForVid === 'undefined') window.__clickPulseFiredForVid = null;
      // 三角形スポーン: 原点 apex、yaw=-130° 方向に広がる二等辺三角形
      //   仕様: 等辺 (頂点→底辺端) = 40m、頂角 = 120°
      //   → 底辺 ≈ 69.28m (長辺)、奥行き = 20m
      const INIT_YAW_DEG = -130;
      const TRI_EQUAL = 40;
      const TRI_HALF_BASE = TRI_EQUAL * Math.sin(60 * Math.PI / 180);   // ≈ 34.64m
      const TRI_HEIGHT   = TRI_EQUAL * Math.cos(60 * Math.PI / 180);    // = 20m
      function _genSpawnPos() {
        // 面積均等化のため r は sqrt(random) に
        const r = Math.sqrt(Math.random());   // 0..1 (深さ比率)
        const t = Math.random() * 2 - 1;      // -1..1 (横オフセット比率)
        const depth = r * TRI_HEIGHT;
        const lateral = t * r * TRI_HALF_BASE;
        // yaw 方向 forward = (-sin yaw, 0, -cos yaw) = (sin 130°, 0, -cos(-130°)*-1) = (0.766, 0, 0.643)
        const yawRad = INIT_YAW_DEG * Math.PI / 180;
        const fx = -Math.sin(yawRad), fz = -Math.cos(yawRad);
        // right = up × forward
        const rx = fz, rz = -fx;
        return { posX: fx * depth + rx * lateral, posZ: fz * depth + rz * lateral };
      }
      function _getPlayerState() {
        try {
          const p = doc.querySelector('.sim-player');
          if (!p) return { playing: false, speed: 1.0 };
          const playing = p.dataset.playing === 'yes';
          const sel = p.querySelector('select.speed');
          const speed = sel ? Number(sel.value) || 1.0 : 1.0;
          return { playing, speed };
        } catch (_) { return { playing: false, speed: 1.0 }; }
      }
      function _onVideoLeave() {
        if (_lastVideoId) {
          emitSiteAction({ action: 'cube-despawn', target: _lastVideoId });
          log('cube-despawn ' + _lastVideoId);
          _lastVideoId = null;
          _lastSpeedKey = null;
        }
      }
      const handler = () => {
        try {
          const h = iframeWin.location.hash || '';
          const mShorts = h.match(/^#shorts\/(.+?)(?:\?.*)?$/);
          const mWatch  = h.match(/^#watch\/(.+?)(?:\?.*)?$/);
          const m = mShorts || mWatch;
          if (m) {
            const vid = decodeURIComponent(m[1]);
            if (vid !== _lastVideoId) {
              // 前動画を despawn
              if (_lastVideoId) {
                emitSiteAction({ action: 'cube-despawn', target: _lastVideoId });
              }
              _lastVideoId = vid;
              // 従来の video-select (radial wave 用) + 新 cube-spawn を両方送る
              const kind = mShorts ? 'shorts' : 'watch';
              emitSiteAction({
                action: 'video-select',
                target: vid.slice(0, 48),
                title: kind + ':' + vid.slice(0, 20),
              });
              // ランダム位置生成 + 初期速度 (render 直後なので一旦 1x 想定)
              const pos = _genSpawnPos();
              emitSiteAction({
                action: 'cube-spawn',
                target: vid.slice(0, 48),
                posX: +pos.posX.toFixed(2),
                posZ: +pos.posZ.toFixed(2),
                speed: 1.0,
              });
              // ローカル画面上の radial wave 発火
              //   ・click で既に発火済 (window.__clickPulseFiredForVid === vid) ならスキップ (位置正確性維持)
              //   ・そうでなければ (キーボード / ホイール / スワイプ等) RW2D.lastTap 位置から発火
              if (window.__clickPulseFiredForVid === vid) {
                window.__clickPulseFiredForVid = null;   // 消費
                log(kind + '-nav ' + vid + ' spawn @(' + pos.posX.toFixed(1) + ',' + pos.posZ.toFixed(1) + ') [click-pulse 既発火]');
              } else {
                try { _rw2dFirePulse(RW2D.lastTap.x, RW2D.lastTap.y, vid); } catch(_) {}
                log(kind + '-nav ' + vid + ' spawn @(' + pos.posX.toFixed(1) + ',' + pos.posZ.toFixed(1) + ') + rw2d @(' + RW2D.lastTap.x.toFixed(0) + ',' + RW2D.lastTap.y.toFixed(0) + ') [hashchange]');
              }
              _lastSpeedKey = null;   // 直後の速度ポーリングで同期
            }
          } else {
            // 動画 page 以外へ戻った → despawn
            _onVideoLeave();
          }
        } catch (err) { log('video hashchange err: ' + err.message); }
      };
      iframeWin.addEventListener('hashchange', handler);
      _env.shortsHashHandler = handler;
      _env.shortsHashWin = iframeWin;
      handler();   // 初回チェック

      // Playback 状態ポーリング (500ms): play/pause/speed 変化を検出して cube-speed 送信
      if (_env.playbackPoller) { try { clearInterval(_env.playbackPoller); } catch(_) {} }
      _env.playbackPoller = setInterval(() => {
        if (!_lastVideoId) return;
        const s = _getPlayerState();
        const effSpeed = s.playing ? s.speed : 0;   // 停止時は速度 0
        const key = s.playing + ':' + effSpeed;
        if (key !== _lastSpeedKey) {
          _lastSpeedKey = key;
          emitSiteAction({
            action: 'cube-speed',
            target: _lastVideoId,
            speed: effSpeed,
          });
          log('cube-speed ' + _lastVideoId + ' → ' + effSpeed + 'x (playing=' + s.playing + ')');
        }
      }, 500);
    }
    log('specific listeners attached (video-card/short-card/brand/chip/nav-link/recommend/search/video-hashchange + cube pool) [v4]');
  }

  function emitSiteAction(data) {
    if (!socket || !socket.connected) return;
    try {
      data.site = 'youtube';
      data.t = Date.now();
      socket.emit('siteAction', data);
    } catch (err) { log('siteAction emit err: ' + err.message); }
  }

  // ==== Energy / Tension / Flow 計算 (30Hz) + emit (1Hz) ====
  let lastTickT = performance.now();
  let lastEmitT = 0;
  function tick() {
    try {
      const now = performance.now();
      const dt = Math.max(0.001, Math.min(0.1, (now - lastTickT) / 1000));
      lastTickT = now;
      // マウス速度・加速度
      const dx = _env.mouse.x - _env.mouse.lastX;
      const dy = _env.mouse.y - _env.mouse.lastY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const rawV = dist / dt;
      const normV = Math.min(1, rawV / 3000);
      const normA = Math.min(1, Math.abs(normV - _env.mouse.prevSpeed) / dt / 10);
      _env.mouse.lastX = _env.mouse.x;
      _env.mouse.lastY = _env.mouse.y;
      _env.mouse.prevSpeed = normV;
      // 離散イベント頻度
      const normC = Math.min(1, (_env.clickCount + _env.touchCount * 0.5) / 5);
      const normS = Math.min(1, _env.scroll.wheelAccum / 500);
      const normR = Math.min(1, _env.mutationCount / 20);
      _env.clickCount = 0; _env.touchCount = 0;
      _env.scroll.wheelAccum = 0; _env.mutationCount = 0;
      // EMA
      _env.smooth.V = ema(_env.smooth.V, normV, _env.alpha.V);
      _env.smooth.A = ema(_env.smooth.A, normA, _env.alpha.A);
      _env.smooth.C = ema(_env.smooth.C, normC, _env.alpha.C);
      _env.smooth.S = ema(_env.smooth.S, Math.min(1, normS + normR * 0.3), _env.alpha.S);
      // velocity history
      _env.velHist.push({ t: now, v: normV });
      while (_env.velHist.length && now - _env.velHist[0].t > 2000) _env.velHist.shift();
      if (_env.velHist.length > 200) _env.velHist.length = 200;
      // Energy / Tension / Flow
      const e = Math.min(1, 0.3 * _env.smooth.V + 0.25 * _env.smooth.A +
                           0.25 * _env.smooth.C + 0.2 * _env.smooth.S);
      const t = Math.min(1, 0.6 * _env.smooth.A + 0.4 * Math.abs(_env.smooth.C - _env.smooth.S));
      let flowRaw = 0;
      if (_env.velHist.length >= 3) {
        let sum = 0; for (const h of _env.velHist) sum += h.v;
        const mean = sum / _env.velHist.length;
        if (mean > 0.05) {
          let sq = 0; for (const h of _env.velHist) sq += (h.v - mean) * (h.v - mean);
          const std = Math.sqrt(sq / _env.velHist.length);
          flowRaw = Math.max(0, 1 - std / 0.3);
        }
      }
      _env.smooth.F = ema(_env.smooth.F, flowRaw, _env.alpha.F);
      _env.params.energy = e;
      _env.params.tension = t;
      _env.params.flow = Math.min(1, _env.smooth.F);
    } catch (err) { log('tick err: ' + err.message); }
  }
  function emitEnvParams() {
    const now = performance.now();
    if (now - lastEmitT < 1000) return;
    lastEmitT = now;
    if (!socket || !socket.connected) return;
    try {
      socket.emit('envParams', {
        e: _env.params.energy,
        t: _env.params.tension,
        f: _env.params.flow,
      });
    } catch (err) { log('envParams emit err: ' + err.message); }
  }

  // ==== main loop ====
  function mainLoop() {
    tick();
    emitEnvParams();
    requestAnimationFrame(mainLoop);
  }

  // Tweet タブ (/sites/x-ui-study-detailed-v4 iframe) からの postMessage を siteAction へ中継
  //   Q1=a: 親 /youtube ソケット発信のみ受理するためここで中継する (サーバ側では同一 socket 1Hz レート制限)
  try {
    window.addEventListener('message', (e) => {
      const d = e && e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'x-tweet-posted') {
        try { emitSiteAction({ action: 'tweet-posted', target: 'tweet' }); } catch (_) {}
      } else if (d.type === 'x-tweet-like') {
        try { emitSiteAction({ action: 'x-like', target: String(d.id || 'tweet').slice(0, 64) }); } catch (_) {}
      } else if (d.type === 'x-tweet-repost') {
        try { emitSiteAction({ action: 'x-repost', target: String(d.id || 'tweet').slice(0, 64) }); } catch (_) {}
      }
    });
  } catch (_) {}

  // ==== socket 初期化 ====
  function initSocket() {
    try {
      const cfg = window.APP_CONFIG || {};
      socket = cfg.socketUrl ? io(cfg.socketUrl) : io();
      socket.on('connect', () => {
        myId = socket.id;
        setStatus('接続済 #' + socket.id.slice(0, 6));
        log('socket connected: ' + socket.id);
        // 球体モード用: /youtube 入室時に youtube-enter 発火 (master が受けて TreeVoxel spawn 計算)
        //   接続成立後 1 回だけ emit (平面モード時は無視される)
        try {
          // /home サインイン情報を埋め込み (サーバで該当 tree に signInTime 紐付け)
          let userToken = null, signInTime = null;
          try {
            userToken = localStorage.getItem('space2.userToken') || null;
            const st = localStorage.getItem('space2.signInTime');
            signInTime = st ? Number(st) : null;
            if (!isFinite(signInTime)) signInTime = null;
          } catch (_) {}
          emitSiteAction({ action: 'youtube-enter', target: 'init', userToken, signInTime });
          log('youtube-enter emitted token=' + (userToken ? userToken.slice(0,8) : '-') + ' signInTime=' + signInTime);
        } catch (_) {}
        // 再生中の currentTime を周期的に emit (パネル #1 用)
        //   /youtube-ui-study は iframe で埋め込まれているため、.sim-player は
        //   iframe.contentDocument 内。input[type=range].value が現在秒を保持しているので直接読取る。
        //   vid は URL hash (#watch/X / #shorts/X) から抽出 (既存 _extractVidFromHash 利用)。
        try {
          if (window.__ytTimeTimer) clearInterval(window.__ytTimeTimer);
          window.__ytPlayCounter = { vid: null, lastT: performance.now() };
          window.__ytDebugTick = 0;
          window.__ytTimeTimer = setInterval(() => {
            window.__ytDebugTick = (window.__ytDebugTick || 0) + 1;
            // ===== 診断ログ (案 C): 各段階の到達可否と値を記録 =====
            const dbg = { tick: window.__ytDebugTick };
            try {
              dbg.hasIframe = !!iframe;
              dbg.hasContentDoc = !!(iframe && iframe.contentDocument);
              if (!dbg.hasContentDoc) {
                console.log('[yt-time-debug]', dbg, 'SKIP: no iframe.contentDocument');
                if (dbg.tick === 1 || dbg.tick === 5 || dbg.tick % 10 === 0) log('[yt-time-debug] ' + JSON.stringify(dbg) + ' SKIP: no contentDocument');
                return;
              }
              const idoc = iframe.contentDocument;
              const p = idoc.querySelector('.sim-player');
              dbg.hasSimPlayer = !!p;
              const r = p ? p.querySelector('input[type="range"]') : null;
              dbg.hasInputRange = !!r;
              const ct = r ? Number(r.value) || 0 : 0;
              dbg.currentTime = ct;
              // vid 抽出をインライン化 (_extractVidFromHash は attachToIframe 内スコープのため参照不能)
              let vid = '';
              try {
                const h = (idoc.defaultView && idoc.defaultView.location && idoc.defaultView.location.hash) || '';
                const m = h.match(/#(?:watch|shorts)\/([^?&]+)/);
                vid = m ? decodeURIComponent(m[1]) : '';
              } catch (_) {}
              dbg.vid = vid || '(empty)';
              const c = window.__ytPlayCounter;
              if (c.vid !== vid) c.vid = vid;
              c.lastT = performance.now();
              dbg.socketConnected = !!(socket && socket.connected);
              dbg.willEmit = true;
              emitSiteAction({ action: 'yt-time', target: 'tick', currentTime: ct });
              dbg.emitOK = true;
              console.log('[yt-time-debug]', dbg);
              if (dbg.tick === 1 || dbg.tick === 5 || dbg.tick % 10 === 0) {
                log('[yt-time-debug] ' + JSON.stringify(dbg));
              }
            } catch (err) {
              dbg.error = (err && err.message) || String(err);
              console.log('[yt-time-debug]', dbg, 'EXCEPTION');
              log('[yt-time-debug] EXCEPTION ' + (err && err.message));
            }
          }, 1000);   // 1 秒周期
          log('[yt-time-debug] setInterval started (1Hz)');
        } catch (err) {
          log('[yt-time-debug] setup failed: ' + (err && err.message));
        }
      });
      socket.on('disconnect', () => {
        setStatus('切断');
        log('socket disconnected');
      });
      // 他クライアントが発火した siteAction を受信 → 画面端からランダム位置で 2D radial wave 発火
      //   対応: channel-subscribe (orange) / channel-like (pink)
      //   自分の emit は data.clientId === socket.id で除外
      socket.on('siteAction', (data) => {
        try {
          if (!data || typeof data !== 'object') return;
          if (data.clientId && data.clientId === socket.id) return;   // 自分の emit は無視
          const act = data.action;
          if (act === 'channel-subscribe' || act === 'channel-like') {
            const color = (act === 'channel-subscribe') ? 0xf97316 : 0xec4899;
            const pos = _rw2dPickEdgePos();
            _rw2dFirePulse(pos.x, pos.y, null, color);
            const cid = (data.clientId || '?').slice(0, 6);
            log('[remote-wave] ' + act + ' from edge by ' + cid);
          }
        } catch (err) { log('siteAction recv err: ' + err.message); }
      });
    } catch (err) {
      setStatus('socket err');
      log('socket init err: ' + err.message);
    }
  }

  // ==== iframe (v7 app.js) からの postMessage 受信 ====
  //   v7 YTStore.comment / reply が生成した実 ID を使って yt-comment / yt-reply emit
  //   根本解決: 2 プログラムでの ID 2 重生成を廃止、v7 の ID を一元使用
  window.addEventListener('message', (e) => {
    try {
      const d = e.data;
      if (!d || d.type !== 'yt-comment-created') return;
      if (!d.vid || !d.id) return;
      if (d.parent) {
        emitSiteAction({ action: 'yt-reply', target: d.vid, parent: d.parent, replyId: d.id });
        log('[yt-reply] vid=' + d.vid.slice(0, 12) + ' parent=' + d.parent.slice(0, 12) + ' rid=' + d.id.slice(0, 16));
      } else {
        emitSiteAction({ action: 'yt-comment', target: d.vid, commentId: d.id });
        log('[yt-comment] vid=' + d.vid.slice(0, 12) + ' cid=' + d.id.slice(0, 16));
      }
    } catch (_) {}
  });

  // ==== 初期化 ====
  function init() {
    // ブラウザリロード検知 → /space2/home へリダイレクト (socket 切断 + 初期化中断)
    //   PerformanceNavigationTiming.type === 'reload' が立っていればリロード由来
    try {
      const navEntries = performance.getEntriesByType('navigation');
      if (navEntries.length > 0 && navEntries[0].type === 'reload') {
        log('[reload-detect] /youtube reload → /space2/home へ遷移');
        try { if (typeof socket !== 'undefined' && socket && socket.disconnect) socket.disconnect(); } catch (_) {}
        location.href = '/space2/home';
        return;
      }
    } catch (_) {}
    initSocket();
    // iframe load 毎に attach (navigate 跨ぎ対応)
    iframe.addEventListener('load', () => {
      log('iframe load → attach check');
      setTimeout(attachToIframe, 100);
    });
    // 初回 (既にロード済の場合に備え)
    setTimeout(attachToIframe, 300);
    mainLoop();
    log('init done (Energy loop running)');
  }

  window.__spaceYtInit = init;
})();
