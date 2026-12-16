// LPの問い合わせを contact@ へのメールと、Googleチャット（使う場合はSlackも）へ同時に送る。
// 必要な環境変数（Vercelのプロジェクト設定で登録）:
//   SMTP_USER / SMTP_PASS  … 送信に使うGoogle Workspaceのアカウントとアプリパスワード
//   SMTP_HOST / SMTP_PORT  … 省略時 smtp.gmail.com / 465
//   MAIL_TO                … 省略時 contact@vexum-ai.com
//   GOOGLE_CHAT_WEBHOOK_URL … Googleチャットのスペースの Webhook URL
//   SLACK_WEBHOOK_URL      … SlackのHPチャンネルの Incoming Webhook URL（使う場合のみ）
// どれも未設定なら 503 not_configured を返し、フロントはメール下書きに切り替える。
const nodemailer = require('nodemailer');

// 資料ダウンロードの方への自動返信（青木さんの文面確認後に AUTO_REPLY を true にして正式採用）
const AUTO_REPLY = false;
const PDF_URL = 'https://aris.vexum-ai.com/assets/aris-pamphlet.pdf';
const CAL_URL = 'https://calendar.app.google/DiyVmLW9iXKNDu9R8';
const replyMail = v => ({
  subject: '【VEXUM】ARISの資料と、無料AI診断のご案内',
  text: `${v.company}
${v.name} 様

このたびは、ARISの資料をご請求いただきありがとうございます。
株式会社VEXUMです。

ご請求いただいた資料は、以下からご覧いただけます。
▼ ARIS 資料（PDF）
${PDF_URL}

ARISは、VEXUMが地域で採用・育成したAI人材が御社の現場に入り、
業務の見直しからAIの実装・定着までを支援するサービスです。

資料をご覧いただき、御社の業務でどこから手をつけられるか知りたい場合は、
無料AI診断で一緒に整理します。以下からご都合のよい日時をお選びください。
▼ 日程調整（無料AI診断）
${CAL_URL}

ご不明な点は、このメールにご返信いただくか、下記までお気軽にご連絡ください。

――――――――――――――――
株式会社VEXUM　ARIS担当
contact@vexum-ai.com ／ 06-7713-1726
https://aris.vexum-ai.com
――――――――――――――――
このメールは、ARISのWebサイトから資料をご請求いただいた方に自動でお送りしています。
`,
});


const FIELDS = [
  ['type', '問い合わせ種別'], ['company', '会社名'], ['name', 'お名前'], ['email', 'メールアドレス'],
  ['tel', '電話番号'], ['preferred', 'ご希望日時'], ['issues', '今 一番困っていること'],
  ['source', '流入元'], // QRやHPのリンクに付けた utm_source / utm_medium / utm_campaign
];
const REQUIRED = ['type', 'company', 'name', 'email', 'tel'];
const TYPES = ['無料AI診断', '資料ダウンロード'];
// 表示名やコメントを含む形（"x"<a@b.c> など）は受け付けない。js/form.js と同じ式。
const EMAIL = /^[^\s@"<>,;:()\\[\]]+@[^\s@"<>,;:()\\[\].]+(\.[^\s@"<>,;:()\\[\].]+)+$/;
const clean = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
// Slack の mrkdwn で <!channel> や <url|text> を作らせない
// Googleチャットの <users/all>（全員メンション）や <url|text> を作らせない
const chatEsc = s => s.replace(/</g, '＜').replace(/>/g, '＞');
const slackEsc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// 同じIPからの連投を抑える（関数のインスタンスごとの簡易版。インスタンスが入れ替わると数え直しになる）
const WINDOW_MS = 10 * 60 * 1000, LIMIT = 5;
const hits = new Map();
const limited = ip => {
  const now = Date.now();
  for (const [k, ts] of hits) if (now - ts[ts.length - 1] > WINDOW_MS) hits.delete(k);
  const ts = (hits.get(ip) || []).filter(t => now - t < WINDOW_MS);
  ts.push(now); hits.set(ip, ts);
  return ts.length > LIMIT;
};

// 自サイトのページから送られたものだけ受け付ける
const sameOrigin = req => {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method' });
  if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return res.status(429).json({ ok: false, error: 'rate_limited' });

  let data = req.body;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = {}; } }
  data = data || {};
  if (data.website) return res.status(200).json({ ok: true }); // 迷惑送信（見えない項目が埋まっている）

  const v = Object.fromEntries(FIELDS.map(([k]) => [k, clean(data[k])]));
  const missing = REQUIRED.filter(k => !v[k]);
  if (missing.length || !TYPES.includes(v.type) || v.email.length > 254 || !EMAIL.test(v.email) || data.agree !== true) {
    return res.status(400).json({ ok: false, error: 'invalid' });
  }

  const lines = FIELDS.map(([k, label]) => `【${label}】${v[k] || '-'}`);
  const when = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  const subject = `【ARIS LP】${v.type}：${v.company} ${v.name}様`;
  const text = `ARISのLPから問い合わせがありました（${when}）\n\n${lines.join('\n')}\n`;

  const jobs = {};
  let autoreply = null;
  // 1) メール
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const port = Number(process.env.SMTP_PORT || 465);
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port, secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000,
    });
    jobs.mail = t.sendMail({
      from: `ARIS LP <${process.env.SMTP_USER}>`,
      to: process.env.MAIL_TO || 'contact@vexum-ai.com',
      replyTo: v.email, subject, text,
    });
    // 資料ダウンロードの方へ、資料と日程調整リンクを自動返信（通知の成否には含めない）
    if (AUTO_REPLY && v.type === '資料ダウンロード') {
      const m = replyMail(v);
      autoreply = t.sendMail({
        from: `株式会社VEXUM <${process.env.SMTP_USER}>`,
        to: v.email, replyTo: process.env.MAIL_TO || 'contact@vexum-ai.com',
        subject: m.subject, text: m.text,
      }).catch(e => console.error('autoreply', e.message));
    }
  }
  // 2) Googleチャット
  if (process.env.GOOGLE_CHAT_WEBHOOK_URL) {
    jobs.chat = fetch(process.env.GOOGLE_CHAT_WEBHOOK_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ text: `🔥 *ARIS LPから問い合わせ*（${chatEsc(v.type)}）\n${chatEsc(lines.join('\n'))}` }),
      signal: AbortSignal.timeout(5000),
    }).then(r => { if (!r.ok) throw new Error(`status ${r.status}`); });
  }
  // 3) Slack
  if (process.env.SLACK_WEBHOOK_URL) {
    jobs.slack = fetch(process.env.SLACK_WEBHOOK_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `:fire: *ARIS LPから問い合わせ*（${slackEsc(v.type)}）\n${slackEsc(lines.join('\n'))}` }),
      signal: AbortSignal.timeout(5000),
    }).then(r => { if (!r.ok) throw new Error(`status ${r.status}`); });
  }

  const names = Object.keys(jobs);
  if (!names.length) return res.status(503).json({ ok: false, error: 'not_configured' });
  const settled = await Promise.allSettled(Object.values(jobs));
  settled.forEach((s, i) => { if (s.status === 'rejected') console.error(names[i], s.reason?.message || s.reason); });
  const ok = settled.some(s => s.status === 'fulfilled');
  if (autoreply) await autoreply; // 応答前に送り終える（失敗はログのみ）
  if (!ok) console.error('inquiry not delivered', { configured: names });
  return res.status(ok ? 200 : 500).json({ ok });
};
