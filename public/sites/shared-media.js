/* shared-media.js
 * /youtube と /x で共通利用する procedural なサムネ生成ライブラリ。
 *   ・YouTube v4 の gradient スタイル (linear-gradient(135deg, color, #202b39)) を踏襲
 *   ・画像ファイルは使用しない。すべて CSS gradient + テキストで表現
 *   ・/x 側は post.id や post.topic から決定的に色を選択 (リロードしてもブレない)
 *   ・/youtube 側 (thumb()) は現状のまま。将来統一する場合は renderThumb({style:'yt'}) 経由で使用可
 */
(function (global) {
  'use strict';

  /* YouTube v4 videos[].color に合わせたパレット (12 色) */
  var PALETTE = [
    '#6c8ba4', '#385c73', '#d0a36e', '#775f91',
    '#537b75', '#a46d65', '#77705c', '#8d9caa',
    '#5c7598', '#b27d62', '#a75d76', '#667e9c'
  ];

  /* トピック → category ラベル対応表 (/x 側 topic を /youtube 風 category に寄せる) */
  var TOPIC_TO_CATEGORY = {
    'デザイン':         { cat: 'Design',     color: '#6c8ba4' },
    'プログラミング':   { cat: 'Code',       color: '#385c73' },
    'Three.js':         { cat: 'Three.js',   color: '#385c73' },
    'ゲーム':           { cat: 'Game',       color: '#775f91' },
    'アート':           { cat: 'Art',        color: '#a46d65' },
    '音楽':             { cat: 'Music',      color: '#a75d76' },
    '写真':             { cat: 'Photo',      color: '#8d9caa' },
    'ライフスタイル':   { cat: 'Lifestyle',  color: '#b27d62' },
    'ビジネス':         { cat: 'Business',   color: '#667e9c' },
    'テクノロジー':     { cat: 'Tech',       color: '#537b75' },
    'ニュース':         { cat: 'News',       color: '#d0a36e' },
    '教育':             { cat: 'Edu',        color: '#77705c' },
    '旅行':             { cat: 'Travel',     color: '#5c7598' },
    '食べ物':           { cat: 'Food',       color: '#b27d62' },
    'スポーツ':         { cat: 'Sports',     color: '#77705c' },
    'サイエンス':       { cat: 'Science',    color: '#385c73' }
  };

  /* 32bit 文字列ハッシュ (deterministic) */
  function _hash(s) {
    s = String(s || '');
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  /* HTML エスケープ (最小) */
  function _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* サムネ 1 枚を描画
   *   opts: { topic, id, isVideo, href, className, duration }
   *     topic    — 表示する分類ラベル (例: 'デザイン')
   *     id       — 決定的色選択に使うキー (省略時は topic + Math.random)
   *     isVideo  — true なら ▶ アイコン + duration 表示
   *     href     — リンク先 (省略時は <div>)
   *     className — 追加 class (省略時は 'sample-media')
   *     duration — 'MM:SS' 等 (省略時 isVideo=true なら '00:30')
   */
  function renderThumb(opts) {
    opts = opts || {};
    var topic = opts.topic || 'Sample';
    var id = opts.id || topic;
    var isVideo = !!opts.isVideo;
    var cls = (opts.className || 'sample-media') + (isVideo ? ' video' : '');
    var h = _hash(id);
    var map = TOPIC_TO_CATEGORY[topic];
    var color = (map && map.color) || PALETTE[h % PALETTE.length];
    var catLabel = (map && map.cat) || topic;
    var duration = opts.duration || (isVideo ? _fakeDuration(h) : null);
    var icon = isVideo ? '▶' : '◈';
    var tag = opts.href ? 'a' : 'div';
    var attrs = opts.href ? ' href="' + _esc(opts.href) + '"' : '';
    var style = 'background:linear-gradient(135deg,' + color + ',#202b39);color:#fff;';
    var inner =
      '<span style="position:absolute;top:8px;left:10px;font-size:11px;background:rgba(0,0,0,.35);padding:2px 6px;border-radius:3px;">' + _esc(catLabel) + '</span>' +
      '<span style="font-size:48px;line-height:1;">' + icon + '</span>' +
      (duration ? '<b style="position:absolute;bottom:8px;right:10px;font-size:11px;background:rgba(0,0,0,.65);padding:2px 6px;border-radius:3px;font-weight:600;">' + _esc(duration) + '</b>' : '') +
      '<small style="position:absolute;bottom:8px;left:10px;font-size:10px;color:rgba(255,255,255,.75);max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + _esc(topic) + ' / サンプルメディア</small>';
    return '<' + tag + ' class="' + _esc(cls) + '"' + attrs + ' style="' + style + 'position:relative;display:grid;place-content:center;text-align:center;aspect-ratio:16/9;border-radius:16px;margin:12px 0;overflow:hidden;">' + inner + '</' + tag + '>';
  }

  /* 動画の fake duration (00:15 〜 24:59 の範囲で決定的) */
  function _fakeDuration(h) {
    var sec = h % 1500; // 0..1499
    var mm = Math.floor(sec / 60);
    var ss = sec % 60;
    return (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
  }

  /* 外部公開 */
  global.SharedMedia = {
    renderThumb: renderThumb,
    palette: PALETTE,
    _hash: _hash
  };

})(typeof window !== 'undefined' ? window : globalThis);
