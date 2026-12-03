# ARIS LP（株式会社VEXUM）

静的サイト（HTML / CSS / JS）。ビルド不要。`main` へ push すると Vercel が自動デプロイします。

- `index.html` … ページ本体
- `css/style.css` … スタイル（赤黒の入口 → 青の本編）
- `js/data.js` … 事例・20領域・FAQ などの文言データ
- `js/main.js` … スクロール演出・3D・インタラクション
- `assets/` … 画像（パンフレットから抽出）

ローカル確認: `python3 -m http.server 8000` → http://localhost:8000

## 問い合わせの送信先（`api/inquiry.js`）

Vercel の Project Settings → Environment Variables に登録します（登録後は再デプロイが必要）。

| 変数 | 内容 |
|---|---|
| `SMTP_USER` / `SMTP_PASS` | 送信に使う Google Workspace のアカウントと、その**アプリパスワード** |
| `SMTP_HOST` / `SMTP_PORT` | 省略時 `smtp.gmail.com` / `465` |
| `MAIL_TO` | 届け先。省略時 `contact@vexum-ai.com` |
| `GOOGLE_CHAT_WEBHOOK_URL` | Google チャットのスペースの Webhook URL |
| `SLACK_WEBHOOK_URL` | Slack に送る場合のみ |

どれも未設定のときは、フォームはメールソフトの下書き（contact@vexum-ai.com 宛て）に切り替わります。
