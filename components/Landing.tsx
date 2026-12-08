"use client";
/** サービスページ（ログインしていないときのトップ） */

const INK = "#17191E", BLUE = "#2440D8", MUTE = "#5B5F68", BG = "#F5F4F0", G = "#1C6A3E", R = "#C0262D", O = "#E8743B";

function Logo({ light }: { light?: boolean }) {
  return (
    <a href="/" className="row" style={{ gap: 10, textDecoration: "none", color: light ? "#fff" : INK }}>
      <span style={{ width: 34, height: 34, borderRadius: 9, background: BLUE, color: "#fff", display: "grid", placeItems: "center", fontWeight: 800, fontSize: 12 }}>HRD</span>
      <span className="lp-logo-text" style={{ fontWeight: 700, fontSize: 15, whiteSpace: "nowrap" }}>HRD資金繰りクラウド</span>
    </a>
  );
}

function Mock() {
  const bars = [62, 70, 58, 74, 66, 88];
  return (
    <div className="lp-mock" aria-hidden="true">
      <div className="lp-mock-side">
        <div className="row" style={{ gap: 6 }}><span style={{ width: 20, height: 20, borderRadius: 6, background: BLUE, fontSize: 7, fontWeight: 800, display: "grid", placeItems: "center" }}>HRD</span><span style={{ fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" }}>資金繰りクラウド</span></div>
        <div className="lp-seg"><span className="on">予算</span><span>資金繰り</span></div>
        {["ダッシュボード", "予算"].map((t, i) => <span key={t} className={"lp-nav" + (i === 0 ? " on" : "")}>{t}</span>)}
        <span style={{ borderTop: "1px solid #2C2F37", margin: "6px 0" }} />
        {["書類フォルダ", "顧問先", "設定"].map((t) => <span key={t} className="lp-nav">{t}</span>)}
      </div>
      <div className="lp-mock-main">
        <div className="row" style={{ gap: 4 }}>{["7月", "8月", "9月", "10月"].map((m, i) => <span key={m} className={"lp-chip" + (i === 3 ? " on" : "")}>{m}</span>)}</div>
        <div className="lp-kpis">
          {[["売上", "42,677", "予算 +6.7%", G], ["売上総利益", "25,131", "予算 +12.6%", G], ["営業利益", "8,081", "予算 △3.2%", R], ["CF残高", "43,831", "前年 +4.1%", G]].map(([l, v, c, col], i) => (
            <div key={l} className="lp-kpi" style={{ animationDelay: `${0.5 + i * 0.12}s` }}>
              <span style={{ fontSize: 8, color: MUTE, fontWeight: 700 }}>{l}</span>
              <span style={{ fontSize: 15, fontWeight: 700 }}>{v}<span style={{ fontSize: 7, color: MUTE, marginLeft: 2 }}>千円</span></span>
              <span style={{ fontSize: 7, fontWeight: 700, color: col, background: col === G ? "#E3F3EA" : "#FCE8E8", borderRadius: 99, padding: "2px 5px", alignSelf: "flex-start" }}>{c}</span>
            </div>
          ))}
        </div>
        <div className="lp-panel">
          <span style={{ fontSize: 8, fontWeight: 700 }}>コメント</span>
          <span style={{ fontSize: 8, color: MUTE, lineHeight: 1.6 }}>売上は予算を上回り、粗利益率は58.9%。販管費が予算を超過し、営業利益は予算をわずかに下回った。</span>
        </div>
        <div className="lp-panel" style={{ flex: 1 }}>
          <span style={{ fontSize: 8, fontWeight: 700 }}>売上と原価</span>
          <div className="row" style={{ alignItems: "flex-end", gap: 8, height: 110, paddingTop: 6 }}>
            {bars.map((h, i) => (
              <div key={i} className="row" style={{ alignItems: "flex-end", gap: 2, flex: 1, height: "100%" }}>
                <span className="lp-bar" style={{ height: `${h}%`, background: i === 5 ? BLUE : "#AEBBF2", animationDelay: `${0.8 + i * 0.07}s` }} />
                <span className="lp-bar" style={{ height: `${h * 0.42}%`, background: i === 5 ? O : "#F3C9AE", animationDelay: `${0.85 + i * 0.07}s` }} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const TWO = [
  {
    tag: "予算管理", title: "予算と実績を、毎月の締めのたびに。", color: BLUE,
    items: [
      ["予算と前年同月を一度に比べる", "売上・総利益・営業利益・CF残高を、当月と累計で予算比・前年比で表示します。"],
      ["コメントは自動で下書き", "数字からコメントの下書きを作成。手を入れて保存すれば、役員への報告にそのまま使えます。"],
      ["次年度の予算は前期実績から", "前期の実績を読み込んで予算の土台を作成。月ごとに調整するだけです。"],
    ],
  },
  {
    tag: "資金繰り管理", title: "月末の残高を、先回りして。", color: G,
    items: [
      ["今月末・来月末の残高見込", "前月末の現預金に入金と支払、借入金の返済を加えて見通します。安全ラインまでの余裕もひと目で。"],
      ["営業・投資・財務に分けて", "入金と支払をキャッシュフローの区分ごとに集計。何にお金が出ていくのかがわかります。"],
      ["支払予定から振込データまで", "請求書を登録すれば支払予定に。承認したら全銀協形式の総合振込データを作成します。"],
    ],
  },
];

const STEPS = [
  ["連携", "マネーフォワード クラウドと連携。会計データを読み込みます。"],
  ["予算", "前期実績から予算を作成し、月ごとに調整します。"],
  ["登録", "請求書・立替経費をドロップ。支払予定に並びます。"],
  ["確認", "毎月、予算実績と残高の見通しを確認します。"],
  ["振込", "承認した支払をFBデータにして振り込みます。"],
];

export default function Landing() {
  return (
    <div className="lp">
      <header className="lp-head">
        <div className="lp-wrap row" style={{ justifyContent: "space-between", gap: 16 }}>
          <Logo />
          <nav className="lp-links hide-sm"><a href="#two">機能</a><a href="#mf">マネーフォワード連携</a><a href="#flow">使い方</a><a href="#team">使う人</a></nav>
          <div className="row" style={{ gap: 8 }}>
            <a href="/?login" className="lp-btn lp-btn-ghost">ログイン</a>
            <a href="/?signup" className="lp-btn lp-btn-primary">無料で始める</a>
          </div>
        </div>
      </header>

      <section className="lp-hero">
        <div className="lp-wrap lp-hero-grid">
          <div className="stack" style={{ gap: 24 }}>
            <span className="lp-eyebrow lp-up">マネーフォワード クラウド連携</span>
            <h1 className="lp-h1 lp-up" style={{ animationDelay: ".1s" }}>予算管理と資金繰りを、<br /><span style={{ color: BLUE }}>ひとつの画面で。</span></h1>
            <p className="lp-lead lp-up" style={{ animationDelay: ".2s" }}>データはマネーフォワードのまま。予算と実績の比較、月末残高の見通し、支払予定から振込データまで。入力し直さずに、経営の数字がそろいます。</p>
            <div className="row wrap lp-up" style={{ gap: 12, animationDelay: ".3s" }}>
              <a href="/?signup" className="lp-btn lp-btn-primary lp-btn-lg">30日間無料で始める</a>
              <a href="#two" className="lp-btn lp-btn-ghost lp-btn-lg">機能を見る</a>
            </div>
          </div>
          <Mock />
        </div>
      </section>

      <section id="two" className="lp-sec">
        <div className="lp-wrap stack" style={{ gap: 40 }}>
          <div className="stack lp-center" style={{ gap: 12 }}>
            <span className="lp-eyebrow">TWO IN ONE</span>
            <h2 className="lp-h2">ふたつの管理が、同時にできる。</h2>
          </div>
          <div className="lp-two">
            {TWO.map((t) => (
              <article key={t.tag} className="lp-card stack" style={{ gap: 20 }}>
                <span className="lp-tag" style={{ color: t.color, borderColor: t.color }}>{t.tag}</span>
                <h3 className="lp-h3">{t.title}</h3>
                <div className="stack" style={{ gap: 18 }}>
                  {t.items.map(([h, d]) => (
                    <div key={h} className="row" style={{ gap: 14, alignItems: "flex-start" }}>
                      <span style={{ flex: "0 0 8px", height: 8, borderRadius: 99, background: t.color, marginTop: 8 }} />
                      <div className="stack" style={{ gap: 4 }}><strong style={{ fontSize: 16 }}>{h}</strong><span style={{ fontSize: 14, color: MUTE, lineHeight: 1.8 }}>{d}</span></div>
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="mf" className="lp-sec lp-dark">
        <div className="lp-wrap lp-mf">
          <div className="stack" style={{ gap: 18 }}>
            <span className="lp-eyebrow" style={{ color: "#AEBBF2" }}>WHY MONEY FORWARD</span>
            <h2 className="lp-h2" style={{ color: "#fff" }}>データは、マネーフォワードのまま。</h2>
            <p style={{ margin: 0, fontSize: 16, lineHeight: 1.9, color: "#C9CBD1" }}>会計はいつもどおりマネーフォワード クラウドで。HRD資金繰りクラウドはその数字を読み込み、予算管理と資金繰り管理に使います。二重入力はありません。</p>
          </div>
          <div className="stack" style={{ gap: 12 }}>
            {[["損益・貸借の推移表", "予算実績と前年同月の比較に"], ["現預金・売掛金・借入金", "月末残高の見通しに"], ["クラウドBox", "請求書の取り込みと原本の保管に"]].map(([a, b]) => (
              <div key={a} className="lp-flow">
                <span style={{ fontWeight: 700 }}>{a}</span>
                <span style={{ color: "#7E828C" }}>→</span>
                <span style={{ color: "#C9CBD1" }}>{b}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="flow" className="lp-sec">
        <div className="lp-wrap stack" style={{ gap: 40 }}>
          <div className="stack lp-center" style={{ gap: 12 }}>
            <span className="lp-eyebrow">HOW IT WORKS</span>
            <h2 className="lp-h2">はじめ方は、5つのステップ。</h2>
          </div>
          <div className="lp-steps">
            {STEPS.map(([h, d], i) => (
              <div key={h} className="lp-step">
                <span className="num" style={{ fontSize: 12, fontWeight: 700, color: BLUE }}>STEP {String(i + 1).padStart(2, "0")}</span>
                <strong style={{ fontSize: 20 }}>{h}</strong>
                <span style={{ fontSize: 14, color: MUTE, lineHeight: 1.8 }}>{d}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="team" className="lp-sec" style={{ background: BG }}>
        <div className="lp-wrap stack" style={{ gap: 40 }}>
          <div className="stack lp-center" style={{ gap: 12 }}>
            <span className="lp-eyebrow">FOR YOUR TEAM</span>
            <h2 className="lp-h2">経営者も、経理も、会計事務所も。</h2>
          </div>
          <div className="lp-three">
            {[["経営者", "毎月の数字を、パッと判断。", "予算比・前年比と月末の残高見込を、トップ画面で確認できます。"],
              ["経理担当", "登録から振込まで、迷わない。", "書類の登録、承認、振込データの作成、保管までを一つの流れで。"],
              ["会計事務所", "顧問先を切り替えて、同じ画面で。", "顧問先ごとの予算実績と資金繰りを確認し、月次の報告に使えます。"]].map(([w, h, d]) => (
              <article key={w} className="lp-card stack" style={{ gap: 10, background: "#fff" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: BLUE }}>{w}</span>
                <strong style={{ fontSize: 19, lineHeight: 1.5 }}>{h}</strong>
                <span style={{ fontSize: 14, color: MUTE, lineHeight: 1.8 }}>{d}</span>
              </article>
            ))}
          </div>
          <div className="lp-three">
            {[["振込データはサーバーに残さない", "その場で作成してダウンロード。"], ["原本は自社のクラウドBoxに", "書類は各社のマネーフォワード クラウドBoxへ。"], ["2段階認証", "認証アプリによる確認でアカウントを守ります。"]].map(([h, d]) => (
              <div key={h} className="stack" style={{ gap: 4, padding: "4px 2px" }}><strong style={{ fontSize: 15 }}>{h}</strong><span style={{ fontSize: 13, color: MUTE }}>{d}</span></div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-sec lp-cta">
        <div className="lp-wrap stack lp-center" style={{ gap: 22 }}>
          <h2 className="lp-h2" style={{ color: "#fff" }}>まずは30日間、無料で。</h2>
          <p style={{ margin: 0, color: "#DDE2FA", fontSize: 16 }}>マネーフォワード クラウドと連携するだけで始められます。</p>
          <div className="row wrap" style={{ gap: 12, justifyContent: "center" }}>
            <a href="/?signup=client" className="lp-btn lp-btn-white lp-btn-lg">企業として始める</a>
            <a href="/?signup=firm" className="lp-btn lp-btn-outline lp-btn-lg">会計事務所として始める</a>
          </div>
        </div>
      </section>

      <footer className="lp-foot">
        <div className="lp-wrap stack" style={{ gap: 18 }}>
          <div className="row wrap" style={{ justifyContent: "space-between", gap: 16 }}>
            <Logo light />
            <nav className="lp-links" style={{ color: "#C9CBD1" }}><a href="#two">機能</a><a href="#mf">マネーフォワード連携</a><a href="#flow">使い方</a><a href="/?login">ログイン</a></nav>
          </div>
          <div className="row wrap" style={{ justifyContent: "space-between", gap: 10, fontSize: 12, color: "#7E828C" }}>
            <span>提供：HRD総合事務所株式会社</span>
            <span>マネーフォワード クラウドは株式会社マネーフォワードの商標または登録商標です。　© 2026 HRD General Office Inc.</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
