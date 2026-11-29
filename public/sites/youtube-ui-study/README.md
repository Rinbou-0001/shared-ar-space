# YouTube UI Study — Expanded v3
index.html をブラウザで開いてください。HTML/CSS/JS 分離、外部API不要。
11ページ、専用Shortsリール、チャンネル7タブ、概要展開、チャプター、模擬プレイヤー、コメント、登録、保存、再生リスト、履歴、検索。
動画は実映像ではなく時間進行を模擬した教材です。データは架空です。実際のYouTube内部アーキテクチャを再現するものではありません。
Shorts: 上下キー、ホイール、タッチ、矢印で切替。状態はlocalStorageに保存。

## Expanded v4
- Shorts navigation opens the feed directly; the home shelf and separate list remain available.
- Heart feedback, clear screen, simulated mute and speed controls, comment sheet, responsive bottom navigation.
- Existing 11 page types retained; mobile layout targeted at widths <=760px, compact sidebar at 761–1100px.
- Reference: https://support.google.com/youtube/answer/12319243 and https://support.google.com/youtube/thread/445002770
- Browser testing blocked by environment policy (file and localhost). Syntax and ZIP integrity checked; not a pixel-accurate comparison with a logged-in YouTube session. Media and mute are simulated.
