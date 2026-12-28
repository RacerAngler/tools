PokéTrade Board — Cloudflare Worker セットアップ手順（任意機能）

※一般ユーザー向けには、アプリ内の専用ページ（./setup.html）から
  GitHub 不要・Cloudflare 単独（STEP 1〜5）で設定できます。
※初回設定で Hello World コードを削除する操作は、スマホだと負担がかかるため
  画面の広い端末（PC など）からの作業も推奨します。設定完了後はスマホだけで完結します。

【共有画像の保持期間と自動削除】
- 画面の「QR声掛け」：設定タブの「外部通信」内で選択可能（6時間 / 24時間 / 3日 / 7日、既定：24時間）
- 印刷／画像出力（ボード）のQR：出力画面で毎回選択可能（6時間 / 1日 / 3日 / 7日 / 14日 / 30日、既定：7日間。再出力時も古いボードは削除せず本来の期限まで保持。同じ期限・変更なしで十分残っている場合は再利用）
- 期限切れや削除後も、QRコード内のリスト本体（ポケモン名・条件・メモ）はそのまま利用できます（画像のみ公式画像へフォールバック）。

【セットアップ手順（Cloudflare 単独・STEP 1〜5）】
- STEP 1（KV 作成）:
  Cloudflare (https://dash.cloudflare.com/) にログインし、Workers KV を開いて
  「Create a KV namespace」から `POKETRADE_BOX` を作成します。
  ※作成直後の画面右上にある「Connect」は押さず次へ進みます。
- STEP 2（サブドメイン設定・任意）:
  左上の ≡ > Compute > Workers & Pages を開き、URL にアカウント名を含めたくない場合は
  「Your subdomain」から変更します（新規作成なら Confirm update はそのまま Update）。
- STEP 3（プログラム入れ替え）:
  「Create application」→「Deploy Hello World」→「Deploy」で Worker を作成し、
  Overview のタブ右端「…」→「Edit code」から `worker.js` を開きます。
  見本コードを消して同フォルダの `worker-user.js`（一般ユーザー向け軽量版）を貼り付け、
  Preview 更新（↻）で `PokéTrade User Worker (バージョン番号) OK` を確認後、右上の「Deploy」で
  反映し、左上の `<`（Worker名）で Overview へ戻ります。
  （※貼り付けが途中で切れて Preview で OK が出ずエラーになった場合は、左上の `<` で戻り変更を
    Dismiss（破棄）してから Edit code を開き直してください。運用中 Worker の更新後に
    不具合が出た場合は、Deployments タブ → 前のバージョンの「…」→ Rollback で元に戻せます。
    KV 内のデータは消えません）
  （※管理機能や共有カタログ配信まで含める場合は `worker.js` を使用します）
- STEP 4（合言葉生成・Secret / Binding 設定・URL 取得）:
  Overview のタブ右端「Settings」を開きます（狭い画面ではタブを横スクロール）。
  1. Runtime variables and secrets >「+ Add variable」:
     - Key: `UPLOAD_KEY`
     - Value: 任意の合言葉（./setup.html の「🎲 生成」推奨。後から確認不可のため控え必須）
     - 右端の「Secret」チェックを ON にして「Add 1 variable and deploy」
  2. Bindings >「+ Add binding」→ 左メニューから `KV namespace` を選択:
     - Variable name: `MEDIA_KV`
     - PRODUCTION の KV namespace: `POKETRADE_BOX`
     - PREVIEWS の `Use production value` はチェック維持で「Add Binding」
     ※黄色い `Update your Wrangler configuration...` 枠は無視（×）して問題ありません。
  3. （任意）Worker 名を変えたい場合は Settings 下部の General > Name を変更し、
     下部 Unsaved changes バーの「Deploy」を押します。
  4. Overview へ戻り、上部リンク（`〇〇.<サブドメイン>.workers.dev`）をタップして
     `PokéTrade User Worker (バージョン番号) OK` を確認し、アドレスバーから `https://` 付き URL をコピーします。
- STEP 5（接続テスト・保存）:
  ./setup.html の STEP 5（またはアプリ内「設定」タブ）に Worker URL と UPLOAD_KEY を入力し、
  「🔌 自動接続テストを実行」で 1/2・2/2 ともに OK を確認して保存します。
  ※「外部通信」を OFF にすればいつでも設定を残したまま完全オフラインQRモードへ戻せます。

【JSONバックアップについて】
セキュリティ保護のため、JSONバックアップ書き出しには合言葉（APIキー）は含まれません。
別端末へ復元した場合は、設定画面から合言葉を再入力してください。

--------------------------------------------------------------------------
v1.4.0 One-Way QR + Host Inbox Relay
--------------------------------------------------------------------------
The same Worker + MEDIA_KV + UPLOAD_KEY also powers the Host Inbox:
  - POST /inbox/create      (Host, X-API-Key) -> creates 24h inbox + writeToken
  - POST /inbox/:id/submit  (Guest, writeToken from Host QR) -> appends PTB1 payload
  - GET  /inbox/:id         (Host, X-API-Key) -> fetches received requests
No KV list/delete operations are used; all inbox keys auto-expire via TTL.
--------------------------------------------------------------------------
v1.5.0 Read-Only Shared Asset Catalog + Smartphone Admin API

【バインディングとシークレット（試験運用 → 本番分離）】
1. 試験運用（現在の Worker に同居）:
   - 追加 KV バインディングなしでも動作します（既存の MEDIA_KV に cat_ プレフィックスで分離保存）。
   - Settings > Variables and Secrets で新しい Secret:
       Key: ADMIN_KEY  /  Value: 任意の管理者合言葉（UPLOAD_KEY とは別の強固な文字列）
     を追加して Deploy してください。
   - 任意（キーローテーション時）:
       Key: CATALOG_KEYS  /  Value: v1:ptb_cat_pub_v1_9k4m2x8p1q（カンマ区切りで v2:... を併記可能）

2. 将来の独立 RO Worker 分離時:
   - 新しい KV Namespace（例: POKETRADE_CATALOG）と専用 Worker を作成し、
     Variable name: CATALOG_KV にバインド、同じ worker.js と ADMIN_KEY を設定。
   - スマホ管理ツール（ro-catalog-admin）の「バックアップ書き出し」→ 新 Worker へ「復元・移行」を実行。
   - PokéTrade Board の設定タブで「テスト・リハーサル機能」を ON にし、「衣装・背景カタログを使う（オンライン）」の下に表示される「画像カタログの接続先URL」に新 URL を入力するだけで切り替え完了（通常時は非表示。設定済みの値がある場合はテストOFFでも表示）。

【セキュリティ設計】
- /catalog および /catalog/ 直下の一覧取得エンドポイントは存在せず、すべて 404 を返します。
- 公開エンドポイントは GET /catalog/manifest と GET /catalog/asset/:assetKey のみ。
- X-Catalog-Key（バージョン付き v1）検証 + IP単位レート制限（404連発時は厳格に 429）。
- アセットキーには 10桁英数字ランダムサフィックス（[a-z0-9]{10}）を自動付与します。
- /media/:id からは cat_ / ibx_ プレフィックスのキーを直接参照できないよう遮断済みです。

【v1.5.0-proto.2 セキュリティ・性能強化】
- 管理API（/catalog/admin/*）にも IP単位レート制限（120 req/min）と認証失敗401ロック（5回/分で429）を追加。
- 個人リレーAPI（UPLOAD_KEY）にも 401失敗ロック（5回/分で429）を追加。
- 公開カタログの正規ヒット上限を 300 req/min に引き上げつつ、404/403ミス上限は 15回/分 のまま厳格維持。
- バッチ取得エンドポイント（公開 POST /catalog/assets・管理 POST /catalog/admin/assets、最大30キー/回）を追加。

【v1.5.0-proto.4 変更点】
- 衣装アイテム（kind="costume"）において、通常画像が未入手でも色違い画像のみ（shinyThumbKey / shinyStdKey）での先行登録・インポートに対応。

【v1.5.0-proto.6 変更点】
- チャンク一括登録API（POST /catalog/admin/upsert-batch、最大12件・KV書込36回/チャンクまで）を追加。
- 1チャンクごとに cat_manifest_v1 の更新を1回へ集約し、100件以上の大量投入時のKV書込回数を大幅に削減しつつ、Workers 無料枠サブリクエスト上限（50回）内に安全に収まるよう制御。

【v1.5.0-proto.9 変更点（Cloudflare KV 残量問い合わせ API）】
- 管理APIに GET /catalog/admin/quota（X-Admin-Key 必須）を追加。
- Cloudflare GraphQL Analytics API（kvOperationsAdaptiveGroups / kvStorageAdaptiveGroups）から当日（UTC 0:00〜現在）の KV Read / Write / Delete / List 回数およびストレージ容量を取得し、無料枠残量を返します（この問い合わせ自体は KV を消費しません）。
- 有効化するには Worker の Settings > Variables and Secrets に以下を追加して Deploy してください：
  1. Variable: CF_ACCOUNT_ID
     Value: Cloudflare ダッシュボードのアカウントID（32文字の英数字）
  2. Secret:   CF_API_TOKEN
     Value: Cloudflare マイプロフィール > API Tokens > Create Custom Token で
            権限を「Account → Account Analytics → Read」のみに絞って発行したトークン
  3. (任意) Variable: CF_KV_NAMESPACE_ID
     Value: 特定KVのみの集計に絞りたい場合のみ設定（未設定＝無料枠上限と一致するアカウント全体合算）
- 未設定のままでもエラーにはならず、管理UI側に設定ガイドが表示されます。

【v1.5.0-proto.10 変更点（Worker インスタンス内メモリキャッシュによる KV Read 削減）】
- Worker Isolate 内のメモリキャッシュを追加し、同一インスタンスへの連続アクセス時の KV Read 消費を削減します。
  ・manifest キャッシュ：5分間保持（ETag 304 応答も KV Read 0 で返却。手動更新の ?_t= 付きリクエスト時はキャッシュをバイパスして最新を取得）。
  ・サムネイル（_t / _t_sh）キャッシュ：最大160件・30分間保持（120KB以下の軽量サムネのみ対象。標準画像 _s は対象外として Workers 128MB メモリ上限を安全に維持）。
- 管理API（upsert / upsert-batch / DELETE / import-bundle）での書込時は、該当インスタンスのキャッシュを即時更新・無効化します。

【v1.5.0-proto.11 変更点（サムネイルパック配信＋メモリキャッシュ枠拡大）】
- Isolate メモリキャッシュのサムネ保持上限を 160件 → 400件 へ拡大し、さらにサムネパック用メモリキャッシュ（最大20パック・30分）を追加。
- 固定バケット型サムネイルパック（1パック最大36件・背景 bg / 衣装通常 cn / 衣装色違い cs を分離）を導入：
  ・公開API：GET /catalog/tpack/:packKey（X-Catalog-Key 認証＋レート制限保護、最大36枚のサムネを1 KV Readで一括返却）
  ・管理API：GET /catalog/admin/tpack/:packKey および POST /catalog/admin/rebuild-thumb-packs（plan → build → commit の3段階分割で50サブリクエスト制限を回避）
- 新規登録・編集・ZIP一括・削除時は該当バケットのみを差分更新（古い順の固定バケットのため、新着追加で既存バケットがズレず最新パック1つのみの更新で完結）。
- 従来の個別キー（/catalog/asset/:key・/catalog/assets）も維持しているため、既存QR・旧バージョンとも後方互換です。

【v1.5.0-proto.12 変更点（キャッシュ整合性強化・冪等opId重複防止・版表記同期）】
- 未保存 manifest 漏洩防止：管理系ロード（useCache: false）ではメモリキャッシュへ書き込まないよう完全分離し、公開ロード・保存時はディープクローンをキャッシュ格納するよう修正。
- 競合再キャッシュ防止：kvMode ごとの世代カウンタ（memCacheEpoch）を導入し、kv.get() 実行中に管理系の書込・削除が割り込んだ場合は古い manifest や削除済みサムネをメモリへ再キャッシュしないようガード。
- ZIP一括投入の冪等ガード：POST /catalog/admin/upsert-batch でクライアント生成の opId を受け付け、既存アイテムと一致する場合は重複登録・KV再書込を行わず duplicateSkipped として安全に成功返却（公開 manifest からは内部用 lastOpId を除外）。
- ルート応答文字列を WORKER_VERSION 定数（PokéTrade Worker v1.5.0-proto.12 OK）へ統一。

【v1.5.0-proto.13 変更点（パック更新の整合性・非破壊再構築・チャンク移行）】
- パック差分パッチ（applyThumbPackPatches）の既存パック読込を useCache:false へ修正し、別 Isolate の更新消失や削除済みサムネ復活を防止。
- 単体登録・編集・ZIP一括・削除でのパック書込失敗を握り潰さないよう修正（削除・差し替えを伴う失敗時は 500 応答や該当パック切り離しで削除済みサムネの公開残存を防止、応答に packSyncOk / packWarnings を明示）。4パック超の追加スキップでも未編集兄弟の tpId 剥離や v=0 ゴーストパック残存を解消。
- rebuild-thumb-packs を非破壊化：plan で毎回新規キー＋baseManifestVersion を発行し、build・commit 双方で版一致を検証（競合時は 409 Conflict＋未採用キー掃除で稼働中パックを無傷維持）。旧パック掃除用の cleanup ステップを追加。
- upsert-batch で opId に加えて opRev に対応（未編集再送は duplicateSkipped、キュー修正後再送は既存アイテムの上書き更新）。公開 manifest から lastOpId / lastOpRev を除外。
- export-bundle / import-bundle にチャンク分割モードを追加して 50 サブリクエスト制限を回避し、import-bundle（replace 含む）時に旧 thumbPacks を確実に削除して孤児化を防止。

【v1.5.0-proto.14 変更点（部分成功ロールバック・書込例外ガード・再構築/移行検証強化）】
- パック差分更新の部分成功ロールバック（rollbackThumbPackPatches）を実装：複数パック更新（通常＋色違い等）で片方成功・片方失敗した場合、成功側のパックも更新前の内容へ自動復元してから 500 を返却し、公開パックと manifest の食い違いを防止。
- 全書込ルート（単体 upsert / upsert-batch / DELETE / rebuild commit / import-bundle commit）で saveManifest() を try/catch で保護し、失敗時は構造化 JSON 500（code: 'manifest_save_failed'）を返すと同時にパックや新規アセットをロールバック。
- rebuild-thumb-packs をさらに厳格化：build 時に現行ライブパックキーおよび既存 KV キーとの衝突（409）を拒否し、commit 時に全パックの KV 実在・アセット件数一致を検証。commit / cleanup での削除失敗も残件リストへ戻して再試行可能に改善。
- import-bundle commit で有効件数0件または不正アイテム混入時は manifest 保存・旧パック削除前に 400 で安全中断。
- 読取側 Isolate メモリキャッシュのサムネ・パック TTL を 30分 → 3分（HTTP Cache-Control 120秒）へ短縮し、別 Isolate での削除済みサムネ残存時間を最小化。

【v1.5.0-proto.15 変更点（レガシー全件インポート遮断・ロールバック完全報告・再構築/移行厳格検証・キャッシュ短縮）】
- legacy full import（POST /catalog/admin/import-bundle の step 省略 / step='full'）を廃止し、400（code: 'legacy_full_import_disabled'）で明示拒否するよう変更（replace＋全件不正によるカタログ空化リスクを完全に遮断）。
- ロールバックおよび孤児掃除の削除失敗を全経路で追跡・報告するよう強化：
  ・rollbackThumbPackPatches で新規パック削除失敗を握り潰さず rollbackErrors / remainingOrphanPackKeys として返却。
  ・単体 upsert / upsert-batch / DELETE / import-bundle chunk のアセット削除をサブクエリ上限（46回）内の予算管理＋追跡付き（deleteAssetKeysTracked）へ統一し、upsert-batch の saveManifest 失敗時にも rollbackErrors・remainingOrphanPackKeys・remainingOrphanAssetKeys を構造化返却（先頭20件打ち切り・無報告を解消）。
  ・孤児アセットを安全に追掃除する POST /catalog/admin/cleanup-assets（現行マニフェスト参照中キーは絶対に削除しない保護付き）を新設。
- rebuild-thumb-packs を厳格検証化：
  ・build 時に指定アセットキーが現行 manifest の該当カテゴリ（bg/cn/cs）に実在するか検証し、packKey プレフィックス一致も確認。
  ・commit 時に現行 manifest から期待サムネ集合をサーバー側で再計算し、サムネ存在時の空コミット（400 empty_rebuild_commit）、未割当・カテゴリ不一致・余剰パック・KV内パックのキー集合1対1不一致・不正 dataUrl をすべて拒否（稼働中パック・tpId を完全保護）。
- import-bundle（chunk / verify / commit）を厳格化：
  ・allowPartial による件数検証スキップを廃止（400 allow_partial_disabled）。
  ・重複 id（400 duplicate_item_id）および不正アイテム構造（400 invalid_import_item）を chunk・commit 双方で拒否。
  ・chunk 完了時に ADMIN_KEY による HMAC-SHA256 署名済みレシート（chunkReceipt）を発行し、commit で全参照アセットキーの実在を保証（未署名キーは KV 実在照合／30件超は 400 asset_verification_required、任意検証用 step='verify' も用意）。
- 個別アセット配信（GET /catalog/asset/:assetKey）の Cache-Control を `public, max-age=86400, immutable` から `public, max-age=60, must-revalidate`＋ETag 304 応答へ変更し、削除済みサムネのブラウザ長期残存を防止（CORS_HEADERS に If-None-Match を追加）。

【v1.5.0-proto.16 変更点（非破壊インポート・実体再検証・キー共有禁止・再構築SHA-256検証・コンテンツETag・不整合自動デタッチ）】
- import-bundle chunk を非破壊フレッシュキー再発行方式へ変更：バックアップ内の旧キーへ上書きせず、現行ライブキーと非衝突の新規ランダムキーを発行して KV へ書き込むため、commit 前中断でも稼働中カタログの画像が一切差し替わりません（commit 後に不要となった旧ライブアセットキーを remainingOldAssetKeys で返却）。
- import-bundle commit の実体存在検証を厳格化：
  ・参照キー 30件以下はレシートを使わず commit 内で全キーを直接 kv.get() して実体＋dataUrl をライブ検証。
  ・31件以上は commit 直前の step='verify' が発行する短命（60秒）かつ baseManifestVersion＋cat_cleanup_epoch_v1 紐付けの verifyReceipt を必須化し、削除API（cleanup-assets / DELETE）実行時は即時失効（409 receipt_invalidated）＋commit 内で最大10件のライブ抜き打ち検証を実施。
- アセットキー共有の禁止と削除時保護：import chunk / commit でアイテム間・スロット間・マージ既存アイテムとの同一アセットキー共有を 400（duplicate_asset_key）で拒否。DELETE / 単体 upsert でも他アイテムが参照中のキーを削除・パック除去対象から除外する二重防御を実装。
- rebuild-thumb-packs の中身同一性検証：step='build' が KV 実アセットから生成した packRaw の SHA-256 ダイジェストを ADMIN_KEY で HMAC 署名した buildReceipt を返却し、step='commit' で KV 実読込内容の SHA-256 と一致検証（不一致時は 400 pack_integrity_mismatch）して改ざん・別画像混入を遮断。
- 個別アセット（GET /catalog/asset/:assetKey）およびサムネパック（GET /catalog/tpack/:packKey）の ETag を、レスポンス本体 raw の SHA-256 先頭16バイト（32 hex）へ変更し、同長・内容変更時の誤 304 を完全に解消。
- ロールバック失敗時の自動デタッチ復旧＋不整合通知：rollbackThumbPackPatches に 150ms 待機後の自動リトライを追加。なお復旧しないパックがある場合、pack_sync_failed 経路では該当パックのみを manifest から自動デタッチ（packDesyncAutoDetached: true）して即時整合回復し、manifest 書込自体が不能な場合は packDesyncDetected: true / desyncedPackIds を返却して管理UI側で永続修復バナーを表示。

【v1.5.0 正式リリース（プロダクト版）】
- v1.5.0-proto.1〜proto.16 で検証した Read-Only 共有アセットカタログ・固定バケット型サムネパック・非破壊インポート・SHA-256 コンテンツ整合性検証・コンテンツハッシュ ETag・ロールバック自動デタッチ復旧をすべて統合した正式リリース版です。
- ルートアクセス応答: `PokéTrade Worker v1.5.0 OK`

【v1.5.1 更新内容（worker.js）】
- 都市名辞書を単一KVキー（cat_city_aliases_v1）へ格納し、manifest.aliasesVersion 連動で更新時のみ配信する API を追加：
  - GET  /catalog/city-aliases        （公開・X-Catalog-Key・3分メモリキャッシュ・ETag / 304）
  - GET  /catalog/admin/city-aliases  （管理・X-Admin-Key）
  - POST /catalog/admin/city-aliases  （管理・merge/replace・2 KV Write: 辞書本体 + manifest.aliasesVersion）
- 孤児サムネイルパック掃除 API を追加：
  - POST /catalog/admin/cleanup-orphan-packs （kv.list prefix='cat_tp_'、dryRun 対応・稼働中パック除外・エラー詳細返却）
- 既存の削除処理（deletePackKeysTracked / deleteAssetKeysTracked / step='cleanup' / step='commit'）で kv.delete 例外メッセージを返却するように改善。

【v1.5.2 安全修正（worker.js）】
- loadManifestWithStatus() を追加し、manifest の欠落（missing）・JSON破損（corrupt）・空（items:[]）を厳密判別。
- POST /catalog/admin/cleanup-orphan-packs で manifest 欠落・破損・空・稼働中パック0件・バージョン／稼働パック数不一致時は削除を拒否（409/500）。
- POST /catalog/admin/city-aliases で manifest 欠落・破損・空時は上書きせず 409 拒否。mode='replace' でも空配列・欠落・全無効エントリは 400 拒否して辞書全消去を防止。

【v1.5.3 追加機能（worker.js）】
- POST /catalog/admin/city-aliases に mode: 'add_new'（既存都市をスキップして新規都市のみ追加）を追加。
  - 全件重複時は KV Write 0 回で応答（addedCount: 0, skippedCount, kvWrites: 0）。
  - 既存の公式由来都市エントリを外部AI由来の表記揺れで上書き・追記せずに新規都市だけ安全に追加可能。

【v1.5.4 安全強化（worker.js）】
- cleanup-assets および rebuild-thumb-packs (step='cleanup') に loadManifestWithStatus() ガードを追加し、manifest の欠落・破損・空（items:[]）・稼働アセット/パック0件時の誤削除を 409/500 で遮断。
- POST /catalog/admin/city-aliases で辞書保存直後に最新 manifest を再読込し、並行更新された items / thumbPacks を巻き戻さず aliasesVersion のみ反映するよう修正（破損辞書への merge/add_new も 409 で遮断）。
- inspectThumbPacksIntegrity() を追加し、thumbPacks の不正エントリ・参照切れ tpId/stpId・件数不一致・未パック残存・KV欠損を検知して孤児パック削除を 409 で拒否。
- cleanup-orphan-packs / cleanup-assets のリクエスト上限を 64KB（MAX_BATCH_REQ_BYTES * 8）へ拡大。

【v1.5.5 残存ガード完全閉塞（worker.js）】
- cleanup-orphan-packs: 非dryRun削除前にも稼働パックキーのKV実在検証を実施（200パック以下は直接kv.list、200超はdryRun発行のHMAC署名付きscanToken必須）。欠損があれば 409 missing_live_packs で削除0。
- rebuild-thumb-packs (step='cleanup'): partial_pack_coverage_guard（unpackedThumbRefs > 0）を追加。import-bundle commit 発行の短命HMAC署名 cleanupToken（manifestVersion束縛・KV書込0回）以外の例外を廃止。
- クライアント回避フラグ（allowEmptyManifest / allowZeroLiveAssets / allowDictOnlyWithoutManifest / allowZeroLivePacks / allowPartialPackCoverage）を全廃。
- cleanup-assets: liveAssetKeys 集計時に ASSET_KEY_RE 形式を厳格検証し、不正キー検出または欠落率25%以上で 409 live_assets_unverifiable を返却。
- city-aliases: 辞書put前に fresh manifest 再検証を行い409時の部分適用を防止。並行更新時は上書きせず 409 manifest_concurrent_update を返却。同期のみ再試行する mode='sync_manifest' を追加。

--------------------------------------------------------------------------
v1.8.0 Personal Cloud Backup — Fixed 5 Slots (/backup/slots)
--------------------------------------------------------------------------
Personal KV manual snapshot backup (both worker-user.js and worker.js):
  - GET    /backup/slots    (Host, X-API-Key) -> returns { ok, slotCount: 5, slots[] } (0 writes, 5 reads)
  - PUT    /backup/slots/:n (Host, X-API-Key, n=1..5) -> saves JSON + label/metadata to bak_slot_n (1 write, no TTL)
  - GET    /backup/slots/:n (Host, X-API-Key, n=1..5) -> downloads JSON with X-Backup-Updated-At / X-Backup-Label headers (1 read)
  - DELETE /backup/slots/:n (Host, X-API-Key, n=1..5) -> deletes bak_slot_n (1 delete)
Note: bak_ prefix is blocked from /media/:id and /upload eviction.
CORS exposes X-Backup-Updated-At and X-Backup-Label for cross-origin drift checks.
Legacy single-slot /backup and /backup/meta routes were replaced by /backup/slots.

--------------------------------------------------------------------------
v1.8.1 Guest Pinpoint Resolver & KV Read Optimization (worker.js)
--------------------------------------------------------------------------
- Added public GET /catalog/resolve?ids=c1,c2:s,b3 (X-Catalog-Key required, max 30 tokens):
  * Returns { ok, manifestVersion, items, missingIds } with thumbnail dataUrl + label in 1 roundtrip.
  * Supports Cache-Control: private, max-age=300, must-revalidate + Vary: X-Catalog-Key + deterministic ETag / If-None-Match 304 (0 thumb/pack KV Reads on 304).
  * Minimizes KV Reads via memThumbCache -> warm memPackCache -> cold pack (>=2 keys, 1 KV Read + cascade to memThumbCache) -> single fallback.
- Expanded Worker Isolate RAM cache (invalidated immediately on admin writes):
  * MEM_PACK_MAX_ENTRIES: 20 -> 40 (32MB total cap), MEM_THUMB_MAX_ENTRIES: 400 -> 800 (16MB total cap).
  * Public TTLs (manifest/pack/thumb/city-aliases): 3 min -> 10 min.
  * Added Access-Control-Max-Age: 86400 to CORS headers to cache OPTIONS preflights.

===============================================================================
v1.8.2 PWA Standalone Web Push & Duplicate Request Guard (worker.js / worker-user.js)
===============================================================================
- Added RFC 8292 payloadless Web Push notifications for Host Inbox (no extra Secrets):
  * Auto-generates ECDSA P-256 VAPID keypair in MEDIA_KV (push_vapid_v1) on first use.
  * Endpoints (X-API-Key required): GET /push/public-key, POST /push/subscribe (max 3 devices,
    SSRF allowlist for FCM / Apple / Mozilla / WNS / Samsung / Huawei), POST /push/unsubscribe,
    POST /push/test.
  * Dispatched asynchronously via ctx.waitUntil() on new inbox submissions; auto-prunes 404/410.
- Added exact duplicate submission short-circuit on POST /inbox/:id/submit:
  * Identical payloads return { ok: true, duplicate: true } with 0 KV Write and 0 Web Push.
  * Added NAT-friendly per-IP submit rate limit (20 requests / 60s).

===============================================================================
v1.8.7 Public Catalog Origin Restriction (worker.js)
===============================================================================
- Added optional ALLOWED_ORIGINS environment variable (comma-separated origins,
  e.g. "https://racerangler.github.io") for public read-only catalog endpoints
  (/catalog/manifest, /catalog/city-aliases, /catalog/asset/*, /catalog/assets,
  /catalog/tpack/*, /catalog/resolve, and their OPTIONS preflights).
- When ALLOWED_ORIGINS is unset or "*", behavior remains fully backward-compatible
  (Access-Control-Allow-Origin: *). When set, non-matching origins receive 403
  and allowed responses return the matched origin with Vary: Origin.
- Admin routes (/catalog/admin/*) and personal relay/inbox/board/push/backup
  routes are unaffected so local ro-catalog-admin tools continue to work.

===============================================================================
v1.8.8 Sharing Mode (Multiple People) (worker.js / worker-user.js)
===============================================================================
- Several people (e.g. family) can share one Worker/KV and UPLOAD_KEY.
  Each member registers via POST /shared/members (X-API-Key required) and
  sends an owner id in the X-PT-Owner header on host requests. The first
  registered member is the legacy owner and keeps the pre-sharing data
  (bak_slot_1..5, owner-less inbox/board/push records); later members get
  separate backup slots (bak_<ownerId>_slot_1..5), inboxes, boards, images
  and Push subscriptions (max 3 devices per member).
- Once sharing has started (registry key shared_members_v1 exists), host
  personal routes require a valid X-PT-Owner header; a missing/invalid
  header is rejected with 403 shared_owner_required instead of silently
  falling back to legacy-owner access. Devices with sharing mode OFF
  therefore cannot use cloud features until they turn it on and register.
- If the registry cannot be read or fails validation, host routes and
  registration fail closed with 503 shared_registry_unavailable; the
  registry is never overwritten based on a failed read.
- Guest routes (media/board fetch, inbox submit) are unchanged. Guest
  submissions notify only the inbox owner's devices.
- MANUAL REDEPLOY REQUIRED: user-deployed Worker copies do not auto-update.
  The Worker owner copies the new worker-user.js from the setup page,
  pastes it into Edit code in Cloudflare and deploys once (KV, UPLOAD_KEY
  and bindings are kept; rollback is available). The root response becomes
  "PokéTrade User Worker v1.8.8 OK" (worker.js: "PokéTrade Worker v1.8.8 OK").
