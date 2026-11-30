# X UI Study — Detailed
index.html を開いてください。元のサンプル投稿とCSSを継承し、ハッシュルーターに変更しました。
20機能領域：ホーム、ポスト、Explore、トレンド、検索、通知、DM、プロフィール、フォロー関係、ブックマーク、リスト、コミュニティ、スペース、メディア、動画、作成、Grok、Premium、設定、認証。
各タブと詳細ルートを実装。localStorageによるローカル状態管理。外部APIなし。
画像・動画・音声・認証・AI・課金は模擬です。フォロワー・コミュニティメンバーは簡易サンプル、通知は自分の返信の記録です。予約投稿は日時による表示フィルタでありバックグラウンド送信ではありません。ブラウザ操作テスト未実施。

## v2 UI refinement
SatoruTanaka は架空の教材用アカウント。旧アカウントのデータを移行する処理を追加。
リンク下線の常時表示、マウスクリック後の不要なフォーカス表示を修正。キーボードフォーカスと通常の文字選択は保持。
公式資料: https://help.x.com/en/using-x/x-timeline
https://help.x.com/en/managing-your-account/how-to-customize-your-profile
https://help.x.com/en/using-x/view-all-x-pictures
公開資料を参考にしたUI調整であり、ログイン済みXとの全画面実機比較は未実施。

## v3 mobile navigation
Mobile home uses an account icon and X mark instead of a back title. Account drawer links to bookmarks, profile, lists and settings; bottom navigation and floating compose are separate from desktop. Existing localStorage data retained. Official references: https://help.x.com/en/using-x/bookmarks and https://help.x.com/en/managing-your-account/managing-multiple-x-accounts . Layout is an approximation, not a pixel comparison. Chromium file navigation blocked by administrator; runtime checks not completed.

## v4
Desktop layout refined from screenshot geometry only; no screenshot content or identities copied. News and promotion are fictional. Calls and creator tools link to existing simulated screens; no real calls. Browser visual verification not performed.
