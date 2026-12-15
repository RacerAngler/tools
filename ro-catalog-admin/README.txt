PokéTrade Board — RO Catalog Admin（スマホ専用カタログ管理ツール）

【配置先（アプリ本体から分離）】
- GitHub Pages の別パス（例: /tools/ro-catalog-admin/）へ配置してください。
- index.html には <meta name="robots" content="noindex, nofollow"> を設定済みです。
- 公開側の PokéTrade Board からは一切リンクされません。

【初回セットアップ（スマホ完結）】
1. Cloudflare Worker に最新の poketrade-proto/cloudflare/worker.js (v1.5.0) をデプロイ。
2. Cloudflare Worker の Settings > Variables and Secrets で
   Key: ADMIN_KEY / Value: 任意の管理者合言葉（Secret ON）を追加して Deploy。
3. スマホブラウザで /tools/ro-catalog-admin/ を開き、Worker URL と ADMIN_KEY を入力して保存。
4. 「＋ 登録/編集」または「📦 ZIP一括」から衣装・背景を登録すると、
   縮小版（thumb）と標準版（std）の2段階画像＋10桁ランダムキーが自動生成されてKVへ保存されます。

【将来の独立 RO Worker（CATALOG_KV）への移行手順】
1. 現在の試験運用Workerに接続した状態で「🔄 移行/控え」→「フルバックアップをJSON書き出し」。
2. 新しい KV Namespace（CATALOG_KV）＋専用 Worker に worker.js と ADMIN_KEY をデプロイ。
3. この管理ツールの接続先 URL を新 Worker に変え、「バックアップJSONから復元・移行」を実行。
4. PokéTrade Board の設定画面「共有カタログ Worker URL」に新 Worker URL を入力して切り替え完了。

【v1.5.0-proto.2 変更点】
- ADMIN_KEY は localStorage に一切保存せず、現在のタブ内（sessionStorage）のみ保持します。
- 接続フォームは OS 標準のパスワードマネージャ（Face ID / Touch ID 等）の自動入力に対応しています。
- 一覧のサムネイル表示は管理APIのバッチ取得（POST /catalog/admin/assets、30件単位）へ移行しました。

【v1.5.0-proto.4 新機能】
- 「📦 ZIP一括」タブに ROアセット作成用・英語プロンプトのコピーボタンを追加（報告言語は端末のOS言語を自動適用）。
- 専用7列CSV（FileName,Kind,BgKind,Dex,Shiny,Label,Aliases / クォート付きカンマ対応）および従来の11列CSVの自動判別に対応。
- 同一図鑑番号＋同一ラベルの通常＆色違い衣装を1アイテムへ自動ペアリング。色違い画像のみの先行登録にも対応（要 cloudflare/worker.js v1.5.0-proto.4 反映）。

【v1.5.0-proto.5 新機能（100件以上の大量投入・KV書込削減対応）】
- 「📦 ZIP一括」のKV登録をチャンク一括登録（POST /catalog/admin/upsert-batch）に対応。
- 最大10件・KV書込32回・5MB単位で自動分割して送信し、マニフェスト（cat_manifest_v1）の書込をチャンクごと1回へ集約。
- チャンク間に 1.2秒の安全ウェイトを自動挿入し、Cloudflare KV の同一キー1秒1回制限・レート制限（429）を回避（429時は自動リトライ）。
- 登録前に送信チャンク数とKV書込目安（削減回数）を表示。途中失敗した場合は成功分のみキューから消去し、失敗分だけ重複なく再送可能。
- 旧版 worker.js（/upsert-batch 未対応）接続時も、1.15秒間隔の互換モードへ自動フォールバック。

【v1.5.0-proto.6 変更点（ZIP一括の無条件チャンク化）】
- 「📦 ZIP一括」でファイルを受け取った時点で、件数にかかわらず無条件でチャンク単位（チャンク 1/N…）へ自動分割し、画面上もチャンク枠ごとに表示・一括チェックできるように変更。
- 複数ZIPを同時に選択した場合でも、すべてのZIPに同梱されたCSVを漏れなく読み込み（ZIP内CSVを優先照合）。
- 100枚以上の大量展開時にも進捗を表示しながら非同期展開するよう改善。
- 登録時は件数にかかわらず常にチャンク一括API（POST /catalog/admin/upsert-batch）のみを使用（旧Workerへの1件ずつの自動フォールバックを廃止し、未対応時は明示エラーで停止）。

【v1.5.0-proto.7 変更点（表示チャンクと送信チャンクの完全一致・単一ZIP内複数CSV対応）】
- 展開時に確定したチャンク枠（チャンク 1/N）のまま、各枠内の選択済みアイテムを送信するよう統一（一部チェックを外しても枠と送信チャンクがずれず、選択0件の枠は「送信スキップ」として除外）。
- 1つのZIPファイル内に複数の .csv ファイルが同梱されている場合も、すべて結合して漏れなく読み込むよう改善（.csv が0件のときのみ .txt へフォールバック）。

【v1.5.0-proto.8 変更点（編集画面での標準・縮小画像プレビュー＆透過チェック背景）】
- 既存アセットの編集画面を開いた際、KVに登録済みの縮小版・標準版画像（色違い含む）を自動取得してプレビュー表示（解像度・KBサイズ表示付き）。
- 衣装画像はライト／ダークテーマにかかわらず常に白／グレーのチェック背景上に表示し、透過PNGの仕上がりを確認可能（プレビュータップで拡大確認にも対応）。
- 画像を変更せずラベル・エイリアスのみ編集して保存した場合は、既存画像を再利用してKVへの不要な画像再書込を抑止。
