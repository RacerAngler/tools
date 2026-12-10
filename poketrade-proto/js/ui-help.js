// ==========================================================================
// PokéTrade Board — Integrated Help Modal, Refreshed 3-Step Intro & Guest Help
// Works 100% offline. Supports section & item-level jump (secX#itemY).
// ==========================================================================

import { t } from './i18n.js';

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
            <li><strong>② 🖨️ 紙ボード印刷（大型イベント・待ち時間）</strong>：リスト画面の「🖨️ 印刷」からA4紙ボード（PDF / PNG）を作成できます。人混みでも複数人に同時に見てもらい、QRから返送してもらえます。</li>
            <li><strong>③ 📱 声掛けQR（紙がない日・別言語の相手）</strong>：スマホにQRを表示し、相手のスマホでじっくり選んでもらいます。返送QRを読み取ると条件が合う順に自動で並びます。</li>
          </ul>
        </li>
        <li data-help-item="no-login"><strong>登録不要・7言語自動対応：</strong>アカウント作成やサーバー保存はありません。初回起動やゲストのQR読取時は、それぞれのスマホのシステム言語（対応7言語）が自動で適用されます。</li>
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
            <li><strong>＋追加</strong>：色違い・背景・キョダイマックス・特別わざ・在庫数・短いメモを指定して1体ずつ登録します。「その他／お任せ」枠に1行メモを添えることもできます。</li>
            <li><strong>連続タップ追加（一括追加内）</strong>：人気の交換枠や検索結果からタップだけでまとめて登録できます。</li>
            <li><strong>テキスト / CSV取込（一括追加内）</strong>：専用プロンプトをコピーし、手元のAIアプリ（ChatGPT・Gemini等）へボックスのスクショと一緒に渡してCSV化→貼り付けるだけで一気に登録できます（※個人情報や場所が写る部分は隠してご利用ください）。</li>
          </ul>
        </li>
        <li data-help-item="bulk-spec"><strong>一括追加のルール：</strong>
          <ul class="help-sublist">
            <li><strong>追加（既定）</strong>：同じ条件のポケモンが既にある場合、重複せず在庫数へ自動で合算されます。</li>
            <li><strong>差替え（上書き）</strong>：対象リストの既存データをすべて消去してから取り込みます。</li>
            <li><strong>幻ポケモンの自動除外</strong>：交換できない幻のポケモンは自動で除外されます（メルタン・メルメタルを除く）。</li>
          </ul>
        </li>
        <li data-help-item="qr-limit"><strong>QR上限と「一時OFF」：</strong>1枚のQRに安定して入る目安は<strong>合計65体（最大80体）</strong>です。今回出さないポケモンは削除せず「一時OFF」にするとリストへ残したままQR対象から外せます（「出せる」の在庫0も自動で対象外）。登録が終わったら右上の<strong>「🖨️ 印刷」</strong>からそのまま紙ボード作成へ進めます。</li>
      </ul>
    `
  },
  {
    id: 'sec3',
    num: '03',
    title: 'イベント前の準備（紙ボード・オフライン対策・練習）',
    html: `
      <ol class="help-ol">
        <li data-help-item="paper-board"><strong>紙ボード（PDF / PNG）を作成する</strong><br>リスト画面の「🖨️ 印刷」または設定タブから作成できます。A4印刷・画像保存の両方に対応し、フリーワードや表示言語も選べます。</li>
        <li data-help-item="install"><strong>通常ブラウザで開き「ホーム画面に追加」する</strong><br>LINEやCampfireのアプリ内ブラウザやシークレットモードはデータが消えやすいため、iPhoneは<strong>Safari</strong>、Androidは<strong>Chrome</strong>で開いてホーム画面に追加しておきます。</li>
        <li data-help-item="backup"><strong>「JSON書き出し」で控えを保存する</strong><br>データは端末内だけに保存されるため、登録が増えたら設定タブ →「JSON書き出し」でバックアップを保存しておきます（※トレーナー名やフレンドコードも含まれるため他人と共有しないでください）。</li>
        <li data-help-item="precache"><strong>Wi-Fiでポケモン画像を事前保存する</strong><br>設定タブ →「📦 登録ポケモンの画像を事前保存」を押しておくと、会場が圏外でも画像付きで表示されます。</li>
        <li data-help-item="test-mode"><strong>テスト機能で事前練習する</strong><br>設定タブの「テスト・リハーサル機能」をONにすると、ゲスト画面テストやサンプルデータで事前練習できます。会場ではOFFにしておくと画面がすっきりします。</li>
        <li data-help-item="update"><strong>最新版を確認する</strong><br>設定タブ →「🔍 更新を確認」からアップデートできます。更新やキャッシュ強制更新を行っても、登録リスト・履歴・保存済み画像は消えません。</li>
      </ol>
    `
  },
  {
    id: 'sec4',
    num: '04',
    title: '会場での使い方（見せる〜交渉・成立）',
    html: `
      <ul class="help-list">
        <li data-help-item="catalog"><strong>① 📖 交換カタログ（スマホ1台・普段の主流）：</strong>ヘッダーの「📖 交換カタログ」を開くと相手言語でリストが表示されます。カードをタップして詳細確認・チェックし、画面下部の「🤝 交換ボードへ」を押すとそのまま交渉へ進めます。</li>
        <li data-help-item="qr-approach"><strong>② 🖨️ 紙ボード＆📱 声掛けQR（大型イベント・複数人）：</strong>紙ボードのQRやヘッダーの「QR声掛け」を相手が読み取ると、相手のスマホ言語でリストが開きます（ゲスト側は複数人のQRをタブで切り替えられます）。返送QRを「リクエスト」タブの「📷 ゲストQR読取」で読み取ると条件が合う順に並び、詳細画面下部の「🤝 交換ボードを開く」から交渉へ進めます。</li>
        <li data-help-item="board-lock"><strong>③ 交換ボードでの交渉と誤操作ロック：</strong>上部の「↻ 180°」を押すと相手向きに反転します。相手表示（GUEST）の間は、誤って成立ボタンを押したりホスト側のポケモンを変えたりできないよう自動でロックされます。</li>
        <li data-help-item="after-deal"><strong>④ 成立後の処理：</strong>「🤝 合意して交換成立」を押すと出せる側の在庫が自動で1減り、非公開のフレンド交換画面（コード＆QR）やポケモンGO検索コピーへ進めます。間違えて確定したときは履歴から「↩ 取り消し（在庫+1）」で元に戻せます。</li>
      </ul>
    `
  },
  {
    id: 'sec5',
    num: '05',
    title: '🔒 データの扱いと安全性',
    html: `
      <ul class="help-list">
        <li data-help-item="local-only"><strong>データはこのスマホ内だけ（外部保存なし）：</strong>登録リスト・プロフィール・交換履歴はすべてお使いのスマホ（ブラウザ内）だけに保存され、運営サーバーへの送信やアクセス解析は一切ありません。QRに入るのはポケモン情報のみで、トレーナー名やフレンドコードは含まれません。</li>
        <li data-help-item="host-id"><strong>会場で他の人と混ざらない仕組み：</strong>
          <ul class="help-sublist">
            <li><strong>識別番号（HostID）</strong>：設定画面最下部にあるランダムな8桁の英数字です（個人特定情報ではありません）。別の人の返送QRを誤って読み込むのを防ぎます。</li>
            <li><strong>メニュー変更のズレ防止</strong>：QR発行時のリスト控えを直近10回分だけ端末内に記憶しているため、後からリストを編集しても時間差で戻ってきた返送QRと取り違えません。</li>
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
            <li><strong>画像表示・事前保存／更新確認</strong>：ポケモン画像や最新版の有無のみを取得します（あなたのリスト内容は送信されません）。</li>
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
      <ul class="help-list">
        <li data-help-item="faq-qr-lang"><strong>紙ボードのQRを海外の人が撮ったら何語で開く？</strong><br>相手のスマホのシステム言語（対応7言語／非対応は英語）で自動的に開きます。画面上の言語メニューから手動切替もできます。</li>
        <li data-help-item="faq-ios-diff"><strong>iPhoneとAndroidで違いはある？</strong><br>どちらも同じように使えます。ホーム画面への追加手順のみ異なり、iPhoneはSafariの「共有 → ホーム画面に追加」、AndroidはChromeの「メニュー → アプリをインストール」から行えます。</li>
        <li data-help-item="faq-lost"><strong>データが消えてしまった</strong><br>アプリ内ブラウザやシークレットモードで開いた、またはブラウザの履歴・サイトデータを削除した可能性があります。通常ブラウザで開き、設定タブ →「JSON読み込み」からバックアップを復元してください。</li>
        <li data-help-item="faq-stock"><strong>在庫0や削除済みのポケモンがリクエストに出た</strong><br>他の人との交換で在庫が変動すると自動でリアルタイム反映されます。詳細画面の「カタログで別候補を見る」から別のポケモンを提案できます。</li>
        <li data-help-item="faq-scan"><strong>カメラでQRが読み取れない</strong><br>ブラウザのカメラ権限が許可されているか確認してください。暗い場所や画面反射がある場合は、相手の画面輝度を少し下げると読み取りやすくなります。</li>
        <li data-help-item="faq-guest-offline"><strong>相手が圏外でQRを開けない</strong><br>初回アクセス時のみ通信が必要です。相手が開けない場合は、ホスト側の「📖 交換カタログ」に切り替えてスマホ1台で進行してください。</li>
        <li data-help-item="faq-update"><strong>更新ボタンを押しても変わらない</strong><br>設定タブ →「🔄 キャッシュ強制更新」を試してください。登録データや履歴は消えません。</li>
      </ul>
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
    [1, 2, 3].forEach((n) => {
      const wrap = this._el(`#guest-help-step-${n}-chips`);
      if (!wrap) return;
      const list = String(t(`guestHelpStep${n}Chips`, gLang) || '').split('|').map((s) => s.trim()).filter(Boolean);
      wrap.innerHTML = list.map((c) => `<span class="tut-chip guest-help-chip">${c}</span>`).join('');
    });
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
    this._el('#btn-guest-help-done').addEventListener('click', () => this.closeGuestHelp());
  }
}
