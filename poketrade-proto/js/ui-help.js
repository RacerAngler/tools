// ==========================================================================
// PokéTrade Board — Integrated Help Modal, Refreshed 3-Step Intro & Guest Help
// Works 100% offline. Supports section & item-level jump (secX#itemY).
// ==========================================================================

import { t } from './i18n.js';
import { APP_VERSION, APP_PROTO_TAG } from './store.js';

function getTutorialSvg(step, lang) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (step === 0) {
    return `<svg viewBox="0 0 260 130" class="tut-svg is-pop" aria-hidden="true">
      <rect x="6" y="6" width="248" height="118" rx="14" fill="#FFFBEB" stroke="#14171F" stroke-width="2.5"/>
      <rect x="28" y="18" width="84" height="94" rx="12" fill="#FFFFFF" stroke="#14171F" stroke-width="2.5"/>
      <rect x="38" y="28" width="64" height="58" rx="8" fill="#E0F7F4" stroke="#0F766E" stroke-width="2"/>
      <text x="70" y="64" text-anchor="middle" font-size="28">📖</text>
      <circle cx="70" cy="98" r="5" fill="#C81E2B"/>
      <text x="128" y="72" text-anchor="middle" font-size="26">👆</text>
      <rect x="150" y="24" width="88" height="44" rx="12" fill="#0F766E" stroke="#14171F" stroke-width="2.5"/>
      <text x="194" y="53" text-anchor="middle" font-size="20" font-weight="900" fill="#FFFFFF">OK!</text>
      <rect x="150" y="78" width="88" height="24" rx="12" fill="#14171F"/>
      <text x="194" y="94" text-anchor="middle" font-size="10" font-weight="800" fill="#FEF08A">${esc(t('tutSvgOffline', lang))}</text>
    </svg>`;
  }
  if (step === 1) {
    return `<svg viewBox="0 0 260 130" class="tut-svg is-pop" aria-hidden="true">
      <rect x="6" y="6" width="248" height="118" rx="14" fill="#FEF2F2" stroke="#14171F" stroke-width="2.5"/>
      <rect x="20" y="18" width="76" height="94" rx="8" fill="#FFFFFF" stroke="#14171F" stroke-width="2.5"/>
      <rect x="30" y="28" width="56" height="42" rx="4" fill="#F1F5F9" stroke="#14171F" stroke-width="1.5"/>
      <rect x="36" y="34" width="12" height="12" fill="#14171F"/>
      <rect x="68" y="34" width="12" height="12" fill="#14171F"/>
      <rect x="36" y="52" width="12" height="12" fill="#14171F"/>
      <rect x="54" y="46" width="10" height="10" fill="#C81E2B"/>
      <text x="58" y="88" text-anchor="middle" font-size="10" font-weight="900" fill="#14171F">🖨️ A4 / QR</text>
      <path d="M104 42 L142 36 M104 65 L142 65 M104 88 L142 94" stroke="#C81E2B" stroke-width="3" stroke-linecap="round"/>
      <rect x="148" y="20" width="94" height="36" rx="10" fill="#FEF08A" stroke="#14171F" stroke-width="2.5"/>
      <text x="195" y="43" text-anchor="middle" font-size="12" font-weight="900" fill="#14171F">${esc(t('tutSvgRank1', lang))}</text>
      <rect x="148" y="64" width="94" height="30" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
      <text x="195" y="83" text-anchor="middle" font-size="11" font-weight="800" fill="#475569">${esc(t('tutSvgRank2', lang))}</text>
      <text x="195" y="112" text-anchor="middle" font-size="9.5" font-weight="900" fill="#C81E2B">${esc(t('tutSvgAutoRank', lang))}</text>
    </svg>`;
  }
  return `<svg viewBox="0 0 260 130" class="tut-svg is-pop" aria-hidden="true">
    <rect x="6" y="6" width="248" height="118" rx="14" fill="#0F172A" stroke="#14171F" stroke-width="2.5"/>
    <rect x="20" y="22" width="76" height="52" rx="10" fill="#1E293B" stroke="#FB7185" stroke-width="2.5"/>
    <text x="58" y="46" text-anchor="middle" font-size="12" font-weight="900" fill="#FDA4AF">HOST</text>
    <text x="58" y="64" text-anchor="middle" font-size="16">🔴</text>
    <text x="130" y="55" text-anchor="middle" font-size="28" font-weight="900" fill="#34D399">↻</text>
    <rect x="164" y="22" width="76" height="52" rx="10" fill="#1E293B" stroke="#34D399" stroke-width="2.5"/>
    <text x="202" y="46" text-anchor="middle" font-size="12" font-weight="900" fill="#6EE7B7">GUEST</text>
    <text x="202" y="64" text-anchor="middle" font-size="16">🟢</text>
    <rect x="16" y="84" width="228" height="28" rx="14" fill="#10B981" stroke="#FFFFFF" stroke-width="2"/>
    <text x="130" y="102" text-anchor="middle" font-size="10.5" font-weight="900" fill="#FFFFFF">${esc(t('tutSvgDealBar', lang))}</text>
  </svg>`;
}

const QUICK_HELP_JA = {
  title: '⚡ 会場で困ったら',
  items: [
    {
      lead: '相手がQRを開けない（圏外）',
      text: 'あなたのスマホ1台で見せる「📖 交換カタログ」に切替'
    },
    {
      lead: '交換ボードが押せない',
      text: '右上の「HOST ⇄ GUEST」または「↻ 180°」でホスト操作に戻す'
    },
    {
      lead: '在庫切れ・削除済みが出た',
      text: '画面内の「カタログで別候補を見る」でそのまま別提案へ'
    }
  ]
};

const HELP_SECTIONS_JA = [
  {
    id: 'sec1',
    num: '01',
    title: 'ざっくり仕組み（基本の流れ）',
    html: `
      <ul class="help-list">
        <li data-help-item="shop-guest"><strong>画面の役割表記：</strong>リストを見せる側を<strong>HOST（あなた）</strong>、選ぶ側を<strong>GUEST（相手）</strong>と表示します。</li>
        <li data-help-item="two-modes"><strong>場面に合わせて3つの動線を使い分け（おすすめ順）：</strong>
          <ul class="help-sublist">
            <li><strong>① 📖 交換カタログ（普段の1対1・主流）</strong>：自分のスマホ画面をそのまま見せて選んでもらいます。相手の操作不要・完全オフラインで最速スタートできます。</li>
            <li><strong>② 🖨️ 紙ボード印刷（大型イベント・待ち時間）</strong>：リスト画面の「🖨️ 紙ボード印刷」から紙ボード（PDF / PNG、A4 / B5 / Letter）を作成できます。人混みでも複数人に同時に見てもらい、QRから返送してもらえます。</li>
            <li><strong>③ 📱 声掛けQR（紙がない日・別言語の相手）</strong>：スマホにQRを表示し、相手のスマホでじっくり選んでもらいます。返送QRを読み取ると条件が合う順に自動で並びます。</li>
          </ul>
        </li>
        <li data-help-item="no-login"><strong>登録なしでも使えます・7言語自動対応：</strong>ログインしなくてもリスト作成とQR交換ができます。ログインすると、81体以上のQR、受信箱とその通知、バックアップ、AI読み取り（月50回分）が使え、リスト・プロフィール・登録した画像は別の端末でも使えます（メールアドレスは保存されません）。初回起動やゲストのQR読取時は、それぞれのスマホのシステム言語（対応7言語）が自動で適用されます。</li>
      </ul>
    `
  },
  {
    id: 'sec2',
    num: '02',
    title: 'リスト登録と一括登録のコツ',
    html: `
      <ul class="help-list">
        <li data-help-item="reg-methods"><strong>登録方法（空のリストや「一括登録」から選べます）：</strong>
          <ul class="help-sublist">
            <li><strong>📷 リスト画像から作る</strong>：このアプリで読み取る方法（ログイン、月50回分まで無料）と、AIアプリ（Claude、Gemini等）へ指示文とリスト画像を渡して回答を貼り付ける方法があります。画像は複数可、回答は全体を貼り付けても取り込めます（※トレーナー名やフレンドコードなどの個人情報は、画像に含めないでください）。</li>
            <li><strong>📝 タップでまとめて登録（AI不要）</strong>：欲しい／出せるを選び、よく交換されるポケモンや検索結果からタップしてまとめて追加します。衣装・背景は登録後に1体ずつ付けられます。</li>
            <li><strong>📷 GOスクショから登録（AI不要）</strong>：ポケモンGOのボックス（3列）・図鑑（4列）のスクリーンショットをアプリ内で切り抜いて登録します。</li>
            <li><strong>＋ 1体ずつ追加</strong>：色違い・背景・キョダイマックス・特別わざ・在庫数・短いメモを指定して1体ずつ登録します。「その他／お任せ」枠に1行メモを添えることもできます。</li>
          </ul>
        </li>
        <li data-help-item="list-image-detail"><strong>📷 リスト画像から作る（詳しい手順）：</strong><ul class="help-sublist"><li><strong>このアプリで読み取る（おすすめ）</strong>：0. 画像を用意する（GOのタグ画面やボックス画面のスクリーンショット、交換ボードの写真など）→ 1. 画像を選ぶ → 2. 読み取る（初めてはログイン）→ 3. 確認して登録、の順に進めます。ログイン前も「読み取る（今月50回分まで・無料）」ボタンが淡色で表示され、その下にログイン枠が出ます。選んだ画像は読み取りのためサーバーへ送られ、保存されません。個人を特定できる情報は、画像に含めないでください。読み取った内容を確認してから登録してください。下の「他の方法」では、AIアプリで読み取る方法と、画像を使わず登録する方法を選べます。</li><li><strong>AIアプリを開く</strong>：Claude・Gemini等のAIアプリを開き、新しい会話を始めます。アプリがない場合は、ブラウザで開くか、アプリを入れてください。</li><li><strong>画像を添付する</strong>：入力欄の「＋」や写真のボタンから、リスト画像（画像出力ファイル、交換ボードの写真、タグ画面のスクリーンショット等）を選びます。画像が複数ある場合は、まとめて渡してください。</li><li><strong>指示文を貼って送る</strong>：この画面のボタンで「AIへの指示文」をコピーし、AIアプリの入力欄を長押しして貼り付け、画像と一緒に送信します。</li><li><strong>AIの回答をコピーする</strong>：表の右上にあるコピーアイコンで表だけコピーしても、回答の下にあるコピーアイコンで回答全体をコピーしても、どちらでも取り込めます。ボタンがない場合は、回答を長押しして範囲を選び、表の部分を全部コピーしてください。</li><li><strong>回答を貼り付ける</strong>：この画面へ戻り、貼り付け欄を長押しして貼り付けるか、「コピーした回答を貼り付け」ボタンを押します。貼り付けると自動で内容が表示されます。</li><li><strong>使える画像とログイン</strong>：GOのタグ画面やボックス画面のスクリーンショット、交換ボードの写真などが使えます。ポケモンの姿や名前がはっきり写っている画像を使ってください。個人を特定できる情報は、画像に含めないでください。このアプリでの読み取りは1か月50回分まで無料で、ログインが必要です。メールアドレスは保存されません。画像がない場合は「タップで登録」から登録できます。</li><li><strong>確認が必要な行</strong>：読み取りで確認が必要だった行には「⚠️ 要確認」の印が付きます。プレビュー上部の件数ボタンを押すと該当行へ移動します。候補を選ぶと衣装・背景の画像が付きますが、選ばなくても登録でき、後で変更できます。「欲しい／出せるへの振り分け」はプレビュー直前の折りたたみで変えられます（通常は「そのまま振り分ける（おすすめ）」のままで大丈夫です）。</li><li><strong>候補の選び方</strong>：衣装・背景の候補が出たら、合うものをタップして選びます。候補は選ばなくても取り込めます。後で1体ずつ変更できます。</li><li><strong>個人情報</strong>：トレーナー名やフレンドコードなどの個人情報は、画像に含めないでください。写る部分は切り取るか塗りつぶしてから渡してください。</li><li><strong>読み取りの正確さ</strong>：AIの読み取りは画像やモデルにより誤ることがあります。取り込む前に内容をご確認ください。</li><li><strong>うまくいかないとき</strong>：回答が途中で切れたら、AIに「続きを出して」と送ります。件数が合わない・欠けている場合は、画像を分けて送り直すか、取り込み後に1体ずつ修正してください。読み取れなかった行も、後から追加できます。</li></ul></li><li data-help-item="bulk-spec"><strong>一括登録のルール：</strong>
          <ul class="help-sublist">
            <li><strong>追加（既定）</strong>：同じ条件のポケモンが既にある場合、重複せず在庫数へ自動で合算されます。</li>
            <li><strong>差替え（上書き）</strong>：対象リストの既存データをすべて消去してから取り込みます。</li>
            <li><strong>幻ポケモンの自動除外</strong>：交換できない幻のポケモンは自動で除外されます（メルタン・メルメタルを除く）。</li>
          </ul>
        </li>
        <li data-help-item="qr-limit"><strong>リスト上限なし・81体以上のQR・「一時停止」：</strong>登録数に上限はありません。オフラインQRは<strong>80体まで（65体推奨）</strong>です。<strong>81体以上（またはリンクQRオン）</strong>の場合は、設定タブでサーバーにログインするとリンクQRを出せ、相手の希望は受信箱に届きます（発行中QRの失効と受信箱の既読・削除は設定タブから）。「一時停止」で消さずにQRから外せます。未ログイン時は従来どおりオフラインQRが使えます。</li>
      </ul>
    `
  },
  {
    id: 'sec3',
    num: '03',
    title: 'イベント前の準備（紙ボード・オフライン対策・練習）',
    html: `
      <ol class="help-ol">
        <li data-help-item="paper-board"><strong>紙ボードを作る（PDF / PNG）</strong><br>リスト画面または設定タブの「🖨️ 紙ボード印刷」から開きます。PDFは<strong>1〜20ページ</strong>、PNGは1枚に収まります。A4 / B5 / Letter対応。サーバーにログイン中はQRの有効期限（6時間〜30日、既定7日）を選べ、相手の希望を受信箱で受け取れます。公開する前は受信をオフにするか、短い期限を選んでください。<br><strong>印刷のしかた：</strong>「印刷用の紙を作る（PDF）」を押し、保存したPDFを開いて印刷します。迷ったらそのままボタンを押してください。この画面でリストは消えず、印刷も始まりません。</li>
      <li data-help-item="install"><strong>標準ブラウザで開き「ホーム画面に追加」</strong><br>アプリ内ブラウザ（LINE、Campfire等）やシークレットモードではデータが消えることがあります。<strong>Safari</strong>（iPhone）または<strong>Chrome</strong>（Android）で開き、ホーム画面に追加してください。プッシュ通知は、iPhoneではホーム画面に追加した状態でのみ受け取れます。</li>
        <li data-help-item="backup"><strong>バックアップの保存</strong><br>リストはログイン中に自動で同期されますが、バックアップは手動で保存した時点の控えで、自動では保存されません。設定タブの「☁️ クラウドバックアップ（サーバー・5スロット）」で手動保存でき、「リストのみ差し替え」でプロフィール・履歴を残したまま戻せます。端末側の控えは設定タブ→「JSON書き出し」です（※トレーナー名・フレンドコードを含むため共有しないでください）。ログイン中にJSON読み込み・全削除・サンプル読み込み・バックアップ復元を行うと、変更はサーバーにも保存され他の端末にも反映されます。クラウドバックアップの上限は約1.9MBです。</li>
      </ol>
    `
  },
  {
    id: 'sec4',
    num: '04',
    title: '会場での使い方（見せる〜交渉・成立）',
    html: `
      <ul class="help-list">
        <li data-help-item="catalog"><strong>① 📖 交換カタログ（スマホ1台・普段の主流）：</strong>ヘッダーの「📖 交換カタログ」を開くと相手言語でリストが表示されます。主言語は「設定」タブ（既定で端末言語に連動）、相手言語は「設定」「交渉」「交換カタログ」「QR声掛け」の4画面で切り替えられます。カードをタップして確認・チェックし、下部の「🤝 交換ボードへ」から交渉へ進めます。</li>
        <li data-help-item="qr-approach"><strong>② 🖨️ 紙ボード＆📱 声掛けQR：</strong>相手が紙ボードのQRや声掛けQRを読み取ると、相手の言語でリストが開きます。サーバーQRでは相手が「📤 ホストへ送る」を押すと受信箱に届き、「🔄 受信箱を確認」でまとめて取り込めます。オフラインのときは返送QRを読み取ってください。</li>
        <li data-help-item="board-lock"><strong>③ 交換ボードと誤タップ防止ロック：</strong>上部の「↻ 180°」で相手向きに反転できます。GUEST表示では、成立の確定とホスト側の編集が自動でロックされます。</li>
      </ul>
    `
  },
  {
    id: 'sec5',
    num: '05',
    title: '🔒 データの扱いと安全性',
    html: `
      <ul class="help-list">
        <li data-help-item="local-only"><strong>データの保存場所：</strong>リスト・プロフィール・履歴は、まずスマホのブラウザに保存されます。サーバーにログインすると、リストとプロフィール、クラウドバックアップ、発行中QR、受信箱がサーバーにも保存されます。メールアドレスは保存されません。QRにはポケモンの情報だけが入り、トレーナー名やフレンドコードは含まれません。</li>
      </ul>
        </li>
        <li data-help-item="mic-cam"><strong>マイクとカメラについて：</strong>
          <ul class="help-sublist">
            <li><strong>音声入力</strong>：端末標準の音声入力機能のみを使用し、録音・保存・外部送信は行いません。</li>
            <li><strong>カメラ</strong>：QRコードの読み取りのみに使用し、映像の保存や外部送信は行いません。</li>
          </ul>
        </li>
        <li data-help-item="external-comm"><strong>例外的に外部と通信する場面：</strong>
          <ul class="help-sublist">
            <li><strong>「翻訳」ボタン</strong>：入力した文章のみ無料翻訳サービス（MyMemory）へ送信されます。個人情報は入力しないでください（定型フレーズは内蔵のため通信なし）。</li>
            <li><strong>「Google翻訳で開く」</strong>：外部のGoogle翻訳ページを別タブで開きます。</li>
            <li><strong>衣装名・地名の一覧取得（文字データのみ）</strong>：オンライン時に衣装名や地名をそろえるための文字一覧を取得します（あなたのリスト内容は送信されません）。</li>
            <li><strong>画像表示・事前保存／更新確認</strong>：ポケモン画像や最新版の有無のみを取得します（あなたのリスト内容は送信されません）。</li>
          </ul>
        </li>
      
        <li data-help-item="cloudflare-privacy"><strong>サーバーとカタログ：</strong>衣装・背景カタログは既定でオフで、オンにすると衣装・背景の画像を読み込みます。サーバーにログインすると、リストとプロフィールの同期、画像読み取り（月50回分まで無料）、受信箱付きQR発行、クラウドバックアップが使えます。メールアドレスは保存されません。発行中QRは設定タブで失効でき、受信箱は既読・削除できます。QRを公開すると知らない人から受信箱へ届くことがあるため、受信をオフにするか短い期限を選んでください。</li>
      </ul>
    `
  },
  {
    id: 'sec6',
    num: '06',
    title: '困ったとき（よくある質問・FAQ）',
    html: `
      <ul class="help-list">
        <li data-help-item="faq-qr-lang"><strong>紙ボードのQRを海外の人が撮ったら何語で開く？</strong><br>相手のスマホのシステム言語（対応7言語／非対応は英語）で自動的に開きます。画面上の言語メニューから手動切替もできます。</li>
        <li data-help-item="faq-ios-diff"><strong>iPhoneとAndroidで違いはある？</strong><br>基本機能は同じですが、Web Push通知の条件のみ異なります。Androidは通常のChromeブラウザのままでも通知を受信できますが、iPhone/iPadはSafariの「共有 → ホーム画面に追加」したPWAから開く必要があります（AndroidのインストールはChromeの「メニュー → アプリをインストール」）。</li>
        <li data-help-item="faq-lost"><strong>データが消えてしまった</strong><br>アプリ内ブラウザやシークレットモードで開いた、またはブラウザの履歴・サイトデータを削除した可能性があります。通常ブラウザで開き、設定タブ →「JSON読み込み」からバックアップを復元してください。</li>
        <li data-help-item="faq-stock"><strong>在庫0や削除済みのポケモンがリクエストに出た</strong><br>他の人との交換で在庫が変動すると自動でリアルタイム反映されます。詳細画面の「カタログで別候補を見る」から別のポケモンを提案できます。</li>
        <li data-help-item="faq-scan"><strong>カメラでQRが読み取れない</strong><br>ブラウザのカメラ権限が許可されているか確認してください。暗い場所や画面反射がある場合は、相手の画面輝度を少し下げると読み取りやすくなります。</li>
        <li data-help-item="faq-guest-offline"><strong>相手が圏外でQRを開けない</strong><br>初回アクセス時のみ通信が必要です。相手が開けない場合は、ホスト側の「📖 交換カタログ」に切り替えてスマホ1台で進行してください。</li>
        <li data-help-item="faq-update"><strong>更新ボタンを押しても変わらない</strong><br>設定タブ →「🔄 キャッシュ強制更新」を試してください。登録データや履歴は消えません。</li>
      </ul>
    `
  }
];

const HELP_EN_BUILTIN = {
  "quick": {
    "title": "⚡ Quick Rescue at the Venue",
    "items": [
      {
        "lead": "Partner cannot open QR (no signal / crowded)",
        "text": "Switch to <strong>\"📖 Trade Catalog\"</strong> on your own phone."
      },
      {
        "lead": "Cannot tap buttons on Trade Board",
        "text": "Tap <strong>\"HOST ⇄ GUEST\"</strong> or <strong>\"↻ 180°\"</strong> at the top to return to Host view."
      },
      {
        "lead": "Out of stock / removed item appears",
        "text": "Tap <strong>\"Browse Catalog\"</strong> on the screen to suggest another Pokémon."
      }
    ]
  },
  "sections": [
    {
      "id": "sec1",
      "num": "01",
      "title": "How It Works (Basic Flow)",
      "html": "\n      <ul class=\"help-list\">\n        <li data-help-item=\"shop-guest\"><strong>Role Labels:</strong> The person showing the list is <strong>HOST (you)</strong>, and the person choosing is <strong>GUEST (partner)</strong>.</li>\n        <li data-help-item=\"two-modes\"><strong>Choose from 3 Flows (Recommended Order):</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>1. 📖 Trade Catalog (1-on-1 / Everyday Main)</strong>: Show your own phone screen directly. No action needed from your partner; works 100% offline.</li>\n            <li><strong>2. 🖨️ Paper Board Print (Big Events / Queues)</strong>: Create an paper board (PDF / PNG; A4 / B5 / Letter) from \"🖨️ Paper Board\" on the list screen. Reach multiple trainers at once and let them scan the QR.</li>\n            <li><strong>3. 📱 Approach QR (No Paper / Other Languages)</strong>: Show a QR on your phone so your partner can browse in their own language. Scan their Return QR to auto-rank by mutual matches.</li>\n          </ul>\n        </li>\n        <li data-help-item=\"no-login\"><strong>Works Without Login & Auto 7 Languages:</strong> List building and QR trading work without logging in. Logging in adds QR codes with 81+ Pokémon, the inbox with notifications, backups, and AI image reading (50 free reads' worth per month), and your lists, profile, and registered images work on another device (your email address is not stored). On first launch or when a guest scans a QR, each phone's system language (7 supported languages) is applied automatically.</li>\n      </ul>\n                "
    },
    {
      "id": "sec2",
      "num": "02",
      "title": "Adding Lists & Bulk Import Tips",
      "html": "\n      <ul class=\"help-list\">\n        <li data-help-item=\"reg-methods\"><strong>Ways to Add (from an empty list or Bulk Add):</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>📷 Build from a list image</strong>: Copy the AI instructions, send them with your list image (exported image file, photo of your trade board, screenshot of a tag screen, etc.; several images OK) in an AI app (e.g. Claude, Gemini), and paste the reply to add everything at once. Pasting the whole reply works too (do not include personal info such as trainer name or friend code in the image).</li>\n            <li><strong>📝 Tap to add many (no AI needed)</strong>: Choose Want/Offer, then tap popular trade picks or search results to add many at once. Costumes and backgrounds can be added one by one after registering.</li>\n            <li><strong>📷 Add from a GO screenshot (no AI needed)</strong>: Crop a Pokémon GO Box (3-column) or Pokédex (4-column) screenshot inside the app and register from it.</li>\n            <li><strong>＋ Add one by one</strong>: Add one by one with Shiny, Background, Gigantamax, Legacy Move, stock count, and short note. You can also use \"Other / Ask Me\" with a 1-line note.</li>\n          </ul>\n        </li>\n        <li data-help-item=\"list-image-detail\"><strong>📷 Build from a list image (detailed steps):</strong><ul class=\"help-sublist\"><li><strong>Read in this app (recommended)</strong>: Follow the numbered steps: 0. Prepare images (screenshots of the GO tag screen or Pokémon box, photos of a trade board, etc.) → 1. Choose images → 2. Read (log in the first time) → 3. Check and register. Before login, the “Read (up to 50 free reads this month)” button is shown pale and disabled, with the login box below it. Chosen images are sent to the server for reading and are not stored. Do not include information that can identify you in the image. Check what was read before registering. The steps below are for reading with an AI app.</li><li><strong>Open an AI app</strong>: Open an AI app such as Claude or Gemini and start a new chat. If you do not have the app, open it in your browser or install it.</li><li><strong>Attach the image</strong>: Use the “+” or photo button near the input box to choose your list image (exported image file, photo of your trade board, screenshot of a tag screen, etc.). If you have several images, send them together.</li><li><strong>Paste the instructions and send</strong>: Copy the AI instructions with the button on this screen, long-press the AI app input box to paste, and send them together with the image.</li><li><strong>Copy the AI reply</strong>: You can copy just the table with the copy icon at its top-right, or copy the whole reply with the copy icon under it; either can be imported. If there is no button, long-press the reply, select the range, and copy the whole table part.</li><li><strong>Paste the reply</strong>: Come back to this screen and long-press the paste box, or tap the “Paste copied reply” button. The contents appear automatically after pasting.</li><li><strong>Usable images and login</strong>: Screenshots of the GO tag screen or Box screen, photos of a trade board, and image files all work. Use images where the Pokémon and their names are clearly visible. Do not include information that can identify you in the image. Reading in this app is up to 50 free reads' worth per month and needs a login. Your email address is not stored. If you have no image, register by tapping instead.</li><li><strong>Rows to check</strong>: Rows that needed checking while reading are marked “⚠️ Check”. Tap the count button above the preview to jump to them. Choosing a candidate adds costume/background images, but you can register without choosing and change it later. “Sorting into Want / Offer” can be changed in the fold just above the preview (usually leave “Sort as read (recommended)” as is).</li><li><strong>Choosing candidates</strong>: If costume or background candidates appear, tap the matching one. You can import without choosing; each Pokémon can be changed later.</li><li><strong>Personal info</strong>: Do not include personal info such as your trainer name or friend code in the image. Crop out or cover any such details before sending.</li><li><strong>Reading accuracy</strong>: AI reading can be wrong depending on the image and model. Please check the contents before importing.</li><li><strong>If it does not work</strong>: If the reply is cut off, ask the AI to “continue”. If the count is wrong or items are missing, split the images and send again, or fix items one by one after importing. Rows that could not be read can be added later.</li></ul></li><li data-help-item=\"bulk-spec\"><strong>Bulk Import Rules:</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>Append (Default)</strong>: Identical Pokémon are merged by adding to stock count instead of duplicating.</li>\n            <li><strong>Replace (Overwrite)</strong>: Clears existing items in the target list before importing.</li>\n            <li><strong>Auto-Exclude Mythicals</strong>: Untradable Mythical Pokémon are automatically skipped (except Meltan & Melmetal).</li>\n          </ul>\n        </li>\n        <li data-help-item=\"qr-limit\"><strong>Unlimited List, 81+ Cloud QR & \"Pause\":</strong> No registration limit. Offline QR holds up to <strong>80 Pokémon (65 recommended)</strong>. For <strong>81+ Pokémon (or when Link QR mode is ON)</strong>, log in to the server in Settings to share a compact link QR; partner wishes arrive in your inbox (Settings: revoke QRs, mark inbox read/delete). Use \"Pause\" to exclude items without deleting them. Logged out, the offline QR works as before.</li>\n      \n        <li data-help-item=\"costume-bg-images\"><strong>Costume &amp; Background Images:</strong> Costumes and backgrounds can be picked from the catalog (you can choose without loading it). For ones not in the catalog, add an image from \"Advanced (optional)\" at the bottom of the single add/edit screen. In the same place, \"🤖 Read from image\" lets you send the instructions to an AI app and import the returned ZIP file (entry details + cropped images), check it, and register. Saved backgrounds render across the full card on lists, tiles, catalog, guest view, and deal board.Pokémon image display can be switched with “Show Pokémon images” in Settings (silhouettes by default). In the import preview and on the guest screen, tapping “Show images” turns on both Pokémon image display and the costume/background catalog so images appear. In Settings the two switches are linked: turning the catalog on also turns Pokémon images on, and turning Pokémon images off also turns the catalog off.</li>\n      \n        <li data-help-item=\"bulk-wizard-v138\"><strong>How the Add Screens Work:</strong> \"📷 Build from a list image\" follows the numbered steps <strong>0. Prepare images → 1. Choose images → 2. Read (log in the first time) → 3. Check and register</strong>; contents appear automatically after pasting (candidates do not have to be chosen; AI reading can be wrong, so check before importing). If you have no AI app, the dashed box leads directly to \"📝 Tap to add many\" and \"📷 Add from a GO screenshot\". \"📷 GO Screenshot\" guides you through <strong>1. Pick → 2. Crop → 3. Save</strong> (grid columns and Offer/Want target remain adjustable after picking).</li>\n      </ul>\n                "
    },
    {
      "id": "sec3",
      "num": "03",
      "title": "Pre-Event Prep (Paper Board, Offline, Practice)",
      "html": "\n      <ol class=\"help-ol\">\n        <li data-help-item=\"paper-board\"><strong>Create a Paper Board (PDF / PNG)</strong><br>Open from \"🖨️ Paper Board\" next to the QR count meter on the list screen. For PDFs, choose <strong>any target page count (1–20 pages)</strong> or \"Readable Multi-Page\" (PNG always fits on 1 sheet). Supports A4 / B5 / Letter paper sizes, your Pokémon List QR code, optional notes, and automatic shortest expiry (<code>EXP YYYY-MM-DD</code>) for cloud QRs (hidden for pure offline QRs). While logged in to the server, you can choose an expiry per QR (6h–30d, default 7d) and receive partner requests in your inbox — turn receiving OFF or use a short expiry before sharing publicly.<br><strong>How to print:</strong> Tap “Make printing paper (PDF)”, then open the saved PDF and print it at home. PDF is also recommended for convenience-store printing; PNG is recommended for sending as a photo. If unsure, just tap the button — detailed settings do not need changing. Your registered list is not erased on this screen, and printing does not start here.</li>\n        <li data-help-item=\"install\"><strong>Open in Standard Browser & \"Add to Home Screen\"</strong><br>In-app browsers (LINE, Campfire) or Private mode may clear data. Open in <strong>Safari</strong> (iPhone) or <strong>Chrome</strong> (Android) and add to Home Screen.</li>\n        <li data-help-item=\"backup\"><strong>Save a Backup via \"Export JSON\"</strong><br>Your lists sync automatically while logged in, but a backup is a manual snapshot and is not saved automatically. Save up to 5 labeled sets via \"☁️ Cloud Backup (Server · 5 Slots)\" in Settings and restore with \"Lists only\" mode to keep your profile and history intact. For an on-device copy, use Settings → \"Export JSON\" (*contains Trainer Name & Friend Code; do not share). While logged in, JSON import, clearing lists, loading sample data, and backup restore are also saved to the server and reflected on your other devices. Cloud backups are limited to about 1.9MB.</li>\n        <li data-help-item=\"precache\"><strong>Pre-cache Images on Wi-Fi</strong><br>Tap Settings → \"📦 Pre-cache Registered Pokémon Images\" so icons load even with zero signal.</li>\n        <li data-help-item=\"test-mode\"><strong>Practice with Test / Rehearsal Mode</strong><br>Enable “Test &amp; Rehearsal Tools” in Settings to try Guest Preview and sample data before the event. Turn it OFF at the venue for a cleaner screen.</li>\n      <li data-help-item=\"update\"><strong>Check for Updates</strong><br>Use Settings → \"🔍 Check for Updates\". Updating or Force Refreshing Cache never deletes your lists, history, or cached images.</li>\n      \n        \n      </ol>\n                "
    },
    {
      "id": "sec4",
      "num": "04",
      "title": "At the Venue (Show → Negotiate → Deal)",
      "html": "\n      <ul class=\"help-list\">\n        <li data-help-item=\"catalog\"><strong>1. 📖 Trade Catalog (1 Phone / Main):</strong> Open \"📖 Trade Catalog\" in the header to show your list in your partner's language. Host language defaults to system language in Settings; partner language can be switched in Settings, Negotiation, Trade Catalog, and QR Approach. Tap cards to review and check, then tap \"🤝 Trade Board\" at the bottom.</li>\n        <li data-help-item=\"qr-approach\"><strong>2. 🖨️ Paper Board & 📱 Approach QR (Events / Multi-Partner):</strong> When a partner scans your QR, your list opens in their phone's language (guests can switch multiple hosts via tabs). With Cloud Sync ON, partners can tap \"📤 Send to Host\" to deliver directly to your inbox (with 🔔 Web Push alerts even while using other apps); tap \"🔄 Check Inbox\" to import. Offline, scan via \"📷 Scan Return QR\". Best mutual matches auto-rank at the top; tap \"🤝 Open Trade Board\" to negotiate.</li>\n        <li data-help-item=\"board-lock\"><strong>3. Trade Board & Accidental-Tap Lock:</strong> Tap \"↻ 180°\" at the top to flip for your partner. In GUEST view, deal confirmation and host-side edits are automatically locked.</li>\n        <li data-help-item=\"after-deal\"><strong>4. After a Deal:</strong> Tapping \"🤝 Agree & Complete Trade\" reduces Offer stock by 1 and opens the private Friend Exchange screen (Code & QR) plus Pokémon GO search copy. You can undo mistakes from History (\"↩ Undo (Stock +1)\").</li>\n      \n        <li data-help-item=\"host-to-guest-v138\"><strong>Scan Another Host QR In-App (Auto-Match):</strong> Tap “📷 Scan List QR” in the Requests tab to switch into Guest mode inside the same PWA and auto-match with your local list via a result popup (with Undo). After closing back to Host mode, tap “👤 Host Lists (N)” to resume without rescanning.</li>\n      </ul>\n                "
    },
    {
      "id": "sec5",
      "num": "05",
      "title": "🔒 Data Privacy & Safety",
      "html": "\n      <ul class=\"help-list\">\n        <li data-help-item=\"local-only\"><strong>Local-Only Storage (No Server):</strong> Lists, profile, and history are stored solely in your phone's browser. No server uploads or analytics. QRs contain only Pokémon data—never your Trainer Name or Friend Code. Trainer Name and Friend Code are optional (if left blank, the code display screen is hidden).</li>\n        <li data-help-item=\"host-id\"><strong>Preventing Mix-ups in Crowds:</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>HostID</strong>: A random 8-character ID at the bottom of Settings (not personal info). Prevents scanning another host's Return QR by mistake.</li>\n            <li><strong>Snapshot Protection</strong>: Keeps your last 10 QR list snapshots locally (plus up to 5 protected printed-board snapshots) so later edits never misalign incoming Return QRs.</li>\n          </ul>\n        </li>\n        <li data-help-item=\"mic-cam\"><strong>Microphone & Camera:</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>Voice Input</strong>: Uses your OS's built-in dictation only; no audio is recorded or uploaded.</li>\n            <li><strong>Camera</strong>: Used solely for QR scanning; video is never saved or transmitted.</li>\n          </ul>\n        </li>\n        <li data-help-item=\"external-comm\"><strong>When External Network Is Used:</strong>\n          <ul class=\"help-sublist\">\n            <li><strong>\"Translate\" Button</strong>: Sends only the typed phrase to MyMemory free translation API. Do not enter personal info (preset phrases work offline).</li>\n            <li><strong>\"Open in Google Translate\"</strong>: Opens Google Translate in a new tab.</li>\n            <li><strong>Costume &amp; Location Name List (Text Only)</strong>: Fetches text-only costume &amp; location names when online to keep labels consistent (your list is never sent).</li>\n            <li><strong>Images / Update Check</strong>: Fetches Pokémon sprites and version info only (your list is never sent).</li>\n          </ul>\n        </li>\n      \n        <li data-help-item=\"cloudflare-privacy\"><strong>Shared Catalog, Cloud Sync &amp; Privacy:</strong> While Shared Catalog is OFF (default), costume and background images are not loaded and standard Pokémon art with text &amp; badges is shown (a text-only list of costume &amp; location names is fetched when online). Enabling Shared Catalog lets you browse and display costume &amp; background images with no personal server needed. When a partner opens a QR, text &amp; badges appear first and images load after they tap \"Load\", which also turns the catalog setting ON so images load automatically next time (can be turned off in Settings). Thai Pokémon names (1,008 species) work offline. Personal Cloud Sync (Cloudflare) is only needed for One-Way QR Inbox, 81+ Cloud QR, or your own original images (on-screen QR expiry set in Settings: 6h–7d, default 24h; printed board expiry chosen per export: 6h–30d, default 7d). API keys are excluded from QRs and JSON backups; you can change your <code>*.workers.dev</code> subdomain anytime in Cloudflare settings.</li>\n      \n        \n      \n      \n      <li data-help-item=\"unofficial-disclaimer\"><strong>Unofficial Fan Tool:</strong> PokéTrade Board is an independent, non-commercial fan-made tool. Pokémon, Pokémon GO, and related names and rights belong to The Pokémon Company, Nintendo, Creatures Inc., GAME FREAK inc., Scopely, and their respective owners.</li>\n      </ul>\n                "
    },
    {
      "id": "sec6",
      "num": "06",
      "title": "Troubleshooting (FAQ)",
      "html": "\n      <ul class=\"help-list\">\n        <li data-help-item=\"faq-qr-lang\"><strong>What language opens when an overseas trainer scans my Paper Board QR?</strong><br>It automatically opens in their phone's system language (7 supported languages; English fallback). They can also switch manually.</li>\n        <li data-help-item=\"faq-ios-diff\"><strong>Any difference between iPhone and Android?</strong><br>Core features are identical, except for Web Push requirements: Android works in standard Chrome (or installed PWA), while iPhone/iPad requires opening the app from the Home Screen PWA icon (Safari Share → Add to Home Screen; Android: Chrome menu → Install App).</li>\n        <li data-help-item=\"faq-lost\"><strong>My data disappeared</strong><br>You may have opened an in-app browser, Private mode, or cleared browser site data. Open in your normal browser and restore via Settings → \"Import JSON\".</li>\n        <li data-help-item=\"faq-stock\"><strong>Out-of-stock or deleted Pokémon in Requests</strong><br>Stock updates reflect in real time across all requests. Tap \"Browse Catalog\" on the detail screen to offer an alternative.</li>\n        <li data-help-item=\"faq-scan\"><strong>Camera cannot scan QR</strong><br>Check browser camera permission. In dark areas or glare, lowering the other phone's screen brightness slightly helps.</li>\n        <li data-help-item=\"faq-guest-offline\"><strong>Partner has no signal to open QR</strong><br>Initial load requires internet. Switch to \"📖 Trade Catalog\" on your own phone to proceed completely offline.</li>\n        <li data-help-item=\"faq-update\"><strong>Update button does not change version</strong><br>Try Settings → \"🔄 Force Refresh Cache\". Your lists and history will not be deleted.</li>\n      </ul>\n                "
    }
  ]
};

const HELP_CACHE_PREFIX = 'poketrade-help-';
const HELP_VERSION_TAG = APP_PROTO_TAG ? `${APP_VERSION}-${APP_PROTO_TAG}` : APP_VERSION;
const HELP_CACHE_NAME = `${HELP_CACHE_PREFIX}v${HELP_VERSION_TAG}`;

export class HelpUI {
  constructor({ store, onOpenHostMode, syncModalLock }) {
    this.store = store;
    this.onOpenHostMode = typeof onOpenHostMode === 'function' ? onOpenHostMode : (() => {});
    this.syncModalLock = syncModalLock;
    this.lang = 'ja';
    this.activeTab = 'tutorial';
    this.tutStep = 0;
    this._guideLang = null;
    this._helpMemCache = new Map();
    this._helpCachePruned = false;
    this._focusTimer = null;
    this._bindEvents();
    this._pruneOldHelpCaches();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  openHostHelp({ lang = 'ja', tab = 'guide', sectionId = null, itemId = null } = {}) {
    this.lang = lang || 'ja';
    this.activeTab = tab === 'tutorial' ? 'tutorial' : 'guide';
    this.tutStep = 0;
    let sec = sectionId;
    let item = itemId;
    if (typeof sec === 'string' && sec.includes('#')) {
      const parts = sec.split('#');
      sec = parts[0] || null;
      if (!item) item = parts[1] || null;
    }

    this._renderHostHelpChrome();
    this._renderTutorialStep();
    this._applyActiveTab();

    const modal = this._el('#modal-help');
    modal.hidden = false;
    this.syncModalLock();

    this._loadAndRenderGuide({
      sec: this.activeTab === 'guide' ? sec : null,
      item: this.activeTab === 'guide' ? item : null,
      resetScroll: this.activeTab === 'guide' && !sec
    });
  }

  openGuestHelp(lang = 'en', { isPreview = false } = {}) {
    const gLang = lang || 'en';
    this._el('#guest-help-modal-title').textContent = t('guestHelpTitle', gLang);
    this._el('#guest-help-step-1-title').textContent = t('guestHelpStep1Title', gLang);
    this._el('#guest-help-step-1-body').textContent = t('guestHelpStep1Body', gLang);
    this._el('#guest-help-step-2-title').textContent = t('guestHelpStep2Title', gLang);
    this._el('#guest-help-step-2-body').textContent = t('guestHelpStep2Body', gLang);
    this._el('#guest-help-step-3-title').textContent = t('guestHelpStep3Title', gLang);
    this._el('#guest-help-step-3-body').textContent = t('guestHelpStep3Body', gLang);
    [1, 2, 3].forEach((n) => {
      const wrap = this._el(`#guest-help-step-${n}-chips`);
      if (!wrap) return;
      const list = String(t(`guestHelpStep${n}Chips`, gLang) || '').split('|').map((s) => s.trim()).filter(Boolean);
      wrap.innerHTML = list.map((c) => `<span class="tut-chip guest-help-chip">${c}</span>`).join('');
    });
    const ghCta = this._el('#guest-help-host-cta');
    if (ghCta) ghCta.hidden = Boolean(isPreview);
    const ghDesc = this._el('#guest-help-host-desc');
    if (ghDesc) ghDesc.textContent = t('guestBecomeHostDesc', gLang);
    const ghBtn = this._el('#btn-guest-help-become-host');
    if (ghBtn) ghBtn.textContent = t('btnGuestBecomeHost', gLang);
    this._el('#btn-guest-help-done').textContent = t('btnClose', gLang);
    this._el('#modal-guest-help').hidden = false;
    this.syncModalLock();
  }

  closeHostHelp() {
    const modal = this._el('#modal-help');
    if (!modal.hidden) {
      modal.hidden = true;
      this.store.markTutorialSeen();
      this.syncModalLock();
    }
  }

  closeGuestHelp() {
    const modal = this._el('#modal-guest-help');
    if (!modal.hidden) {
      modal.hidden = true;
      this.syncModalLock();
    }
  }

  _renderHostHelpChrome() {
    const lang = this.lang;
    this._el('#help-modal-title').textContent = t('helpModalTitle', lang);
    this._el('#tab-help-tutorial').textContent = t('helpTabTutorial', lang);
    this._el('#tab-help-guide').textContent = t('helpTabGuide', lang);
    const notice = this._el('#help-ja-preview-notice');
    if (notice) {
      notice.hidden = true;
    }
  }

  _applyActiveTab() {
    const isTut = this.activeTab === 'tutorial';
    this._el('#tab-help-tutorial').classList.toggle('is-active', isTut);
    this._el('#tab-help-guide').classList.toggle('is-active', !isTut);
    this._el('#help-panel-tutorial').hidden = !isTut;
    this._el('#help-panel-guide').hidden = isTut;
  }

  _renderTutorialStep() {
    const lang = this.lang;
    const step = this.tutStep;
    const steps = [
      { title: t('tutStep1Title', lang), body: t('tutStep1Body', lang), chips: t('tutStep1Chips', lang), svg: getTutorialSvg(0, lang) },
      { title: t('tutStep2Title', lang), body: t('tutStep2Body', lang), chips: t('tutStep2Chips', lang), svg: getTutorialSvg(1, lang) },
      { title: t('tutStep3Title', lang), body: t('tutStep3Body', lang), chips: t('tutStep3Chips', lang), svg: getTutorialSvg(2, lang) }
    ];
    const cur = steps[step];

    const svgWrap = this._el('#tutorial-svg-wrap');
    svgWrap.innerHTML = cur.svg;
    this._el('#tutorial-step-title').textContent = cur.title;
    this._el('#tutorial-step-body').textContent = cur.body;
    const chipsWrap = this._el('#tutorial-chips');
    if (chipsWrap) {
      const chipList = String(cur.chips || '').split('|').map((s) => s.trim()).filter(Boolean);
      chipsWrap.innerHTML = chipList
        .map((c) => `<span class="tut-chip">${c}</span>`)
        .join('');
    }
    this._el('#tutorial-dots').innerHTML = steps
      .map((_, i) => `<span class="tut-dot ${i === step ? 'is-active' : ''}"></span>`)
      .join('');

    this._el('#btn-tut-skip').textContent = t('btnSkip', lang);
    const prevBtn = this._el('#btn-tut-prev');
    prevBtn.textContent = t('btnPrev', lang);
    prevBtn.hidden = step === 0;

    const nextBtn = this._el('#btn-tut-next');
    nextBtn.textContent = step === steps.length - 1 ? t('btnStartNow', lang) : t('btnNext', lang);

    const fullHelpBtn = this._el('#btn-tut-open-guide');
    if (fullHelpBtn) {
      fullHelpBtn.textContent = t('btnOpenFullHelp', lang);
      fullHelpBtn.hidden = step !== steps.length - 1;
    }
  }

  async _fetchHelpPack(lang) {
    if (lang === 'ja') return { data: { quick: QUICK_HELP_JA, sections: HELP_SECTIONS_JA }, fallback: false };
    if (lang === 'en') return { data: HELP_EN_BUILTIN, fallback: false };
    if (this._helpMemCache.has(lang)) {
      return { data: this._helpMemCache.get(lang), fallback: false };
    }
    const url = `./data/help/${encodeURIComponent(lang)}.json`;
    try {
      const verTag = encodeURIComponent(HELP_VERSION_TAG);
      this._pruneOldHelpCaches();
      const cacheUrl = `${url}?v=${verTag}`;
      const revalidateInBg = async () => {
        try {
          const freshRes = await fetch(cacheUrl, { cache: 'no-cache' });
          if (!freshRes.ok) return;
          const freshClone = freshRes.clone();
          const freshJson = await freshRes.json();
          const prevSerialized = JSON.stringify(this._helpMemCache.get(lang) || null);
          const nextSerialized = JSON.stringify(freshJson);
          this._helpMemCache.set(lang, freshJson);
          if ('caches' in window) {
            const cache = await caches.open(HELP_CACHE_NAME);
            await cache.put(cacheUrl, freshClone).catch(() => {});
          }
          if (prevSerialized !== nextSerialized && typeof this._onHelpUpdated === 'function') {
            this._onHelpUpdated(lang);
          }
        } catch {}
      };
      if ('caches' in window) {
        const cache = await caches.open(HELP_CACHE_NAME);
        const cached = await cache.match(cacheUrl);
        if (cached) {
          const json = await cached.json();
          this._helpMemCache.set(lang, json);
          revalidateInBg();
          return { data: json, fallback: false };
        }
      }
      const res = await fetch(cacheUrl, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const clone = res.clone();
      const json = await res.json();
      this._helpMemCache.set(lang, json);
      if ('caches' in window) {
        const cache = await caches.open(HELP_CACHE_NAME);
        cache.put(cacheUrl, clone).catch(() => {});
      }
      return { data: json, fallback: false };
    } catch {
      return { data: HELP_EN_BUILTIN, fallback: true };
    }
  }

  _pruneOldHelpCaches() {
    if (this._helpCachePruned || !('caches' in window)) return;
    this._helpCachePruned = true;
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith(HELP_CACHE_PREFIX) && k !== HELP_CACHE_NAME)
          .map((k) => caches.delete(k).catch(() => {}))
      ))
      .catch(() => {});
  }

  _onHelpUpdated(lang) {
    if (!lang) return;
    const modal = this._el('#modal-help');
    const isVisibleGuide = Boolean(modal && !modal.hidden && this.activeTab === 'guide' && this.lang === lang);
    if (!isVisibleGuide) {
      if (this._guideLang === lang) this._guideLang = null;
      return;
    }
    const fresh = this._helpMemCache.get(lang);
    if (!fresh) return;
    const scrollBox = this._el('#help-body-scroll');
    const prevScrollTop = scrollBox ? scrollBox.scrollTop : 0;
    const openSecs = new Set(
      Array.from(document.querySelectorAll('#help-accordion-list .help-acc[open]'))
        .map((el) => el.dataset.helpSec)
        .filter(Boolean)
    );
    this._renderGuideData(fresh);
    if (openSecs.size > 0) {
      document.querySelectorAll('#help-accordion-list .help-acc').forEach((el) => {
        if (openSecs.has(el.dataset.helpSec)) el.open = true;
      });
    }
    if (scrollBox) scrollBox.scrollTop = prevScrollTop;
    this._guideLang = lang;
    const notice = this._el('#help-ja-preview-notice');
    if (notice) notice.hidden = true;
  }

  _ensureGuideRendered() {
    return this._loadAndRenderGuide();
  }

  _renderGuideData(data) {
    const quickBox = this._el('#help-quick-card');
    if (quickBox && data?.quick) {
      quickBox.innerHTML = `
        <div class="help-quick-title">${data.quick.title}</div>
        <ul class="help-quick-list">
          ${(data.quick.items || [])
            .map(
              (it) =>
                `<li><strong>${it.lead}</strong> <span class="help-quick-arrow">→</span> ${it.text}</li>`
            )
            .join('')}
        </ul>
      `;
    }

    const accWrap = this._el('#help-accordion-list');
    if (accWrap && Array.isArray(data?.sections)) {
      accWrap.innerHTML = data.sections.map(
        (sec) => `
          <details class="help-acc" data-help-sec="${sec.id}">
            <summary class="help-acc-summary">
              <span class="help-acc-num mono">${sec.num}</span>
              <span class="help-acc-title">${sec.title}</span>
              <span class="help-acc-chevron" aria-hidden="true">▾</span>
            </summary>
            <div class="help-acc-body">${sec.html}</div>
          </details>
        `
      ).join('');
    }
  }

  async _loadAndRenderGuide({ sec = null, item = null, resetScroll = false } = {}) {
    const reqLang = this.lang;
    const notice = this._el('#help-ja-preview-notice');
    if (this._guideLang !== reqLang) {
      const { data, fallback } = await this._fetchHelpPack(reqLang);
      if (this.lang !== reqLang) return;
      this._renderGuideData(data);
      this._guideLang = fallback ? null : reqLang;
      if (notice) {
        notice.hidden = !fallback;
        if (fallback) notice.textContent = t('helpOfflineFallbackNotice', reqLang);
      }
    } else if (notice) {
      notice.hidden = true;
    }

    const scrollBox = this._el('#help-body-scroll');
    if (sec) {
      this._openAndFocusSection(sec, item);
    } else if (resetScroll && scrollBox) {
      scrollBox.scrollTop = 0;
    }
  }

  _openAndFocusSection(sectionId, itemId = null) {
    if (this._focusTimer) {
      clearTimeout(this._focusTimer);
      this._focusTimer = null;
    }
    document.querySelectorAll('#help-accordion-list .is-focused-item').forEach((el) => {
      el.classList.remove('is-focused-item');
    });

    const items = Array.from(document.querySelectorAll('#help-accordion-list .help-acc'));
    let targetSec = null;
    items.forEach((el) => {
      const match = el.dataset.helpSec === sectionId;
      el.open = match;
      el.classList.remove('is-focused');
      if (match) targetSec = el;
    });
    if (!targetSec) return;

    const targetItem = itemId
      ? targetSec.querySelector(`[data-help-item="${itemId}"]`)
      : null;

    if (targetItem) {
      targetItem.classList.add('is-focused-item');
      requestAnimationFrame(() => {
        targetItem.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      this._focusTimer = setTimeout(() => {
        targetItem.classList.remove('is-focused-item');
        this._focusTimer = null;
      }, 2400);
    } else {
      targetSec.classList.add('is-focused');
      requestAnimationFrame(() => {
        targetSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      this._focusTimer = setTimeout(() => {
        targetSec.classList.remove('is-focused');
        this._focusTimer = null;
      }, 1800);
    }
  }

  _bindEvents() {
    this._el('#btn-close-help').addEventListener('click', () => this.closeHostHelp());
    this._el('#tab-help-tutorial').addEventListener('click', () => {
      this.activeTab = 'tutorial';
      this.tutStep = 0;
      this._renderTutorialStep();
      this._applyActiveTab();
      const sb = this._el('#help-body-scroll');
      if (sb) sb.scrollTop = 0;
    });
    this._el('#tab-help-guide').addEventListener('click', () => {
      this.activeTab = 'guide';
      this._ensureGuideRendered();
      this._applyActiveTab();
      const sb = this._el('#help-body-scroll');
      if (sb) sb.scrollTop = 0;
    });

    this._el('#btn-tut-skip').addEventListener('click', () => this.closeHostHelp());
    this._el('#btn-tut-prev').addEventListener('click', () => {
      if (this.tutStep > 0) {
        this.tutStep--;
        this._renderTutorialStep();
      }
    });
    this._el('#btn-tut-next').addEventListener('click', () => {
      if (this.tutStep < 2) {
        this.tutStep++;
        this._renderTutorialStep();
      } else {
        this.closeHostHelp();
      }
    });
    this._el('#btn-tut-open-guide').addEventListener('click', () => {
      this.store.markTutorialSeen();
      this.activeTab = 'guide';
      this._ensureGuideRendered();
      this._applyActiveTab();
      const sb = this._el('#help-body-scroll');
      if (sb) sb.scrollTop = 0;
    });

    this._el('#btn-close-guest-help').addEventListener('click', () => this.closeGuestHelp());
    this._el('#btn-guest-help-become-host')?.addEventListener('click', () => this.onOpenHostMode());
    this._el('#btn-guest-help-done').addEventListener('click', () => this.closeGuestHelp());
  }
}
