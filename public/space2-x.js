// space2-x.js — /space2/x スマホ専用ページ用クライアント (最小構成)
//   ・x-ui-study-detailed-v4 を iframe で表示
//   ・/youtube と独立したインスタンス (site='x')
//   ・タップ時にローカル 2D radial wave 発火 + siteAction 'generic' を全体に送信
//   ・iframe の load 毎に再 attach (thread.html / trends.html への navigation 対応)
//   ・最小構成: 特定ボタン検出は無し (将来的に post-select, post-like, repost, follow 等を追加予定)

(function () {
  'use strict';

  let socket = null;
  let myId = null;
  const iframe = document.getElementById('site-frame');

  // ===== 画面内 radial wave (2D canvas オーバーレイ) - /youtube と同じ仕組み =====
  const RW2D = {
    canvas: null, ctx: null,
    cols: 12, rows: 0, cellPx: 0,
    pulses: [],
    lastTap: { x: 0, y: 0 },
    COLORS: [0x22d3ee, 0xf472b6, 0xa78bfa, 0xfacc15, 0x4ade80,
             0xf97316, 0x60a5fa, 0xef4444, 0xec4899, 0x14b8a6],
    PULSE_LIFETIME: 3.0, PULSE_SPEED: 10, RING_WIDTH: 2.5, MAX_PULSES: 4,
  };
  function _rw2dRandomColor() {
    return RW2D.COLORS[Math.floor(Math.random() * RW2D.COLORS.length)];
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
  function _rw2dFirePulse(tapX, tapY, colorHex) {
    if (!RW2D.ctx) return;
    const cx = tapX / RW2D.cellPx;
    const cy = tapY / RW2D.cellPx;
    const color = (typeof colorHex === 'number') ? colorHex : _rw2dRandomColor();
    RW2D.pulses.push({
      cx, cy, birthT: performance.now() / 1000,
      r: (color >> 16) & 0xff, g: (color >> 8) & 0xff, b: color & 0xff,
    });
    while (RW2D.pulses.length > RW2D.MAX_PULSES) RW2D.pulses.shift();
  }
  function _rw2dPickEdgePos() {
    const side = Math.floor(Math.random() * 4);
    switch (side) {
      case 0: return { x: Math.random() * window.innerWidth, y: 0 };
      case 1: return { x: window.innerWidth, y: Math.random() * window.innerHeight };
      case 2: return { x: Math.random() * window.innerWidth, y: window.innerHeight };
      default: return { x: 0, y: Math.random() * window.innerHeight };
    }
  }
  function _rw2dRender() {
    requestAnimationFrame(_rw2dRender);
    const ctx = RW2D.ctx;
    if (!ctx) return;
    const now = performance.now() / 1000;
    ctx.clearRect(0, 0, RW2D.canvas.width, RW2D.canvas.height);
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

  // ===== 状態表示 / ログ =====
  const statusEl = document.getElementById('status');
  const logEl = document.getElementById('log');
  function setStatus(s) { if (statusEl) statusEl.textContent = s; }
  function log(msg) {
    if (!logEl) return;
    const d = document.createElement('div');
    d.textContent = msg;
    logEl.insertBefore(d, logEl.firstChild);
    while (logEl.children.length > 8) logEl.removeChild(logEl.lastChild);
  }

  // ===== iframe attach (load 毎に再 attach) =====
  const _env = { attached: false, attachedDoc: null };
  function attachToIframe() {
    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument || (win && win.document);
      if (!win || !doc) { setTimeout(attachToIframe, 200); return; }
      if (!doc.body || doc.body.children.length === 0) {
        setTimeout(attachToIframe, 200);
        return;
      }
      if (_env.attached && _env.attachedDoc === doc) return;
      _env.attached = true;
      _env.attachedDoc = doc;
      // タップ位置キャプチャ (lastTap 更新のみ、発火は data-act 判定後)
      doc.body.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches[0]) {
          RW2D.lastTap.x = e.touches[0].clientX;
          RW2D.lastTap.y = e.touches[0].clientY;
        }
      }, { capture: true, passive: true });
      // ボタン別 click 検知 — like / repost / follow のみ wave + info360-post
      //   汎用タップでの radial wave 発火と info360-post 送信は廃止
      doc.body.addEventListener('click', (e) => {
        if (typeof e.clientX === 'number') { RW2D.lastTap.x = e.clientX; RW2D.lastTap.y = e.clientY; }
        const btn = e.target && e.target.closest && e.target.closest('[data-act]');
        if (!btn) return;
        const act = btn.getAttribute('data-act');
        let color = null, label = null, postText = null;
        if (act === 'like')        { color = 0xec4899; label = 'いいね';   postText = 'いいねしました'; }
        else if (act === 'repost') { color = 0x4ade80; label = 'リポスト'; postText = 'リポストしました'; }
        else if (act === 'follow') { color = 0xf97316; label = 'フォロー'; postText = 'フォローしました'; }
        else return;
        // ローカル radial wave (タップ位置)
        _rw2dFirePulse(e.clientX, e.clientY, color);
        // 他クライアントへ siteAction 送信
        emitSiteAction({ action: 'x-' + act, target: btn.getAttribute('data-id') || '' });
        // 効果15 情報空間360 ライブ投稿
        emitSiteAction({
          action: 'info360-post',
          payload: { platform: 'X', text: postText, media: 'none', name: 'X User', handle: '@x', postId: act + '-' + Date.now(), likes: 0, replies: 0, reposts: 0 }
        });
        log('[x-action] ' + act);
      }, true);
      // form submit 捕捉 — 実際の投稿内容を INFO360 へ送信
      //   data-form="post" / "reply" / "thread" が対象 (search / dm / draft 等は除外)
      doc.addEventListener('submit', (e) => {
        try {
          const f = e.target;
          if (!f || !f.dataset || !f.dataset.form) return;
          const mode = f.dataset.form;
          if (mode !== 'post' && mode !== 'reply' && mode !== 'thread') return;
          const fd = new FormData(f);
          const text = String(fd.get('text') || '').trim();
          if (!text) return;
          const mediaVal = String(fd.get('media') || 'none'); // 'none' | 'image' | 'video'
          const media = (mediaVal === 'image' || mediaVal === 'video') ? mediaVal : 'none';
          // 複数行の thread は 1 行目を代表としつつ全文を送る (INFO360 側で折返し)
          const kind = mode === 'reply' ? '返信' : (mode === 'thread' ? 'スレッド' : 'ポスト');
          emitSiteAction({
            action: 'info360-post',
            payload: {
              platform: 'X',
              text: text.slice(0, 280),
              media: media,
              name: 'X User', handle: '@x',
              postId: mode + '-' + Date.now(),
              likes: 0, replies: 0, reposts: 0,
              topic: kind
            }
          });
          log('[x-post] ' + mode + ' (' + text.slice(0, 20) + ')');
        } catch (err) { log('submit capture err: ' + err.message); }
      }, true);
      log('iframe attached (doc=' + (doc.URL || 'unknown').slice(0, 40) + ')');
    } catch (err) {
      log('attach err: ' + err.message);
    }
  }
  function emitSiteAction(data) {
    if (!socket || !socket.connected) return;
    try {
      data.site = 'x';
      data.t = Date.now();
      socket.emit('siteAction', data);
    } catch (err) { log('siteAction emit err: ' + err.message); }
  }

  // ===== socket.io 初期化 =====
  function initSocket() {
    if (typeof io === 'undefined') { setStatus('socket.io未読込'); return; }
    try {
      const cfg = window.APP_CONFIG || {};
      socket = cfg.socketUrl ? io(cfg.socketUrl) : io();
      socket.on('connect', () => {
        myId = socket.id;
        setStatus('接続済 #' + socket.id.slice(0, 6));
        log('socket connected: ' + socket.id);
      });
      socket.on('disconnect', () => {
        setStatus('切断');
        log('socket disconnected');
      });
      // 他クライアントが発火した siteAction を受信 → 画面端からランダム位置で 2D radial wave 発火
      //   /youtube と同一ロジック (channel-subscribe/like 色連動含む)
      socket.on('siteAction', (data) => {
        try {
          if (!data || typeof data !== 'object') return;
          if (data.clientId && data.clientId === socket.id) return;
          const act = data.action;
          let color = null;
          if (act === 'channel-subscribe') color = 0xf97316;
          else if (act === 'channel-like') color = 0xec4899;
          else if (act === 'x-like')       color = 0xec4899;
          else if (act === 'x-repost')     color = 0x4ade80;
          else if (act === 'x-follow')     color = 0xf97316;
          if (color !== null) {
            const pos = _rw2dPickEdgePos();
            _rw2dFirePulse(pos.x, pos.y, color);
            log('[remote-wave] ' + act + ' from edge by ' + (data.clientId || '?').slice(0, 6));
          }
        } catch (err) { log('siteAction recv err: ' + err.message); }
      });
    } catch (err) {
      setStatus('socket err');
      log('socket init err: ' + err.message);
    }
  }

  // ===== 初期化 =====
  function init() {
    initSocket();
    // iframe load 毎に attach (navigate 跨ぎ対応: thread.html / trends.html 等)
    iframe.addEventListener('load', () => {
      log('iframe load → attach check');
      _env.attached = false;    // 強制 re-attach (新 doc 用)
      _env.attachedDoc = null;
      setTimeout(attachToIframe, 100);
    });
    setTimeout(attachToIframe, 300);
  }

  window.__spaceXInit = init;
})();
