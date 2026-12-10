// space2-snap.js — 壁ボックス snap 操作パネル (独立 2D UI)
//   ・snap タグ ON かつサーバー snapFace != null のクライアントのみ表示
//   ・6 面 (A..F) を切り替えて、その面に配置された各クライアントの base 矩形を表示
//   ・border を左ドラッグ → forceSnapPos emit で位置移動 (全クライアント同期)
//   ・border 右クリック → ジャンプタブ (他面に切替) を表示
//   ・この panel は pose を emit しないため、world 側 avatar として出現しない

(function () {
  'use strict';

  // ===== 面定義 (A..F) =====
  //   face.axis: 法線軸 ('x'|'y'|'z')
  //   face.sign: 法線向き (+1|-1)
  //   face.ua / face.va: 接線 2 軸 (パネル u = 右方向, v = 上方向 (SVG 反転前の論理軸))
  //   face.uRange / face.vRange: 世界座標範囲
  // wall-box local 空間基準 (常に [-1, 1] × [-1, 1]、WALLBOX_SIZE=2m の半辺 = 1m)
  //   plane / sphere モード問わずパネル UI の範囲は不変。world 変換は wall-box 位置+回転で動的
  const WALLBOX_HALF = 1;
  const FACES = [
    { label: 'A', name: '+X', axis: 'x', sign: +1, ua: 'z', va: 'y', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
    { label: 'B', name: '-X', axis: 'x', sign: -1, ua: 'z', va: 'y', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
    { label: 'C', name: '+Y', axis: 'y', sign: +1, ua: 'x', va: 'z', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
    { label: 'D', name: '-Y', axis: 'y', sign: -1, ua: 'x', va: 'z', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
    { label: 'E', name: '+Z', axis: 'z', sign: +1, ua: 'x', va: 'y', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
    { label: 'F', name: '-Z', axis: 'z', sign: -1, ua: 'x', va: 'y', uRange: [-WALLBOX_HALF, WALLBOX_HALF], vRange: [-WALLBOX_HALF, WALLBOX_HALF] },
  ];
  const faceByName = (name) => FACES.find((f) => f.name === name);
  const faceByLabel = (label) => FACES.find((f) => f.label === label);

  // 表示設定
  const CANVAS_SIZE = 500;
  const MARGIN = 40;
  const PLOT_SIZE = CANVAS_SIZE - MARGIN * 2;   // 面の 3m 範囲を描画するピクセル数 (正方面)
  // 非正方面 (+X/-X/+Z/-Z は u=3m, v=3m なので正方形、+Y/-Y も 3m×3m 正方なので全面正方)

  let socket = null;
  let selfId = null;
  // 共通視点 (viewerEye) — 全クライアントで共有される 3D 視点座標
  //   各面に (u, v) として投影し、ドラッグ中の矩形中心をスナップ可能な点として表示
  let viewerEye = { x: 0, y: 1.5, z: 0 };
  const clients = new Map();

  // 検証トグル (master パネルと同一の `effectState` イベントで全クライアント同期)
  // EFFECT_DEFS を 2 セクション化: 球体効果 / 平面床効果
  //   各効果は所属モードが ON の時のみ機能する (平面効果はほぼすべての既存効果、球体効果は将来追加)
  const EFFECT_DEFS = {
    sphere: [
      // 現時点では該当なし (将来の球体ワールド固有効果用枠)
    ],
    plane: [
      { n: 1, label: '効果1' },
      { n: 2, label: '効果2 (スマホ UI)' },
      { n: 3, label: '効果3 (影)' },
      { n: 4, label: '効果4 (魚)' },
      { n: 5, label: '効果5 (テーマ)' },
      { n: 6, label: '効果6' },
      { n: 7, label: '効果7 (窓枠)' },
      { n: 8, label: '効果8' },
      { n: 9, label: '効果9 (窓枠off-axis)' },
      { n: 11, label: '効果11 (街並み色伝播)' },
      { n: 12, label: '効果12 (窓枠スケルトン)' },
      { n: 13, label: '効果13 (壁)' },
      { n: 14, label: '効果14 (昼光照明)' },
      { n: 15, label: '効果15 (情報空間360)' },
      { n: 16, label: '効果16 (固定立方体)' },
      { n: 17, label: '効果17 (動画立方体)' },
    ],
  };
  const effectStates = {};   // id → { entryTag, display:{width,height}, customTags:[], snapFace, pos:{x,y,z} }
  let activeFaceLabel = 'A';
  let hoverClientId = null;

  function log(msg) {
    const el = document.getElementById('log');
    if (el) el.textContent = String(msg);
    console.log('[snap-panel]', msg);
  }

  function setStatus(txt, color) {
    const el = document.getElementById('status');
    if (!el) return;
    el.textContent = txt;
    el.style.color = color || '';
  }

  // ===== クライアント状態管理 =====
  function ensureClient(id) {
    let c = clients.get(id);
    if (!c) {
      c = { entryTag: null, display: { width: 0.5, height: 0.3 }, customTags: [], snapFace: null,
            pos: { x: 0, y: 0, z: 0 }, color: '#22d3ee' };
      clients.set(id, c);
    }
    return c;
  }

  function hasSnapTag(c) {
    return c && Array.isArray(c.customTags) && c.customTags.indexOf('snap') >= 0;
  }

  // 「表示対象」= snap タグ ON かつ snapFace != null
  function isVisibleOnPanel(c) {
    return hasSnapTag(c) && c.snapFace;
  }

  // 現在選択面にスナップ中のクライアント一覧
  function clientsOnActiveFace() {
    const face = faceByLabel(activeFaceLabel);
    if (!face) return [];
    const result = [];
    for (const [id, c] of clients.entries()) {
      if (!isVisibleOnPanel(c)) continue;
      if (c.snapFace !== face.name) continue;
      result.push({ id, c });
    }
    return result;
  }

  // ===== wall-box world ↔ local 変換 =====
  //   plane: pos = (0, 1, 0), yaw = 0°
  //   sphere: pos = (0, R+1, 0), yaw = 45° (Three.js の YXZ Euler で Y 周り 45°)
  //   回転は Y 軸のみなので 2D xz 平面での回転行列で十分
  let _snapSphRadius = 10;   // STYLE styleConfig から更新
  function wallBoxCenter() {
    if (_currentSceneMode === 'sphere') return { x: 0, y: _snapSphRadius + 1, z: 0 };
    return { x: 0, y: 1, z: 0 };
  }
  function wallBoxYawRad() {
    return (_currentSceneMode === 'sphere') ? (Math.PI / 4) : 0;
  }
  // world → wall-box local (translate + inverse Y 回転)
  function worldToWallBoxLocal(pos) {
    const c = wallBoxCenter();
    const dx = pos.x - c.x, dy = pos.y - c.y, dz = pos.z - c.z;
    const yaw = wallBoxYawRad();
    const cs = Math.cos(-yaw), sn = Math.sin(-yaw);
    return { x: dx * cs + dz * sn, y: dy, z: -dx * sn + dz * cs };
  }
  // wall-box local → world (Y 回転 + translate)
  function wallBoxLocalToWorld(local) {
    const c = wallBoxCenter();
    const yaw = wallBoxYawRad();
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    return {
      x: local.x * cs + local.z * sn + c.x,
      y: local.y + c.y,
      z: -local.x * sn + local.z * cs + c.z,
    };
  }

  // ===== 座標変換 =====
  // world 座標 (x,y,z) → face UV (wall-box local tangent 軸に投影)
  function worldToUV(face, pos) {
    const local = worldToWallBoxLocal(pos);
    return { u: local[face.ua], v: local[face.va] };
  }
  // face UV → world (face の法線軸を ±WALLBOX_HALF に固定、tangent 軸に u/v を配置、world へ変換)
  function uvToWorld(face, u, v) {
    const local = { x: 0, y: 0, z: 0 };
    local[face.axis] = face.sign * WALLBOX_HALF;
    local[face.ua] = u;
    local[face.va] = v;
    return wallBoxLocalToWorld(local);
  }

  // u,v (meters) → SVG pixel (x, y)。SVG y は上向き反転
  function uvToPx(face, u, v) {
    const uRange = face.uRange, vRange = face.vRange;
    const uN = (u - uRange[0]) / (uRange[1] - uRange[0]);   // 0..1
    const vN = (v - vRange[0]) / (vRange[1] - vRange[0]);   // 0..1
    const px = MARGIN + uN * PLOT_SIZE;
    const py = MARGIN + (1 - vN) * PLOT_SIZE;               // SVG 上下反転
    return { x: px, y: py };
  }

  // SVG pixel → u,v (meters)
  function pxToUV(face, px, py) {
    const uRange = face.uRange, vRange = face.vRange;
    const uN = (px - MARGIN) / PLOT_SIZE;
    const vN = 1 - (py - MARGIN) / PLOT_SIZE;
    const u = uRange[0] + uN * (uRange[1] - uRange[0]);
    const v = vRange[0] + vN * (vRange[1] - vRange[0]);
    return { u, v };
  }

  // u,v の clamp (face range 内)
  function clampUV(face, u, v) {
    return {
      u: Math.max(face.uRange[0], Math.min(face.uRange[1], u)),
      v: Math.max(face.vRange[0], Math.min(face.vRange[1], v)),
    };
  }

  // ===== 描画 =====
  function render() {
    const svg = document.getElementById('svg');
    if (!svg) return;
    const face = faceByLabel(activeFaceLabel);
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    // 壁面背景
    const bg = svgEl('rect', {
      x: MARGIN, y: MARGIN, width: PLOT_SIZE, height: PLOT_SIZE,
      fill: '#334155', stroke: '#64748b', 'stroke-width': 1,
    });
    svg.appendChild(bg);

    // グリッド (0.5m 刻み)
    const uSpan = face.uRange[1] - face.uRange[0];
    const vSpan = face.vRange[1] - face.vRange[0];
    for (let g = 0.5; g < uSpan; g += 0.5) {
      const x = MARGIN + (g / uSpan) * PLOT_SIZE;
      svg.appendChild(svgEl('line', {
        x1: x, y1: MARGIN, x2: x, y2: MARGIN + PLOT_SIZE,
        stroke: '#475569', 'stroke-width': 0.5,
      }));
    }
    for (let g = 0.5; g < vSpan; g += 0.5) {
      const y = MARGIN + (g / vSpan) * PLOT_SIZE;
      svg.appendChild(svgEl('line', {
        x1: MARGIN, y1: y, x2: MARGIN + PLOT_SIZE, y2: y,
        stroke: '#475569', 'stroke-width': 0.5,
      }));
    }

    // 軸ラベル
    svg.appendChild(svgEl('text', {
      x: MARGIN + PLOT_SIZE / 2, y: MARGIN - 8,
      fill: '#94a3b8', 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'monospace',
    }, `← ${face.ua} →  (${face.uRange[0]}m .. ${face.uRange[1]}m)`));
    svg.appendChild(svgEl('text', {
      x: MARGIN - 8, y: MARGIN + PLOT_SIZE / 2,
      fill: '#94a3b8', 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'monospace',
      transform: `rotate(-90 ${MARGIN - 8} ${MARGIN + PLOT_SIZE / 2})`,
    }, `↑ ${face.va} ↓  (${face.vRange[0]}m .. ${face.vRange[1]}m)`));

    // 面ラベル
    svg.appendChild(svgEl('text', {
      x: MARGIN + PLOT_SIZE - 6, y: MARGIN + 14,
      fill: '#e2e8f0', 'font-size': 13, 'text-anchor': 'end', 'font-weight': 700,
    }, `${face.label}  (${face.name})`));

    // 共通視点 (viewerEye) を面に投影した点 — スナップターゲット
    {
      const vuv = worldToUV(face, viewerEye);
      // 面の (u, v) 範囲内のときのみ描画 (範囲外なら non-informative)
      if (vuv.u >= face.uRange[0] - 0.01 && vuv.u <= face.uRange[1] + 0.01 &&
          vuv.v >= face.vRange[0] - 0.01 && vuv.v <= face.vRange[1] + 0.01) {
        const vpx = uvToPx(face, vuv.u, vuv.v);
        // 十字マーク + 円
        svg.appendChild(svgEl('line', {
          x1: vpx.x - 8, y1: vpx.y, x2: vpx.x + 8, y2: vpx.y,
          stroke: '#f472b6', 'stroke-width': 1.2, 'pointer-events': 'none',
        }));
        svg.appendChild(svgEl('line', {
          x1: vpx.x, y1: vpx.y - 8, x2: vpx.x, y2: vpx.y + 8,
          stroke: '#f472b6', 'stroke-width': 1.2, 'pointer-events': 'none',
        }));
        svg.appendChild(svgEl('circle', {
          cx: vpx.x, cy: vpx.y, r: 3,
          fill: 'none', stroke: '#f472b6', 'stroke-width': 1.2,
          'pointer-events': 'none',
        }));
        svg.appendChild(svgEl('text', {
          x: vpx.x + 10, y: vpx.y - 6,
          fill: '#f472b6', 'font-size': 10, 'font-family': 'monospace',
          'pointer-events': 'none',
        }, `eye (${viewerEye.x.toFixed(2)},${viewerEye.y.toFixed(2)},${viewerEye.z.toFixed(2)})`));
      }
    }

    // 各クライアントの base 矩形を描画
    //   ・ドラッグ中はその対象のみ dragState.lastU/lastV に差し替え表示 (移動確定前のプレビュー)
    const list = clientsOnActiveFace();
    for (const { id, c } of list) {
      let uv;
      if (dragState && dragState.clientId === id && dragState.face.name === face.name
          && dragState.lastU != null && dragState.lastV != null) {
        uv = { u: dragState.lastU, v: dragState.lastV };
      } else {
        uv = worldToUV(face, c.pos);
      }
      const w = Number(c.display.width) || 0.5;
      const h = Number(c.display.height) || 0.3;
      const centerPx = uvToPx(face, uv.u, uv.v);
      // base 矩形の半幅/半高 (pixel)
      const halfWpx = (w / uSpan) * PLOT_SIZE / 2;
      const halfHpx = (h / vSpan) * PLOT_SIZE / 2;
      const isHover = (id === hoverClientId);
      const strokeCol = isHover ? '#facc15' : '#22d3ee';
      const fillCol   = isHover ? '#facc15' : '#22d3ee';
      const rect = svgEl('rect', {
        x: centerPx.x - halfWpx, y: centerPx.y - halfHpx,
        width: halfWpx * 2, height: halfHpx * 2,
        fill: fillCol,
        'fill-opacity': isHover ? 0.35 : 0.22,
        stroke: strokeCol,
        'stroke-width': 2,
        'data-client-id': id,
        'data-role': 'base-rect',
        style: 'cursor: move;',
      });
      svg.appendChild(rect);
      // 中心点
      svg.appendChild(svgEl('circle', {
        cx: centerPx.x, cy: centerPx.y, r: 3,
        fill: (id === hoverClientId) ? '#facc15' : '#22d3ee',
        'pointer-events': 'none',
      }));
      // ラベル (entryTag)
      const label = c.entryTag || id.slice(0, 4);
      svg.appendChild(svgEl('text', {
        x: centerPx.x + halfWpx + 4, y: centerPx.y + 4,
        fill: (id === hoverClientId) ? '#facc15' : '#e2e8f0',
        'font-size': 11, 'font-weight': 600, 'pointer-events': 'none',
      }, label + '  ' + w.toFixed(2) + '×' + h.toFixed(2) + 'm'));
    }

    // 画面情報
    const faceInfo = document.getElementById('face-info');
    if (faceInfo) faceInfo.textContent = `面 ${face.label} (${face.name}): ${list.length} クライアント`;

    renderSidebar();
  }

  function svgEl(tag, attrs, text) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    return el;
  }

  // サイズ入力中は DOM 再構築で focus/途中入力を失わないように skip
  function _isSidebarInputFocused() {
    const ae = document.activeElement;
    if (!ae || !ae.matches) return false;
    return ae.matches('#sidebar input, #sidebar button');
  }
  // ロック用: focus 時に捕捉した aspect ratio を保持 (clientId → w/h)
  const _szAspectLock = {};
  // 編集中 row (clientId) — focus 中 or 直前まで触っていた間は renderSidebar の再構築をスキップ
  const _szEditing = new Set();

  function renderSidebar() {
    if (_isSidebarInputFocused() || _szEditing.size > 0) return;   // 入力中 / 編集中 row がある時は書き換え回避
    const sel = document.getElementById('client-list');
    const all = document.getElementById('all-snap-list');
    if (sel) {
      const list = clientsOnActiveFace();
      sel.innerHTML = list.length === 0
        ? '<div style="color:#94a3b8;font-size:11px;">(なし)</div>'
        : list.map(({ id, c }) => {
          const w = Number(c.display.width) || 0.5;
          const h = Number(c.display.height) || 0.3;
          const face = faceByLabel(activeFaceLabel);
          const uv = worldToUV(face, c.pos);
          return `<div class="client-row${id === hoverClientId ? ' sel' : ''}" data-client-id="${id}">
            <div><span class="ctag">${c.entryTag || id.slice(0, 6)}</span></div>
            <div class="ccoords">${w.toFixed(3)}×${h.toFixed(3)}m  u=${uv.u.toFixed(2)} v=${uv.v.toFixed(2)}</div>
            <div class="size-edit">
              <input type="number" class="sz-w" step="0.01" min="0.01" max="10" value="${w.toFixed(3)}" />
              <span class="sz-sep">×</span>
              <input type="number" class="sz-h" step="0.01" min="0.01" max="10" value="${h.toFixed(3)}" />
              <button type="button" class="sz-apply">適用</button>
            </div>
          </div>`;
        }).join('');
    }
    if (all) {
      const rows = [];
      for (const [id, c] of clients.entries()) {
        if (!isVisibleOnPanel(c)) continue;
        rows.push(`<div class="client-row" data-client-id="${id}">
          <div><span class="ctag">${c.entryTag || id.slice(0, 6)}</span>  面 ${c.snapFace}</div>
        </div>`);
      }
      all.innerHTML = rows.length === 0 ? '<div style="color:#94a3b8;font-size:11px;">(なし)</div>' : rows.join('');
    }
  }

  // ===== サイズ編集: アスペクト比ロック + 適用 =====
  //   DOM 再構築問題:
  //     pose broadcast が ~60Hz で届く度に renderSidebar() が走ると、
  //     ユーザー入力中 or クリック直後 (focus 遷移中) に DOM を差し替えてしまい、
  //     ・入力値がサーバー値で上書きされる
  //     ・apply ボタンが click 発火前に消滅 → イベント不発
  //   対策:
  //     ・入力に focus が入ったら _szEditing に row id を追加 → renderSidebar skip
  //     ・apply は click ではなく mousedown + preventDefault で捕捉 (focus 遷移前に実行)
  //     ・apply or 外部 click で _szEditing から削除 → render 再開
  function _setupSizeEditDelegation() {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    // focus 時: アスペクト比を捕捉 + 編集中マーク
    sidebar.addEventListener('focusin', (ev) => {
      const el = ev.target;
      if (!el.matches || !el.matches('.sz-w, .sz-h')) return;
      const row = el.closest('.client-row');
      if (!row) return;
      const id = row.getAttribute('data-client-id');
      _szEditing.add(id);
      const wEl = row.querySelector('.sz-w');
      const hEl = row.querySelector('.sz-h');
      const w = parseFloat(wEl && wEl.value);
      const h = parseFloat(hEl && hEl.value);
      if (isFinite(w) && w > 0 && isFinite(h) && h > 0) {
        _szAspectLock[id] = w / h;
      }
    });
    // 入力中: ロック比率で相方を自動更新
    sidebar.addEventListener('input', (ev) => {
      const el = ev.target;
      if (!el.matches || !el.matches('.sz-w, .sz-h')) return;
      const row = el.closest('.client-row');
      if (!row) return;
      const id = row.getAttribute('data-client-id');
      const ratio = _szAspectLock[id];
      if (!ratio) return;
      const wEl = row.querySelector('.sz-w');
      const hEl = row.querySelector('.sz-h');
      const v = parseFloat(el.value);
      if (!isFinite(v) || v <= 0) return;
      if (el === wEl)       { hEl.value = (v / ratio).toFixed(3); }
      else if (el === hEl)  { wEl.value = (v * ratio).toFixed(3); }
    });
    // 適用ボタン: mousedown で捕捉 (focus 遷移前、DOM 書換え前に値を確定・送信)
    sidebar.addEventListener('mousedown', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.sz-apply') : null;
      if (!btn) return;
      ev.preventDefault();   // input から button への focus 遷移を抑止 → input.value が保持される
      const row = btn.closest('.client-row');
      if (!row) return;
      const id = row.getAttribute('data-client-id');
      const wEl = row.querySelector('.sz-w');
      const hEl = row.querySelector('.sz-h');
      const w = parseFloat(wEl && wEl.value);
      const h = parseFloat(hEl && hEl.value);
      if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0 || w > 10 || h > 10) {
        log('サイズ不正 (0 < w,h ≦ 10 m) w=' + wEl.value + ' h=' + hEl.value); return;
      }
      if (socket && socket.connected) {
        socket.emit('forceDisplaySize', { targetId: id, width: w, height: h });
        log('forceDisplaySize emit: ' + (id.slice(0, 6)) + ' → ' + w.toFixed(3) + '×' + h.toFixed(3) + 'm');
      } else {
        log('socket 未接続 - emit 不可');
      }
      // 編集完了 → render 再開
      _szEditing.delete(id);
      delete _szAspectLock[id];
      if (wEl) wEl.blur();
      if (hEl) hEl.blur();
      render();   // 即座に最新化
    });
    // サイドバー外部クリックで編集状態をクリア (操作キャンセル扱い)
    document.addEventListener('mousedown', (ev) => {
      if (sidebar.contains(ev.target)) return;
      if (_szEditing.size > 0) {
        _szEditing.clear();
        Object.keys(_szAspectLock).forEach((k) => delete _szAspectLock[k]);
        render();
      }
    });
  }

  // ===== 面タブ =====
  function renderFaceTabs() {
    const tabs = document.getElementById('face-tabs');
    tabs.innerHTML = '';
    for (const f of FACES) {
      const btn = document.createElement('button');
      btn.className = 'face-tab' + (f.label === activeFaceLabel ? ' active' : '');
      btn.textContent = f.label;
      btn.title = f.name;
      btn.addEventListener('click', () => {
        activeFaceLabel = f.label;
        hoverClientId = null;
        renderFaceTabs();
        render();
        _applyInfo360Visibility();
      });
      tabs.appendChild(btn);
    }
    // 情報空間360 タブ (6 面タブとは別、INFO360 モードに切替)
    const i360Btn = document.createElement('button');
    i360Btn.className = 'face-tab' + (activeFaceLabel === 'INFO360' ? ' active' : '');
    i360Btn.textContent = 'INFO360';
    i360Btn.title = '情報空間360 設定';
    i360Btn.style.minWidth = '70px';
    i360Btn.addEventListener('click', () => {
      activeFaceLabel = 'INFO360';
      renderFaceTabs();
      _applyInfo360Visibility();
    });
    tabs.appendChild(i360Btn);
    // STYLE タブ (床面透過度 + 将来の色調整)
    const styleBtn = document.createElement('button');
    styleBtn.className = 'face-tab' + (activeFaceLabel === 'STYLE' ? ' active' : '');
    styleBtn.textContent = 'STYLE';
    styleBtn.title = '外観 (透過度 / 色)';
    styleBtn.style.minWidth = '60px';
    styleBtn.addEventListener('click', () => {
      activeFaceLabel = 'STYLE';
      renderFaceTabs();
      _applyInfo360Visibility();
    });
    tabs.appendChild(styleBtn);
  }
  // INFO360 / STYLE タブ時は SVG/sidebar を隠し 該当 panel を表示
  function _applyInfo360Visibility() {
    const svgWrap = document.getElementById('canvas-wrap');
    const sidebar = document.getElementById('sidebar');
    const i360Panel = document.getElementById('info360-panel');
    const stylePanel = document.getElementById('style-panel');
    const isInfo360 = (activeFaceLabel === 'INFO360');
    const isStyle = (activeFaceLabel === 'STYLE');
    const isOther = isInfo360 || isStyle;
    if (svgWrap) svgWrap.style.display = isOther ? 'none' : '';
    if (sidebar) sidebar.style.display = isOther ? 'none' : '';
    if (i360Panel) { i360Panel.style.display = isInfo360 ? 'flex' : 'none'; i360Panel.style.flexDirection = isInfo360 ? 'column' : ''; }
    if (stylePanel) { stylePanel.style.display = isStyle ? 'flex' : 'none'; stylePanel.style.flexDirection = isStyle ? 'column' : ''; }
  }

  // ===== ドラッグ移動 =====
  let dragState = null;   // { clientId, face, startPx, startUV }
  function setupSvgInteraction() {
    const svg = document.getElementById('svg');
    svg.addEventListener('mousedown', onSvgMouseDown);
    window.addEventListener('mousemove', onSvgMouseMove);
    window.addEventListener('mouseup', onSvgMouseUp);
    svg.addEventListener('contextmenu', onSvgRightClick);
    svg.addEventListener('mousemove', onSvgHover);
  }

  function svgLocalPx(evt) {
    const svg = document.getElementById('svg');
    const rect = svg.getBoundingClientRect();
    // SVG viewBox は固定なので、clientX/Y を viewBox 空間にスケール
    const scale = CANVAS_SIZE / rect.width;
    return { px: (evt.clientX - rect.left) * scale, py: (evt.clientY - rect.top) * scale };
  }

  function clientIdFromTarget(target) {
    if (!target) return null;
    if (target.getAttribute && target.getAttribute('data-client-id')) return target.getAttribute('data-client-id');
    return null;
  }

  function onSvgMouseDown(evt) {
    if (evt.button !== 0) return;   // 左クリックのみ
    const id = clientIdFromTarget(evt.target);
    if (!id) return;
    const face = faceByLabel(activeFaceLabel);
    const c = clients.get(id);
    if (!face || !c) return;
    const { px, py } = svgLocalPx(evt);
    const uv = pxToUV(face, px, py);
    const centerUV = worldToUV(face, c.pos);
    dragState = {
      clientId: id, face,
      grabOffset: { du: centerUV.u - uv.u, dv: centerUV.v - uv.v },
      others: otherRectsOnFace(face, id),
      lastU: centerUV.u, lastV: centerUV.v,
    };
    evt.preventDefault();
  }

  // 他ディスプレイの辺にスナップ可能な距離 (メートル)
  const EDGE_SNAP_THRESHOLD_M = 0.05;

  // ドラッグ中の対象を除いた、同じ面にスナップ中の他クライアントの base 矩形 (u,v 空間)
  function otherRectsOnFace(face, excludeId) {
    const result = [];
    for (const [id, c] of clients.entries()) {
      if (id === excludeId) continue;
      if (!isVisibleOnPanel(c)) continue;
      if (c.snapFace !== face.name) continue;
      const uv = worldToUV(face, c.pos);
      const w = Number(c.display.width) || 0.5;
      const h = Number(c.display.height) || 0.3;
      result.push({ id, cu: uv.u, cv: uv.v, w, h });
    }
    return result;
  }

  // ドラッグ中矩形 (center u,v + w,h) を周囲矩形の辺にスナップ
  //   ・自身の辺 (left/right/top/bottom + center) が他矩形の辺に threshold 以内なら吸着
  //   ・u 軸と v 軸は独立に判定
  function applyEdgeSnap(face, dragU, dragV, dragW, dragH, others) {
    const T = EDGE_SNAP_THRESHOLD_M;
    const myHalfW = dragW / 2, myHalfH = dragH / 2;
    // 自身の候補 "辺の u 座標" リスト: [leftEdge, centerU, rightEdge]
    const myU = [dragU - myHalfW, dragU, dragU + myHalfW];
    const myV = [dragV - myHalfH, dragV, dragV + myHalfH];
    let bestDu = 0, bestDuAbs = T + 1;
    let bestDv = 0, bestDvAbs = T + 1;
    for (const o of others) {
      const oU = [o.cu - o.w / 2, o.cu, o.cu + o.w / 2];
      const oV = [o.cv - o.h / 2, o.cv, o.cv + o.h / 2];
      for (const mu of myU) {
        for (const ou of oU) {
          const d = ou - mu;
          if (Math.abs(d) < bestDuAbs) { bestDuAbs = Math.abs(d); bestDu = d; }
        }
      }
      for (const mv of myV) {
        for (const ov of oV) {
          const d = ov - mv;
          if (Math.abs(d) < bestDvAbs) { bestDvAbs = Math.abs(d); bestDv = d; }
        }
      }
    }
    // 共通視点 (viewerEye) を面へ投影した点に矩形中心をスナップ
    {
      const vuv = worldToUV(face, viewerEye);
      if (vuv.u >= face.uRange[0] - 0.01 && vuv.u <= face.uRange[1] + 0.01 &&
          vuv.v >= face.vRange[0] - 0.01 && vuv.v <= face.vRange[1] + 0.01) {
        const du = vuv.u - dragU;
        const dv = vuv.v - dragV;
        if (Math.abs(du) < bestDuAbs) { bestDuAbs = Math.abs(du); bestDu = du; }
        if (Math.abs(dv) < bestDvAbs) { bestDvAbs = Math.abs(dv); bestDv = dv; }
      }
    }
    return {
      u: dragU + (bestDuAbs <= T ? bestDu : 0),
      v: dragV + (bestDvAbs <= T ? bestDv : 0),
    };
  }

  function onSvgMouseMove(evt) {
    if (!dragState) return;
    const { px, py } = svgLocalPx(evt);
    const face = dragState.face;
    const uv0 = pxToUV(face, px, py);
    let targetU = uv0.u + dragState.grabOffset.du;
    let targetV = uv0.v + dragState.grabOffset.dv;
    // 他ディスプレイの辺にスナップ
    const c = clients.get(dragState.clientId);
    const w = c ? (Number(c.display.width)  || 0.5) : 0.5;
    const h = c ? (Number(c.display.height) || 0.3) : 0.3;
    const snapped = applyEdgeSnap(face, targetU, targetV, w, h, dragState.others);
    const clamped = clampUV(face, snapped.u, snapped.v);
    dragState.lastU = clamped.u;
    dragState.lastV = clamped.v;
    // 描画のみ更新 (サーバーへは mouseup 時のみ送信)
    //   クライアント pos は書き換えず、drag 専用のオーバーレイで描画
    render();
  }

  function onSvgMouseUp(evt) {
    if (!dragState) return;
    const face = dragState.face;
    const c = clients.get(dragState.clientId);
    if (c && dragState.lastU != null && dragState.lastV != null) {
      // 最終位置をクライアント pos に反映 + サーバーへ送信 (移動動作完了時のみ)
      //   UV は wall-box local → world 変換して c.pos (world 座標) に書き戻す
      const wPos = uvToWorld(face, dragState.lastU, dragState.lastV);
      c.pos.x = wPos.x; c.pos.y = wPos.y; c.pos.z = wPos.z;
      emitForce(dragState.clientId, face.name, dragState.lastU, dragState.lastV);
    }
    dragState = null;
    render();
  }

  function onSvgHover(evt) {
    if (dragState) return;
    const id = clientIdFromTarget(evt.target);
    if (id !== hoverClientId) {
      hoverClientId = id;
      render();
    }
  }

  function onSvgRightClick(evt) {
    const id = clientIdFromTarget(evt.target);
    if (!id) return;
    evt.preventDefault();
    showJumpMenu(evt.clientX, evt.clientY, id);
  }

  // 強制位置 emit — ドラッグ終了 (mouseup) または ジャンプタブ選択時のみ発火
  //   案 α: snap タグが OFF の対象クライアントには自動で snap + offaxis を ON にする
  //   (sphere モードで _sphWorldTick を停止させ、/snap 操作を反映可能にする)
  function emitForce(clientId, face, u, v) {
    if (!socket || !socket.connected) return;
    const c = clients.get(clientId);
    const hadSnap = !!(c && Array.isArray(c.customTags) && c.customTags.indexOf('snap') >= 0);
    if (!hadSnap) {
      // snap タグを強制 ON (サーバー経由で対象クライアントに通知)
      socket.emit('avatarTag', { targetId: clientId, tag: 'snap', on: true });
      // ローカル側も即時反映 (次 render で face 上にカードを出すため)
      if (c) {
        if (!Array.isArray(c.customTags)) c.customTags = [];
        if (c.customTags.indexOf('snap') < 0) c.customTags.push('snap');
        c.snapFace = face;
      }
      // offaxis への自動連動は対象クライアント側で avatarTag 受信時に実行される
      log('[snap-panel] auto-ON snap for target ' + clientId.slice(0, 6));
    }
    socket.emit('forceSnapPos', { targetId: clientId, face, u, v });
  }

  // ===== ジャンプタブ =====
  function showJumpMenu(clientX, clientY, targetId) {
    const menu = document.getElementById('jump-menu');
    menu.style.left = clientX + 'px';
    menu.style.top = clientY + 'px';
    menu.style.display = 'block';
    // 既存のアイテムを削除 (header を残す)
    while (menu.children.length > 1) menu.removeChild(menu.lastChild);
    for (const f of FACES) {
      const item = document.createElement('div');
      item.className = 'jm-item';
      item.textContent = `${f.label}  (${f.name})`;
      item.addEventListener('click', () => {
        hideJumpMenu();
        // 選択面の中心へジャンプ (u=0, v=中心)
        const uCenter = (f.uRange[0] + f.uRange[1]) / 2;
        const vCenter = (f.vRange[0] + f.vRange[1]) / 2;
        emitForce(targetId, f.name, uCenter, vCenter);
      });
      menu.appendChild(item);
    }
  }
  function hideJumpMenu() {
    const menu = document.getElementById('jump-menu');
    menu.style.display = 'none';
  }
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('jump-menu');
    if (menu.style.display === 'block' && !menu.contains(e.target)) hideJumpMenu();
  });

  // ===== socket 接続 =====
  function initSocket() {
    const cfg = window.APP_CONFIG || {};
    const base = cfg.socketUrl || undefined;
    socket = base ? io(base) : io();
    window.__i360Socket = socket;   // 情報空間360 タブからも利用

    socket.on('connect', () => {
      setStatus('接続済 (' + socket.id.slice(0, 6) + ')', '#4ade80');
      // snap パネルとして識別 (effectState 送信権限を取得)
      socket.emit('identify', { role: 'snap-panel' });
    });
    // 他クライアント/master が送った info360Config を受信 → UI の current 表示を同期
    socket.on('info360Config', (data) => {
      if (!data || typeof data !== 'object') return;
      const upd = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; const valEl = document.getElementById(id + '-val'); if (valEl) valEl.textContent = v; };
      if (typeof data.rate === 'number')    upd('i360-rate',  data.rate);
      if (typeof data.size === 'number')    upd('i360-size',  data.size);
      if (typeof data.speed === 'number')   upd('i360-speed', data.speed);
      if (typeof data.limit === 'number')   upd('i360-limit', data.limit);
      if (typeof data.life === 'number')    upd('i360-life',  data.life);
      if (typeof data.fade === 'number')    upd('i360-fade',  data.fade);
      if (typeof data.ratio === 'number')   upd('i360-ratio', data.ratio);
      if (typeof data.pattern === 'string') { const p = document.getElementById('i360-pattern'); if (p) p.value = data.pattern; }
      if (typeof data.idle === 'boolean')   { const i = document.getElementById('i360-idle'); if (i) i.checked = data.idle; }
    });
    socket.on('disconnect', () => {
      setStatus('切断', '#f87171');
    });
    socket.on('init', (data) => {
      selfId = data.id;
      const users = data.users || {};
      for (const id in users) {
        const u = users[id];
        const c = ensureClient(id);
        c.entryTag = u.entryTag || null;
        if (u.display) {
          c.display.width = u.display.width;
          c.display.height = u.display.height;
        }
        c.customTags = Array.isArray(u.customTags) ? u.customTags.slice() : [];
        c.snapFace = u.snapFace || null;
        c.pos = { x: u.x || 0, y: u.y || 0, z: u.z || 0 };
        c.color = u.color || '#22d3ee';
      }
      render();
    });
    socket.on('join', (u) => {
      if (!u || !u.id) return;
      const c = ensureClient(u.id);
      c.entryTag = u.entryTag || null;
      if (u.display) {
        c.display.width = u.display.width;
        c.display.height = u.display.height;
      }
      c.customTags = Array.isArray(u.customTags) ? u.customTags.slice() : [];
      c.snapFace = u.snapFace || null;
      c.pos = { x: u.x || 0, y: u.y || 0, z: u.z || 0 };
      c.color = u.color || '#22d3ee';
      render();
    });
    socket.on('leave', (data) => {
      if (!data || !data.id) return;
      clients.delete(data.id);
      render();
    });
    socket.on('pose', (p) => {
      if (!p || !p.id) return;
      const c = ensureClient(p.id);
      c.pos.x = p.x; c.pos.y = p.y; c.pos.z = p.z;
      if (p.entryTag) c.entryTag = p.entryTag;
      render();
    });
    socket.on('displayConfig', (data) => {
      if (!data || !data.id || !data.display) return;
      const c = ensureClient(data.id);
      c.display.width = data.display.width;
      c.display.height = data.display.height;
      render();
    });
    socket.on('avatarTag', (data) => {
      if (!data || !data.id) return;
      const c = ensureClient(data.id);
      c.customTags = Array.isArray(data.tags) ? data.tags.slice() : [];
      render();
    });
    socket.on('snapFace', (data) => {
      if (!data || !data.id) return;
      const c = ensureClient(data.id);
      c.snapFace = data.face || null;
      render();
    });
    socket.on('viewerEye', (data) => {
      if (!data) return;
      if (typeof data.x === 'number') viewerEye.x = data.x;
      if (typeof data.y === 'number') viewerEye.y = data.y;
      if (typeof data.z === 'number') viewerEye.z = data.z;
      render();
    });
    socket.on('effectState', (data) => {
      if (!data || typeof data.effect !== 'number') return;
      effectStates[data.effect] = !!data.on;
      renderEffectToggles();
    });
    // シーンモード受信 — ラジオ UI 同期 + 効果ボタンの表示切替
    socket.on('sceneMode', (data) => {
      const m = (typeof data === 'string') ? data : (data && data.mode);
      if (m !== 'sphere' && m !== 'plane') return;
      _currentSceneMode = m;
      const sphR = document.getElementById('sm-sphere');
      const plnR = document.getElementById('sm-plane');
      if (sphR) sphR.checked = (m === 'sphere');
      if (plnR) plnR.checked = (m === 'plane');
      renderEffectToggles();   // 該当モードのセクションのみ表示
    });
    // ラジオ選択イベント → サーバーに emit
    const sphR = document.getElementById('sm-sphere');
    const plnR = document.getElementById('sm-plane');
    if (sphR) sphR.addEventListener('change', () => { if (sphR.checked && socket && socket.connected) socket.emit('sceneMode', 'sphere'); });
    if (plnR) plnR.addEventListener('change', () => { if (plnR.checked && socket && socket.connected) socket.emit('sceneMode', 'plane'); });
  }

  // ===== 検証トグル =====
  //   ・renderEffectToggles で innerHTML を書き換えるとボタン DOM が差し変わるため、
  //     listener は子ボタンではなく親コンテナに 1 度だけ登録する (event delegation)。
  let _effectListenerAttached = false;
  let _currentSceneMode = 'sphere';
  function renderEffectToggles() {
    const list = document.getElementById('effect-list');
    if (!list) return;
    const renderGroup = (title, items, hidden) => {
      if (hidden) return '';   // 現在のモードに該当しないセクションは完全非表示
      const header = '<div style="color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:0.5px; margin:8px 0 4px 0;">' + title + '</div>';
      if (!items || items.length === 0) {
        return header + '<div style="color:var(--muted); font-size:11px; padding:4px 0;">(現時点なし)</div>';
      }
      return header + items.map((def) => {
        const on = !!effectStates[def.n];
        return `<button type="button" class="effect-btn ${on ? 'on' : 'off'}" data-effect="${def.n}">
          <span class="elab">${def.label}</span>
          <span class="eval">${on ? 'ON' : 'OFF'}</span>
        </button>`;
      }).join('');
    };
    const isSphere = (_currentSceneMode === 'sphere');
    // 球体モード時: 平面効果を非表示 / 平面モード時: 球体効果を非表示
    list.innerHTML = renderGroup('球体効果', EFFECT_DEFS.sphere, !isSphere)
                   + renderGroup('平面床効果', EFFECT_DEFS.plane, isSphere);
    if (!_effectListenerAttached) {
      list.addEventListener('click', (ev) => {
        // 子ボタンまで遡って data-effect を拾う (span クリック対応)
        const btn = ev.target && ev.target.closest ? ev.target.closest('.effect-btn') : null;
        if (!btn) return;
        const n = Number(btn.getAttribute('data-effect'));
        if (!n) return;
        const nextOn = !effectStates[n];
        log('effectState click → 効果' + n + ': ' + (nextOn ? 'ON' : 'OFF'));
        if (socket && socket.connected) {
          // 送信直前に identify を再送 (サーバーが role=snap-panel を認識していない場合の保険)
          socket.emit('identify', { role: 'snap-panel' });
          socket.emit('effectState', { effect: n, on: nextOn });
          // 楽観的更新 (サーバー broadcast 受信で確定上書き)
          effectStates[n] = nextOn;
          renderEffectToggles();
        } else {
          log('socket 未接続 - emit 不可');
        }
      });
      _effectListenerAttached = true;
    }
  }

  // ===== 情報空間360 (INFO360 タブ) バインド =====
  function _initInfo360Panel() {
    const cfg = { rate: 28, size: 150, speed: 100, limit: 500, life: 5, fade: 1, pattern: 'mix', idle: true, ratio: 70 };
    const sendCfg = () => {
      if (window.__i360Socket && window.__i360Socket.connected) {
        window.__i360Socket.emit('info360Config', cfg);
      }
    };
    const bind = (id, key, isNum) => {
      const el = document.getElementById(id);
      const valEl = document.getElementById(id + '-val');
      if (!el) return;
      el.addEventListener('input', () => {
        const v = isNum ? Number(el.value) : el.value;
        cfg[key] = v;
        if (valEl) valEl.textContent = el.value;
        sendCfg();
      });
    };
    bind('i360-rate',  'rate',  true);
    bind('i360-size',  'size',  true);
    bind('i360-speed', 'speed', true);
    bind('i360-limit', 'limit', true);
    bind('i360-life',  'life',  true);
    bind('i360-fade',  'fade',  true);
    bind('i360-ratio', 'ratio', true);
    const patternEl = document.getElementById('i360-pattern');
    if (patternEl) patternEl.addEventListener('change', () => { cfg.pattern = patternEl.value; sendCfg(); });
    const idleEl = document.getElementById('i360-idle');
    if (idleEl) idleEl.addEventListener('change', () => { cfg.idle = idleEl.checked; sendCfg(); });

    // JSON / LIVE INPUT
    const samples = [
      { platform: 'X', event: 'post_created', username: 'Spatial Observer', handle: '@observer', text: '仮想空間の新しい風景。', mediaType: 'image' },
      { platform: 'YouTube', event: 'comment_created', username: '@viewer', text: '色彩と空間の表現が好きです。', mediaType: 'none' },
      { platform: 'Instagram', event: 'post_created', username: 'color_archive', text: '今日の風景。', mediaType: 'video' },
    ];
    let sampleIdx = 0;
    const sampleFn = () => {
      const j = document.getElementById('i360-json');
      if (j) j.value = JSON.stringify(samples[sampleIdx++ % samples.length], null, 2);
    };
    sampleFn();
    const sampleBtn = document.getElementById('i360-sample');
    if (sampleBtn) sampleBtn.addEventListener('click', sampleFn);
    const statusEl = document.getElementById('i360-liveStatus');
    const setLiveStatus = (msg) => { if (statusEl) statusEl.textContent = msg; };
    const receiveBtn = document.getElementById('i360-receive');
    if (receiveBtn) receiveBtn.addEventListener('click', () => {
      try {
        const raw = document.getElementById('i360-json').value;
        const payload = JSON.parse(raw);
        // サーバー経由で全クライアントに配信
        if (window.__i360Socket && window.__i360Socket.connected) {
          window.__i360Socket.emit('siteAction', { action: 'info360-post', site: 'info360', payload: payload, t: Date.now() });
          setLiveStatus('siteAction info360-post sent');
        } else {
          setLiveStatus('socket not connected');
        }
      } catch (err) { setLiveStatus('JSON parse err: ' + err.message); }
    });
    // WebSocket UI
    let ws = null;
    const connectBtn = document.getElementById('i360-connect');
    if (connectBtn) connectBtn.addEventListener('click', () => {
      try {
        const url = new URL(document.getElementById('i360-wsurl').value);
        if (!['ws:', 'wss:'].includes(url.protocol)) throw Error('ws:// or wss:// required');
        if (ws) ws.close();
        const socket = new WebSocket(url);
        ws = socket;
        socket.onopen = () => { if (ws === socket) setLiveStatus('WebSocket connected'); };
        socket.onmessage = (e) => {
          if (ws !== socket) return;
          try {
            const payload = JSON.parse(typeof e.data === 'string' ? e.data : '');
            if (window.__i360Socket && window.__i360Socket.connected) {
              window.__i360Socket.emit('siteAction', { action: 'info360-post', site: 'info360', payload: payload, t: Date.now() });
            }
            setLiveStatus('Received via WS → broadcast');
          } catch (err) { setLiveStatus('WS msg err: ' + err.message); }
        };
        socket.onerror = () => { if (ws === socket) setLiveStatus('WebSocket error'); };
        socket.onclose = () => { if (ws === socket) setLiveStatus('WebSocket disconnected'); };
      } catch (err) { setLiveStatus(err.message); }
    });
    const disconnectBtn = document.getElementById('i360-disconnect');
    if (disconnectBtn) disconnectBtn.addEventListener('click', () => { if (ws) ws.close(); });
  }

  // ===== 初期化 =====
  function init() {
    renderFaceTabs();
    setupSvgInteraction();
    _setupSizeEditDelegation();
    render();
    renderEffectToggles();
    initSocket();
    _initInfo360Panel();
    _initStylePanel();
  }

  // ===== STYLE タブ バインド =====
  function _initStylePanel() {
    const cfg = { floorOpacity: 1.0, fixedCubePaused: false, sphRadius: 10, sphFov: 90, sphOverview: false, sphGrowth: 100, sphBranching: 55, sphPaintColorOverride: null, commentPopSound: false };
    const sendCfg = () => {
      if (window.__i360Socket && window.__i360Socket.connected) {
        window.__i360Socket.emit('styleConfig', cfg);
      }
    };
    const opEl = document.getElementById('style-floor-opacity');
    const opVal = document.getElementById('style-floor-opacity-val');
    if (opEl) {
      opEl.addEventListener('input', () => {
        const pct = Number(opEl.value);
        cfg.floorOpacity = pct / 100;
        if (opVal) opVal.textContent = String(pct);
        sendCfg();
      });
    }
    const pauseEl = document.getElementById('style-fixed-cube-paused');
    const pauseVal = document.getElementById('style-fixed-cube-paused-val');
    if (pauseEl) {
      pauseEl.addEventListener('change', () => {
        cfg.fixedCubePaused = pauseEl.checked;
        if (pauseVal) pauseVal.textContent = pauseEl.checked ? 'ON' : 'OFF';
        sendCfg();
      });
    }
    // 球体ワールド (効果18) スライダー + overview トグル
    const sphREl = document.getElementById('style-sph-radius');
    const sphRVal = document.getElementById('style-sph-radius-val');
    if (sphREl) {
      sphREl.addEventListener('input', () => {
        cfg.sphRadius = Number(sphREl.value);
        _snapSphRadius = cfg.sphRadius;   // 自身ドラッグでも snap panel の wall-box 変換に反映
        if (sphRVal) sphRVal.textContent = sphREl.value;
        sendCfg();
      });
    }
    const sphFEl = document.getElementById('style-sph-fov');
    const sphFVal = document.getElementById('style-sph-fov-val');
    if (sphFEl) {
      sphFEl.addEventListener('input', () => {
        cfg.sphFov = Number(sphFEl.value);
        if (sphFVal) sphFVal.textContent = sphFEl.value;
        sendCfg();
      });
    }
    const sphOEl = document.getElementById('style-sph-overview');
    const sphOVal = document.getElementById('style-sph-overview-val');
    if (sphOEl) {
      sphOEl.addEventListener('change', () => {
        cfg.sphOverview = sphOEl.checked;
        if (sphOVal) sphOVal.textContent = sphOEl.checked ? 'ON' : 'OFF';
        sendCfg();
      });
    }
    const sphGEl = document.getElementById('style-sph-growth');
    const sphGVal = document.getElementById('style-sph-growth-val');
    if (sphGEl) {
      sphGEl.addEventListener('input', () => {
        cfg.sphGrowth = Number(sphGEl.value);
        if (sphGVal) sphGVal.textContent = sphGEl.value;
        sendCfg();
      });
    }
    const sphBEl = document.getElementById('style-sph-branching');
    const sphBVal = document.getElementById('style-sph-branching-val');
    if (sphBEl) {
      sphBEl.addEventListener('input', () => {
        cfg.sphBranching = Number(sphBEl.value);
        if (sphBVal) sphBVal.textContent = sphBEl.value;
        sendCfg();
      });
    }
    // 球面侵食塗り: 共通色上書き (HTML color picker + リセットボタン)
    const sphPCEl = document.getElementById('style-sph-paint-color');
    const sphPCVal = document.getElementById('style-sph-paint-color-val');
    const sphPCReset = document.getElementById('style-sph-paint-color-reset');
    if (sphPCEl) {
      sphPCEl.addEventListener('input', () => {
        const hex = parseInt(sphPCEl.value.replace('#', ''), 16);
        if (!isFinite(hex)) return;
        cfg.sphPaintColorOverride = hex;
        if (sphPCVal) sphPCVal.textContent = sphPCEl.value.toUpperCase();
        sendCfg();
      });
    }
    if (sphPCReset) {
      sphPCReset.addEventListener('click', () => {
        cfg.sphPaintColorOverride = null;
        if (sphPCVal) sphPCVal.textContent = '既定 (videoId ハッシュ色)';
        sendCfg();
      });
    }
    // コメント Pop Sound トグル
    const popSndEl = document.getElementById('style-comment-pop-sound');
    const popSndVal = document.getElementById('style-comment-pop-sound-val');
    if (popSndEl) {
      popSndEl.addEventListener('change', () => {
        cfg.commentPopSound = popSndEl.checked;
        if (popSndVal) popSndVal.textContent = popSndEl.checked ? 'ON' : 'OFF';
        sendCfg();
      });
    }
    // ===== BGM 音量 =====
    const bgmVolEl = document.getElementById('style-bgm-volume');
    const bgmVolVal = document.getElementById('style-bgm-volume-val');
    if (bgmVolEl) {
      bgmVolEl.addEventListener('input', () => {
        if (bgmVolVal) bgmVolVal.textContent = bgmVolEl.value;
      });
      bgmVolEl.addEventListener('change', () => {
        cfg.bgmVolume = Number(bgmVolEl.value) / 100;
        sendCfg();
      });
    }

    // ===== DIM 効果 (全体照明低下 + TreeVoxel 明るさ保持) =====
    const dimEnEl = document.getElementById('style-sph-dim-enabled');
    const dimEnVal = document.getElementById('style-sph-dim-enabled-val');
    const dimLvEl = document.getElementById('style-sph-dim-level');
    const dimLvVal = document.getElementById('style-sph-dim-level-val');
    if (dimEnEl) {
      dimEnEl.addEventListener('change', () => {
        cfg.sphDimEnabled = dimEnEl.checked;
        if (dimEnVal) dimEnVal.textContent = dimEnEl.checked ? 'ON' : 'OFF';
        sendCfg();
      });
    }
    if (dimLvEl) {
      dimLvEl.addEventListener('input', () => {
        if (dimLvVal) dimLvVal.textContent = dimLvEl.value;
      });
      dimLvEl.addEventListener('change', () => {
        cfg.sphDimLevel = Number(dimLvEl.value) / 100;   // 0..1
        sendCfg();
      });
    }

    // ===== 案D: 色相/明度合成 BOOST 3 種 =====
    const boostDefs = [
      { id: 'style-ls-grass-boost',    key: 'landscapeGrassBoost', div: 100 },
      { id: 'style-ls-rock-boost',     key: 'landscapeRockBoost',  div: 100 },
      { id: 'style-tree-pulse-boost',  key: 'treePulseBoost',      div: 100 },
    ];
    for (const d of boostDefs) {
      const el = document.getElementById(d.id);
      const vEl = document.getElementById(d.id + '-val');
      if (!el) continue;
      el.addEventListener('input', () => {
        if (vEl) vEl.textContent = (Number(el.value) / d.div).toFixed(2);
      });
      el.addEventListener('change', () => {
        cfg[d.key] = Number(el.value) / d.div;
        sendCfg();
      });
    }

    // ===== LANDSCAPE セクション (球体モード地形) =====
    //   rock/grass/river %, river y0, river phi0 の 5 スライダー + preset/base ボタン
    //   release (change) 時のみ emit (input で頻発する操作を抑制、仕様 D=スライダー操作中更新頻度制限)
    const lsCfg = { rockPct: 20, grassPct: 35, riverPct: 10, riverY0: 0, riverPhi0: 0 };
    const lsEl = {
      rock:  document.getElementById('style-ls-rock'),
      grass: document.getElementById('style-ls-grass'),
      river: document.getElementById('style-ls-river'),
      y0:    document.getElementById('style-ls-y0'),
      phi0:  document.getElementById('style-ls-phi0'),
      rockV:  document.getElementById('style-ls-rock-val'),
      grassV: document.getElementById('style-ls-grass-val'),
      riverV: document.getElementById('style-ls-river-val'),
      y0V:    document.getElementById('style-ls-y0-val'),
      phi0V:  document.getElementById('style-ls-phi0-val'),
      remainder: document.getElementById('style-ls-remainder'),
      preset: document.getElementById('style-ls-preset'),
      base:   document.getElementById('style-ls-base'),
    };
    function _lsUpdateLabels() {
      if (lsEl.rockV)  lsEl.rockV.textContent  = String(lsCfg.rockPct);
      if (lsEl.grassV) lsEl.grassV.textContent = String(lsCfg.grassPct);
      if (lsEl.riverV) lsEl.riverV.textContent = String(lsCfg.riverPct);
      if (lsEl.y0V)    lsEl.y0V.textContent    = lsCfg.riverY0.toFixed(2);
      if (lsEl.phi0V)  lsEl.phi0V.textContent  = lsCfg.riverPhi0.toFixed(2);
      const rem = 100 - lsCfg.rockPct - lsCfg.grassPct - lsCfg.riverPct;
      if (lsEl.remainder) lsEl.remainder.textContent = '残り ' + rem + '%';
    }
    function _lsEmit() {
      if (!window.__i360Socket) return;
      window.__i360Socket.emit('landscapeConfig', {
        rockPct:   lsCfg.rockPct,
        grassPct:  lsCfg.grassPct,
        riverPct:  lsCfg.riverPct,
        riverY0:   lsCfg.riverY0,
        riverPhi0: lsCfg.riverPhi0,
      });
    }
    function _lsBindPct(el, key) {
      if (!el) return;
      el.addEventListener('input', () => {
        // ドラッグ中はラベルのみ即時更新、emit は change (release) まで保留
        let v = Number(el.value);
        // 排他的クリップ: 他 2 つの合計を越えないよう即時制限
        const other1 = (key === 'rockPct' ? lsCfg.grassPct : lsCfg.rockPct);
        const other2 = (key === 'riverPct' ? lsCfg.grassPct : lsCfg.riverPct);
        const maxAllow = 100 - other1 - other2;
        if (v > maxAllow) { v = maxAllow; el.value = String(v); }
        lsCfg[key] = v;
        _lsUpdateLabels();
      });
      el.addEventListener('change', _lsEmit);
    }
    _lsBindPct(lsEl.rock,  'rockPct');
    _lsBindPct(lsEl.grass, 'grassPct');
    _lsBindPct(lsEl.river, 'riverPct');
    function _lsBindFloat(el, key) {
      if (!el) return;
      el.addEventListener('input', () => {
        lsCfg[key] = Number(el.value);
        _lsUpdateLabels();
      });
      el.addEventListener('change', _lsEmit);
    }
    _lsBindFloat(lsEl.y0,   'riverY0');
    _lsBindFloat(lsEl.phi0, 'riverPhi0');
    if (lsEl.preset) lsEl.preset.addEventListener('click', () => {
      lsCfg.rockPct = 20; lsCfg.grassPct = 35; lsCfg.riverPct = 10;
      if (lsEl.rock)  lsEl.rock.value  = '20';
      if (lsEl.grass) lsEl.grass.value = '35';
      if (lsEl.river) lsEl.river.value = '10';
      _lsUpdateLabels(); _lsEmit();
    });
    if (lsEl.base) lsEl.base.addEventListener('click', () => {
      lsCfg.rockPct = 0; lsCfg.grassPct = 0; lsCfg.riverPct = 0;
      if (lsEl.rock)  lsEl.rock.value  = '0';
      if (lsEl.grass) lsEl.grass.value = '0';
      if (lsEl.river) lsEl.river.value = '0';
      _lsUpdateLabels(); _lsEmit();
    });
    // サーバーから landscapeConfig 受信 → UI を同期 (他クライアントの操作反映)
    if (window.__i360Socket) {
      window.__i360Socket.on('landscapeConfig', (data) => {
        if (!data || typeof data !== 'object') return;
        if (typeof data.rockPct   === 'number') { lsCfg.rockPct   = data.rockPct;   if (lsEl.rock)  lsEl.rock.value  = String(data.rockPct); }
        if (typeof data.grassPct  === 'number') { lsCfg.grassPct  = data.grassPct;  if (lsEl.grass) lsEl.grass.value = String(data.grassPct); }
        if (typeof data.riverPct  === 'number') { lsCfg.riverPct  = data.riverPct;  if (lsEl.river) lsEl.river.value = String(data.riverPct); }
        if (typeof data.riverY0   === 'number') { lsCfg.riverY0   = data.riverY0;   if (lsEl.y0)    lsEl.y0.value    = String(data.riverY0); }
        if (typeof data.riverPhi0 === 'number') { lsCfg.riverPhi0 = data.riverPhi0; if (lsEl.phi0)  lsEl.phi0.value  = String(data.riverPhi0); }
        _lsUpdateLabels();
      });
    }
    _lsUpdateLabels();

    // サーバーから styleConfig 受信 → UI を同期
    if (window.__i360Socket) {
      window.__i360Socket.on('styleConfig', (data) => {
        if (!data || typeof data !== 'object') return;
        if (typeof data.floorOpacity === 'number') {
          const pct = Math.round(data.floorOpacity * 100);
          cfg.floorOpacity = data.floorOpacity;
          if (opEl) opEl.value = String(pct);
          if (opVal) opVal.textContent = String(pct);
        }
        if (typeof data.fixedCubePaused === 'boolean') {
          cfg.fixedCubePaused = data.fixedCubePaused;
          if (pauseEl) pauseEl.checked = data.fixedCubePaused;
          if (pauseVal) pauseVal.textContent = data.fixedCubePaused ? 'ON' : 'OFF';
        }
        if (typeof data.sphRadius === 'number') {
          cfg.sphRadius = data.sphRadius;
          _snapSphRadius = data.sphRadius;   // snap panel の wall-box 変換に反映
          if (sphREl) sphREl.value = String(data.sphRadius);
          if (sphRVal) sphRVal.textContent = String(data.sphRadius);
        }
        if (typeof data.sphFov === 'number') {
          cfg.sphFov = data.sphFov;
          if (sphFEl) sphFEl.value = String(data.sphFov);
          if (sphFVal) sphFVal.textContent = String(data.sphFov);
        }
        if (typeof data.sphOverview === 'boolean') {
          cfg.sphOverview = data.sphOverview;
          if (sphOEl) sphOEl.checked = data.sphOverview;
          if (sphOVal) sphOVal.textContent = data.sphOverview ? 'ON' : 'OFF';
        }
        if (typeof data.sphGrowth === 'number') {
          cfg.sphGrowth = data.sphGrowth;
          if (sphGEl) sphGEl.value = String(data.sphGrowth);
          if (sphGVal) sphGVal.textContent = String(data.sphGrowth);
        }
        if (typeof data.sphBranching === 'number') {
          cfg.sphBranching = data.sphBranching;
          if (sphBEl) sphBEl.value = String(data.sphBranching);
          if (sphBVal) sphBVal.textContent = String(data.sphBranching);
        }
        if ('sphPaintColorOverride' in data) {
          cfg.sphPaintColorOverride = data.sphPaintColorOverride;
          if (data.sphPaintColorOverride === null || data.sphPaintColorOverride === undefined) {
            if (sphPCVal) sphPCVal.textContent = '既定 (videoId ハッシュ色)';
          } else if (typeof data.sphPaintColorOverride === 'number') {
            const hex = '#' + data.sphPaintColorOverride.toString(16).padStart(6, '0').toUpperCase();
            if (sphPCEl) sphPCEl.value = hex;
            if (sphPCVal) sphPCVal.textContent = hex;
          }
        }
        if (typeof data.commentPopSound === 'boolean') {
          cfg.commentPopSound = data.commentPopSound;
          if (popSndEl) popSndEl.checked = data.commentPopSound;
          if (popSndVal) popSndVal.textContent = data.commentPopSound ? 'ON' : 'OFF';
        }
        if (typeof data.sphDimEnabled === 'boolean') {
          cfg.sphDimEnabled = data.sphDimEnabled;
          if (dimEnEl) dimEnEl.checked = data.sphDimEnabled;
          if (dimEnVal) dimEnVal.textContent = data.sphDimEnabled ? 'ON' : 'OFF';
        }
        if (typeof data.bgmVolume === 'number') {
          cfg.bgmVolume = data.bgmVolume;
          const pct = Math.round(data.bgmVolume * 100);
          if (bgmVolEl) bgmVolEl.value = String(pct);
          if (bgmVolVal) bgmVolVal.textContent = String(pct);
        }
        if (typeof data.sphDimLevel === 'number') {
          cfg.sphDimLevel = data.sphDimLevel;
          const pct = Math.round(data.sphDimLevel * 100);
          if (dimLvEl) dimLvEl.value = String(pct);
          if (dimLvVal) dimLvVal.textContent = String(pct);
        }
        // 案D: 色相/明度合成 BOOST 3 種
        for (const d of boostDefs) {
          if (typeof data[d.key] !== 'number') continue;
          cfg[d.key] = data[d.key];
          const el = document.getElementById(d.id);
          const vEl = document.getElementById(d.id + '-val');
          const raw = Math.round(data[d.key] * d.div);
          if (el) el.value = String(raw);
          if (vEl) vEl.textContent = (data[d.key]).toFixed(2);
        }
      });
    }
  }

  window.__panelInit = init;
})();
