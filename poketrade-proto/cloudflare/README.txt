PokéTrade Board — Cloudflare Worker セットアップ手順（任意機能）

1. Cloudflare (https://dash.cloudflare.com/) にログインし、Storage & Databases > KV から
   Namespace（例: POKETRADE_MEDIA）を作成します。
2. Compute (Workers) > Workers & Pages から新しい Worker（例: poketrade-media）を作成します。
3. Worker の Settings > Bindings で KV namespace を追加します：
   - Variable name: MEDIA_KV
   - KV namespace: POKETRADE_MEDIA
4. Worker の Settings > Variables and Secrets で Secret を追加します：
   - Variable name: UPLOAD_KEY
   - Value: 任意の合言葉（例: ランダムな英数字16〜32文字）
5. Worker の Edit code 画面に同フォルダの worker.js を丸ごと貼り付けて Deploy します。
6. PokéTrade Board の「設定」タブ >「画像共有（Cloudflare Worker）」に、
   Worker の URL（https://poketrade-media.〇〇.workers.dev）と合言葉を入力して保存します。
