PokéTrade Board — Cloudflare Worker セットアップ手順（任意機能）

※初回設定（コードの貼り付け）は PC ブラウザからの作業を推奨します。
  設定完了後、発行された URL と合言葉をスマホの PokéTrade に入力すれば、普段の運用はスマホだけで完結します。

【共有画像の保持期間と自動削除】
- 画面の「共有QRを表示」（声掛け用）：24時間（86,400秒）で自動削除
- 印刷／画像出力（ボード）のQR：14日間（1,209,600秒）保持（再出力時も古いボードは削除せず本来の期限まで保持。変更なし＆残り7日以上なら再利用）
- 期限切れや削除後も、QRコード内のリスト本体（ポケモン名・条件・メモ）はそのまま利用できます（画像のみ公式画像へフォールバック）。

【セットアップ手順】
1. Cloudflare (https://dash.cloudflare.com/) にログインします。
2. 左メニュー Build > Storage & databases > Workers KV を開き、
   Namespace（例: POKETRADE_MEDIA）を作成します。
3. 左メニュー Build > Compute > Workers & Pages を開き、
   「+ Create application」→「Start with Hello World!」を選択して Worker（例: poketrade-media）を作成します。
4. Worker の「Edit code」画面を開き、最初から入っている Hello World のコードを
   **すべて消してから**、同フォルダの worker.js を丸ごと貼り付けて「Deploy」します。
5. Worker の Settings > Bindings >「+ Add binding」→「Add a KV namespace binding」を開き、
   - Variable name: MEDIA_KV
   - KV namespace (Production / Previews): POKETRADE_MEDIA
   を設定して「Add Binding」をクリックします。
6. Worker の Settings > Variables and Secrets >「Add environment variable」を開き、
   - Select environment: Production にチェック
   - Key: UPLOAD_KEY
   - Value: 任意の合言葉（例: ランダムな英数字）
   - 右側の「Secret」チェックボックスを ON
   にして「Add 1 variable and deploy」をクリックします。
7. PokéTrade Board の「設定」タブ >「画像共有（Cloudflare Worker・任意）」を開き、
   Worker URL（https://poketrade-media.〇〇.workers.dev）と合言葉を入力して保存します。

【プライバシー配慮（URLに本名等を含めない運用）】
カスタム画像を共有する際、QRコードには短縮された Worker URL が含まれます（合言葉は含まれません）。
*.workers.dev のサブドメインに本名や個人に紐づく文字列が入っている場合は、以下のいずれかをおすすめします。
- 方法1（無料・推奨）：Build > Compute > Workers & Pages > 画面右（スマホは下部）の
  Account details > Subdomain 横の「Change」から、無関係なサブドメイン名へ変更する。
- 方法2（独自ドメインをお持ちの場合）：Worker の Settings > Domains & Routes > + Add > Custom Domain から
  専用サブドメインを割り当てる。

【JSONバックアップについて】
セキュリティ保護のため、JSONバックアップ書き出しには合言葉（APIキー）は含まれません。
別端末へ復元した場合は、設定画面から合言葉を再入力してください。

7. PokéTrade の「設定」タブ →「☁️ 外部通信（Cloudflare連携）」を開き、
   - Worker URL：デプロイ後に発行された URL（例: https://poketrade-media.xxxx.workers.dev）
   - 合言葉（APIキー）：手順 6 で設定した UPLOAD_KEY の値
   を入力します。
8. 「🔌 接続テスト」を押し、「✅ 接続OK（受信箱・画像同期に対応）」と表示されることを確認します。
9. 「保存」を押し、「☁️ 外部通信を使う（受信箱・画像同期／OFFでオフラインQR）」を ON にすれば設定完了です。
   ※OFF にすればいつでも設定を残したまま完全オフラインQRモードへ戻せます。

--------------------------------------------------------------------------
v1.4.0 One-Way QR + Host Inbox Relay
--------------------------------------------------------------------------
The same Worker + MEDIA_KV + UPLOAD_KEY also powers the Host Inbox:
  - POST /inbox/create      (Host, X-API-Key) -> creates 24h inbox + writeToken
  - POST /inbox/:id/submit  (Guest, writeToken from Host QR) -> appends PTB1 payload
  - GET  /inbox/:id         (Host, X-API-Key) -> fetches received requests
No KV list/delete operations are used; all inbox keys auto-expire via TTL.
