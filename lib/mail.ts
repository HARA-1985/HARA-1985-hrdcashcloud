import "server-only";
import nodemailer from "nodemailer";

/** 自社のメールサーバー（Xserver など）経由でメールを送る。SMTP_* が未設定なら送らない */
export function mailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  const port = Number(process.env.SMTP_PORT || 465);
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 10_000,
  });
  const from = process.env.SMTP_FROM || process.env.SMTP_USER!;
  await t.sendMail({ from: `HRD資金繰りクラウド <${from}>`, to, subject, text });
}
