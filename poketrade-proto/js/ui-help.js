// ==========================================================================
// PokéTrade Board — Integrated Help Modal, Refreshed 3-Step Intro & Guest Help
// Works 100% offline. Supports section & item-level jump (secX#itemY).
// ==========================================================================

import { t } from './i18n.js';

const TUTORIAL_SVGS = [
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="22" width="76" height="86" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="38" y="34" width="52" height="52" rx="4" fill="#ECE8DE" stroke="#14171F" stroke-width="1.5"/>
    <rect x="44" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="70" y="40" width="14" height="14" fill="#14171F"/>
    <rect x="44" y="66" width="14" height="14" fill="#14171F"/>
    <rect x="64" y="60" width="8" height="8" fill="#C81E2B"/>
    <rect x="76" y="72" width="8" height="8" fill="#14171F"/>
    <circle cx="64" cy="96" r="4" fill="#C81E2B"/>
    <path d="M114 65 L142 65" stroke="#0F766E" stroke-width="3" stroke-dasharray="5 4"/>
    <polygon points="142,59 152,65 142,71" fill="#0F766E"/>
    <rect x="160" y="28" width="76" height="32" rx="8" fill="#E0F7F4" stroke="#0F766E" stroke-width="2"/>
    <text x="198" y="48" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">CATALOG</text>
    <rect x="160" y="70" width="76" height="32" rx="8" fill="#FFF5D6" stroke="#B47B00" stroke-width="2"/>
    <text x="198" y="90" text-anchor="middle" font-size="11" font-weight="700" fill="#14171F">OFFLINE QR</text>
  </svg>`,
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#F6F4EE" stroke="#14171F" stroke-width="2"/>
    <rect x="26" y="20" width="74" height="90" rx="10" fill="#FFFFFF" stroke="#14171F" stroke-width="2"/>
    <rect x="35" y="31" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0F766E" stroke-width="1.5"/>
    <circle cx="44" cy="40" r="4" fill="#0F766E"/>
    <rect x="52" y="38" width="32" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="55" width="56" height="18" rx="4" fill="#E0F7F4" stroke="#0F766E" stroke-width="1.5"/>
    <circle cx="44" cy="64" r="4" fill="#0F766E"/>
    <rect x="52" y="62" width="28" height="4" rx="2" fill="#14171F"/>
    <rect x="35" y="81" width="56" height="18" rx="5" fill="#C81E2B"/>
    <text x="63" y="93" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">RETURN QR</text>
    <path d="M112 65 L146 65" stroke="#14171F" stroke-width="3"/>
    <polygon points="146,59 156,65 146,71" fill="#14171F"/>
    <rect x="164" y="22" width="70" height="86" rx="10" fill="#14171F"/>
    <rect x="174" y="34" width="50" height="48" rx="4" fill="#2A3142" stroke="#0F766E" stroke-width="2"/>
    <line x1="176" y1="58" x2="222" y2="58" stroke="#C81E2B" stroke-width="2"/>
    <text x="199" y="98" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">SCAN</text>
  </svg>`,
  `<svg viewBox="0 0 260 130" class="tut-svg" aria-hidden="true">
    <rect x="8" y="8" width="244" height="114" rx="12" fill="#0F172A" stroke="#14171F" stroke-width="2"/>
    <rect x="22" y="26" width="66" height="58" rx="8" fill="#1E293B" stroke="#F87171" stroke-width="2.5"/>
    <circle cx="55" cy="48" r="12" fill="#F87171" opacity="0.25" stroke="#F87171" stroke-width="1.5"/>
    <text x="55" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">HOST</text>
    <text x="108" y="61" text-anchor="middle" font-size="22" font-weight="900" fill="#6EE7B7">⇄</text>
    <rect x="128" y="26" width="66" height="58" rx="8" fill="#1E293B" stroke="#34D399" stroke-width="2.5"/>
    <circle cx="161" cy="48" r="12" fill="#34D399" opacity="0.25" stroke="#34D399" stroke-width="1.5"/>
    <text x="161" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">GUEST</text>
    <rect x="202" y="34" width="40" height="42" rx="8" fill="#FEF3C7" stroke="#FBBF24" stroke-width="2"/>
    <text x="222" y="60" text-anchor="middle" font-size="18">🤝</text>
    <rect x="22" y="93" width="220" height="20" rx="6" fill="#0F766E"/>
    <text x="132" y="106" text-anchor="middle" font-size="9" font-weight="700" fill="#FFFFFF">STOCK -1  ·  PRIVATE FRIEND CODE</text>
  </svg>`
];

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
    title: 'ざっくり仕組み（お店＝HOST と お客さん＝GUEST）',
    html: `
      <ul class="help-list">
        <li data-help-item="shop-guest"><strong>お店と客の関係でイメージ：</strong>あなたは<strong>「お店（HOST）」</strong>、交換相手は<strong>「お客さん（GUEST）」</strong>です。</li>
        <li data-help-item="two-modes"><strong>場面に合わせて3つの動線を使い分けられます（おすすめ順）：</strong>
          <ul class="help-sublist">
            <li><strong>① 📖 交換カタログ（スマホ1台・普段の主流）：</strong>目の前で見せる「タブレットメニュー」です。相手の操作不要・完全オフラインで最速スタートできます。</li>
            <li><strong>② 🖨️ 紙ボード印刷（大型イベント向け）：</strong>リスト画面の「🖨️ 印刷」からA4紙ボード（PDF/PNG）を作成できます。待ち時間や人混みでも複数人に同時アプローチでき、相手が撮ったQRから返送してもらえます。</li>
            <li><strong>③ 📱 声掛けQR（スマホ2台・予備動線）：</strong>紙ボードがない日に、相手が自分のスマホ・母国語でじっくり選びたいときに使います。返送QRを読み取ると条件が合う順に並びます。</li>
          </ul>
        </li>
        <li data-help-item="no-login"><strong>登録不要・完全ローカル：</strong>アカウント作成もサーバー保存もありません。トレーナー名やフレンドコードはQRに一切入らず、交換成立後の専用画面であなたのスマホにだけ表示されます。</li>
      </ul>
    `
  },
  {
    id: 'sec2',
    num: '02',
    title: 'リスト登録と一括追加のコツ',
    html: `
      <ul class="help-list">
        <li data-help-item="reg-methods"><strong>3つの登録方法：</strong>
          <ul class="help-sublist">
            <li><strong>＋追加：</strong>色違い・背景・キョダイマックス・特別わざ・在庫数・短いメモを細かく指定して1体ずつ登録します。</li>
            <li><strong>連続タップ追加（一括追加内）：</strong>人気の交換枠や検索結果からタップするだけでまとめて登録できます。</li>
            <li><strong>テキスト/CSV取込（一括追加内）：</strong>専用プロンプトをコピーし、手元のAIアプリ（ChatGPT、Gemini等）へボックスのスクショと一緒に渡してCSV化→貼り付けるだけで一気に登録できます（※個人情報や場所が写る部分はトリミング推奨）。</li>
          </ul>
        </li>
        <li data-help-item="bulk-spec"><strong>一括追加の仕様：</strong>
          <ul class="help-sublist">
            <li><strong>追加（デフォルト）：</strong>同じ条件のポケモンがすでに登録されている場合は、重複せず在庫数へ自動で合算されます。</li>
            <li><strong>差替え（上書き）：</strong>対象リストの既存データをすべて消去してから取り込みます。</li>
            <li><strong>幻ポケモンの自動除外：</strong>交換できない幻のポケモンは自動で除外されます（交換可能なメルタン・メルメタルを除く）。</li>
          </ul>
        </li>
        <li data-help-item="qr-limit"><strong>QR上限と「一時OFF」：</strong>1枚のQRに安定して入る目安は<strong>合計65体（最大80体）</strong>です。今回は出さないポケモンは削除せず<strong>「一時OFF」</strong>にすると、リストへ残したままQR対象から外せます（「出せる」の在庫0も自動でQR対象外になります）。</li>
      </ul>
    `
  },
  {
    id: 'sec3',
    num: '03',
    title: 'イベント前の準備（オフライン対策・データ保護）',
    html: `
      <p class="help-lead">会場の電波混雑やデータ消失を防ぐため、出発前にWi-Fi環境で次の4つを済ませておくと安心です。</p>
      <ol class="help-ol">
        <li data-help-item="install"><strong>必ず通常のブラウザで開き、「ホーム画面に追加」する</strong><br>
          LINE や Campfire などのアプリ内ブラウザや、シークレットモードで開くとデータが消えやすいため、iPhone は <strong>Safari</strong>、Android は <strong>Chrome</strong> で開いてホーム画面へ追加します。<br>
          ・<strong>iPhone（Safari）：</strong>画面下の<strong>共有アイコン（四角に上矢印 ↑）</strong> → <strong>「ホーム画面に追加」</strong> → 右上の<strong>「追加」</strong>を押します（※LINE や Campfire 等から開いた場合は、先に「Safari で開く」を選んでください）。Safari のタブだけで7日以上開かないと iOS の仕様でデータが消えることがありますが、ホーム画面アプリから使うと消えにくくなります。<br>
          ・<strong>Android（Chrome）：</strong>右上の<strong>メニュー（︙）</strong> → <strong>「アプリをインストール（またはホーム画面に追加）」</strong>を押します（設定タブに表示される<strong>「📲 ホーム画面へインストール」</strong>ボタンからも追加できます）。Chrome で登録したリストはそのまま引き継がれます。
        </li>
        <li data-help-item="backup"><strong>「JSON書き出し」で控えを保存する</strong><br>
          データは端末内だけに保存されるため、登録が増えたら<strong>設定タブ →「JSON書き出し」</strong>でバックアップを保存しておきます（※書き出したファイルにはトレーナー名やフレンドコードも含まれるため、他人には渡さないでください）。
        </li>
        <li data-help-item="precache"><strong>Wi-Fiでポケモン画像を事前保存する</strong><br>
          <strong>設定タブ →「📦 登録ポケモンの画像を事前保存」</strong>を押しておくと、会場が完全圏外でも画像付きで表示されます。
        </li>
        <li data-help-item="update"><strong>アプリの最新版を確認する</strong><br>
          <strong>設定タブ →「🔍 更新を確認」</strong>から最新版のチェックとアップデートができます。<strong>アップデートや「キャッシュ強制更新」を押しても、登録リスト・履歴・保存済み画像は消えません。</strong>
        </li>
      </ol>
    `
  },
  {
    id: 'sec4',
    num: '04',
    title: '会場での使い方（声掛け〜交渉・成立）',
    html: `
      <ul class="help-list">
        <li data-help-item="qr-approach"><strong>QR声掛けのコツ：</strong>ヘッダーの<strong>「QR声掛け」</strong>を押し、相手の言語を選ぶだけで挨拶とメニューのQRを出せます。<strong>QRをタップすると全画面拡大</strong>できるため、少し離れた相手や複数人へ同時に読み取ってもらえます。返送QRは<strong>「リクエスト」タブ →「📷 ゲストQR読取」</strong>で何人分でも先にまとめてスキャンでき、マッチ度が高い相手から交渉を始められます。もし相手が初回×圏外でQRを開けない場合は、QR画面下の<strong>「📖 1台で見せる（交換カタログ）」</strong>からすぐ1台運用へ切り替えられます。</li>
        <li data-help-item="catalog"><strong>交換カタログ（1台運用）のコツ：</strong>ヘッダーの<strong>「交換カタログ」</strong>を開くと相手の言語でメニューが表示されます。カードをタップして詳細を確認・チェックし、下の<strong>「🤝 交換ボードへ」</strong>を押すとそのまま交渉へ進めます。</li>
        <li data-help-item="board-lock"><strong>交換ボードでの交渉と誤操作ロック：</strong>上部の<strong>「↻ 180°」</strong>を押すと相手向きに反転します。相手表示（GUEST）の間は、誤って成立ボタンを押したりホスト側のポケモンを変えたりできないよう自動でロックされます。日本語同士など同じ言語で使うときは、右上の<strong>「HOST ⇄ GUEST」</strong>ボタン（または「↻ 180°」）でホスト操作へ戻せます。下部の<strong>クイック返答・定型フレーズ・簡易翻訳</strong>で、言葉が通じなくても条件確認がスムーズです。</li>
        <li data-help-item="after-deal"><strong>成立後の処理：</strong><strong>「🤝 合意して交換成立」</strong>を押すと出せる側の在庫が自動で1減り、<strong>非公開のフレンド交換画面（コード＆QR）</strong>をそのまま提示できます。間違えて確定したときは履歴から<strong>「↩ 取り消し（在庫+1）」</strong>で元に戻せます。同じ相手と続けて2体目を交渉したいときは<strong>「続けて交渉」</strong>が使えます。</li>
      </ul>
    `
  },
  {
    id: 'sec5',
    num: '05',
    title: '🔒 データの扱いと安全性',
    html: `
      <ul class="help-list">
        <li data-help-item="local-only"><strong>データはお使いのスマホの中だけ（外部保存なし）：</strong>登録リスト・プロフィール・交換履歴はすべてお使いのスマホ（ブラウザ内）だけに保存され、運営サーバーへの送信やアクセス解析は一切ありません。声掛けQR・返送QRに入るのはポケモンの条件と識別番号だけで、トレーナー名やフレンドコードはQRにもURLにも含まれません。</li>
        <li data-help-item="host-id"><strong>たくさんの人がいる会場でも混ざらない仕組み：</strong>
          <ul class="help-sublist">
            <li><strong>お店ごとの識別番号（HostID）：</strong>設定画面の一番下にあるランダムな8桁の英数字です（個人を特定する情報ではありません）。お店とお客さんのQR同士を照合するため、<strong>別の人の返送QRをうっかり読み取っても自動で弾きます。</strong></li>
            <li><strong>メニュー変更のズレ防止：</strong>QRを見せた時点のリストの控えを直近10回分だけスマホ内に記憶しています。あとからリストを編集しても、時間差で戻ってきた注文票とポケモンが取り違えられることはありません。</li>
          </ul>
        </li>
        <li data-help-item="mic-cam"><strong>マイク（音声入力）とカメラについて：</strong>
          <ul class="help-sublist">
            <li><strong>音声入力：</strong>スマホにもともと入っている音声入力機能（iPhone / Android の機能）を使って文字にしています。<strong>PokéTrade が声を録音・保存したり外部へ送ったりすることは一切ありません。</strong>（※文字変換の処理はスマホ本体の機能側が担当するため、端末設定によっては通信が必要になり、圏外では使えないことがあります）</li>
            <li><strong>カメラ：</strong>QRコードを読み取るためだけに使い、映像の保存や外部送信は一切行いません。</li>
          </ul>
        </li>
        <li data-help-item="external-comm"><strong>例外的に外部と通信する場面：</strong>
          <ul class="help-sublist">
            <li><strong>「翻訳」ボタンを押したとき：</strong>入力した文章だけが外部の無料翻訳サービス（MyMemory）へ送られます。<strong>トレーナー名やフレンドコードなど個人情報は入力しないでください</strong>（定型フレーズは内蔵のため通信しません）。</li>
            <li><strong>「Google翻訳で開く」を押したとき：</strong>外部の Google 翻訳ページを別タブで開きます。</li>
            <li><strong>画像表示・事前保存／更新確認：</strong>ポケモン画像や最新版の有無だけを取得します（あなたのリスト内容は一切送られません）。</li>
            <li><strong>一括追加のAIプロンプト：</strong>アプリからスクショを送信する機能ではなく、プロンプトをコピーしてご自身のAIアプリで使う仕組みです。</li>
          </ul>
        </li>
      </ul>
    `
  },
  {
    id: 'sec6',
    num: '06',
    title: '困ったとき（よくある質問・FAQ）',
    html: `
      <div class="help-faq-list">
        <div class="help-faq-item" data-help-item="faq-ios-diff">
          <div class="help-faq-q">Q. iPhone で Safari とホーム画面アプリのリストが違う／消えて見える</div>
          <div class="help-faq-a">A. iPhone では Safari 本体とホーム画面アプリの保存場所が別々になります。データが入っている側の<strong>設定タブ →「JSON書き出し」</strong>で保存し、使う側の<strong>「JSON読み込み」</strong>で移してください。</div>
        </div>
        <div class="help-faq-item" data-help-item="faq-lost">
          <div class="help-faq-q">Q. リストが消えてしまった原因は？</div>
          <div class="help-faq-a">A. 主な原因は「LINE 等のアプリ内ブラウザやシークレットモードで開いた」「ブラウザの履歴・サイトデータを消去した」「iPhone でホーム画面のアイコンを削除した」「Safari のタブだけで7日以上開かなかった」のいずれかです。普段はホーム画面アプリから使い、定期的な JSON 書き出しをおすすめします。</div>
        </div>
        <div class="help-faq-item" data-help-item="faq-stock">
          <div class="help-faq-q">Q. 相手が選んだポケモンがすでに「在庫切れ・削除済み」だった</div>
          <div class="help-faq-a">A. 時間差で他の人と交換済みになっても、詳細画面や交換ボードに赤枠の案内が出ます。その場の<strong>「📖 カタログで別候補を見る」</strong>や終了済みメッセージの提示で、スムーズに別提案へ切り替えられます。</div>
        </div>
        <div class="help-faq-item" data-help-item="faq-scan">
          <div class="help-faq-q">Q. 返送QRのスキャンで「別ホスト」「古いリスト」と出た</div>
          <div class="help-faq-a">A. 別の人向けのQRを読んだか、リスト更新が10回以上前の古いQRです。最新の「QR声掛け」をもう一度読み取ってもらってください。</div>
        </div>
        <div class="help-faq-item" data-help-item="faq-guest-offline">
          <div class="help-faq-q">Q. ゲスト側が会場の電波不足でQRページを開けない</div>
          <div class="help-faq-a">A. 初めて開く1回目だけは最低限の通信が必要です。開けない場合は、QR画面下の<strong>「📖 1台で見せる（交換カタログ）」</strong>からあなたのスマホ1台運用へ切り替えてください。なお、イベント前に電波がある場所で1度でもURLを開いておけば、以降は完全圏外でも誰のQRでも開けます。</div>
        </div>
        <div class="help-faq-item" data-help-item="faq-update">
          <div class="help-faq-q">Q. 全画面アプリで最新版や図鑑が反映されない</div>
          <div class="help-faq-a">A. オンライン環境で<strong>設定タブ →「🔍 更新を確認」</strong>からアップデートしてください。それでも表示が変わらないときは<strong>「🔄 キャッシュ強制更新」</strong>を1回押します（リストや画像は消えません）。</div>
        </div>
      </div>
    `
  }
];

export class HelpUI {
  constructor({ store, syncModalLock }) {
    this.store = store;
    this.syncModalLock = syncModalLock;
    this.lang = 'ja';
    this.activeTab = 'tutorial';
    this.tutStep = 0;
    this._guideRendered = false;
    this._focusTimer = null;
    this._bindEvents();
  }

  _el(sel) {
    return document.querySelector(sel);
  }

  openHostHelp({ lang = 'ja', tab = 'guide', sectionId = null, itemId = null } = {}) {
    this.lang = lang || 'ja';
    this.activeTab = tab === 'tutorial' ? 'tutorial' : 'guide';
    if (tab === 'tutorial') {
      this.tutStep = 0;
    }
    let sec = sectionId;
    let item = itemId;
    if (typeof sec === 'string' && sec.includes('#')) {
      const parts = sec.split('#');
      sec = parts[0] || null;
      if (!item) item = parts[1] || null;
    }

    this._renderHostHelpChrome();
    this._renderTutorialStep();
    this._ensureGuideRendered();
    this._applyActiveTab();

    const modal = this._el('#modal-help');
    modal.hidden = false;
    this.syncModalLock();

    if (this.activeTab === 'guide') {
      const scrollBox = this._el('#help-body-scroll');
      if (sec) {
        this._openAndFocusSection(sec, item);
      } else if (scrollBox) {
        scrollBox.scrollTop = 0;
      }
    }
  }

  openGuestHelp(lang = 'en') {
    const gLang = lang || 'en';
    this._el('#guest-help-modal-title').textContent = t('guestHelpTitle', gLang);
    this._el('#guest-help-step-1-title').textContent = t('guestHelpStep1Title', gLang);
    this._el('#guest-help-step-1-body').textContent = t('guestHelpStep1Body', gLang);
    this._el('#guest-help-step-2-title').textContent = t('guestHelpStep2Title', gLang);
    this._el('#guest-help-step-2-body').textContent = t('guestHelpStep2Body', gLang);
    this._el('#guest-help-step-3-title').textContent = t('guestHelpStep3Title', gLang);
    this._el('#guest-help-step-3-body').textContent = t('guestHelpStep3Body', gLang);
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
      notice.hidden = lang === 'ja';
      notice.textContent = t('helpJaPreviewNotice', lang);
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
      { title: t('tutStep1Title', lang), body: t('tutStep1Body', lang), svg: TUTORIAL_SVGS[0] },
      { title: t('tutStep2Title', lang), body: t('tutStep2Body', lang), svg: TUTORIAL_SVGS[1] },
      { title: t('tutStep3Title', lang), body: t('tutStep3Body', lang), svg: TUTORIAL_SVGS[2] }
    ];
    const cur = steps[step];

    this._el('#tutorial-svg-wrap').innerHTML = cur.svg;
    this._el('#tutorial-step-title').textContent = cur.title;
    this._el('#tutorial-step-body').textContent = cur.body;
    this._el('#tutorial-dots').innerHTML = steps
      .map((_, i) => `<span class="tut-dot ${i === step ? 'is-active' : ''}"></span>`)
      .join('');

    this._el('#btn-tut-skip').textContent = t('btnSkip', lang);
    const prevBtn = this._el('#btn-tut-prev');
    prevBtn.textContent = t('btnPrev', lang);
    prevBtn.hidden = step === 0;

    const nextBtn = this._el('#btn-tut-next');
    nextBtn.textContent = step === steps.length - 1 ? t('btnDone', lang) : t('btnNext', lang);

    const fullHelpBtn = this._el('#btn-tut-open-guide');
    if (fullHelpBtn) {
      fullHelpBtn.textContent = t('btnOpenFullHelp', lang);
      fullHelpBtn.hidden = step !== steps.length - 1;
    }
  }

  _ensureGuideRendered() {
    if (this._guideRendered) return;
    const quickBox = this._el('#help-quick-card');
    if (quickBox) {
      quickBox.innerHTML = `
        <div class="help-quick-title">${QUICK_HELP_JA.title}</div>
        <ul class="help-quick-list">
          ${QUICK_HELP_JA.items
            .map(
              (it) =>
                `<li><strong>${it.lead}</strong> <span class="help-quick-arrow">→</span> ${it.text}</li>`
            )
            .join('')}
        </ul>
      `;
    }

    const accWrap = this._el('#help-accordion-list');
    if (accWrap) {
      accWrap.innerHTML = HELP_SECTIONS_JA.map(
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
    this._guideRendered = true;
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
    this._el('#btn-guest-help-done').addEventListener('click', () => this.closeGuestHelp());
  }
}
