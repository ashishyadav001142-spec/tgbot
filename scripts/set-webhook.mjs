/**
 * Helper script to register / inspect / delete your Telegram bot webhook.
 *
 * Usage (PowerShell):
 *   $env:BOT_TOKEN="..."
 *   $env:WEBHOOK_SECRET="..."
 *   $env:WEBHOOK_URL="https://your-app.vercel.app/api/webhook"
 *   node scripts/set-webhook.mjs
 *
 * Optional flags:
 *   node scripts/set-webhook.mjs info
 *   node scripts/set-webhook.mjs delete
 */

const botToken = process.env.BOT_TOKEN?.trim();
if (!botToken) {
  console.error('Error: BOT_TOKEN environment variable is required.');
  process.exit(1);
}

const cmd = process.argv[2] ?? 'set';
const apiBase = `https://api.telegram.org/bot${botToken}`;

async function call(method, body) {
  const res = await fetch(`${apiBase}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json();
  console.log(JSON.stringify(data, null, 2));
  if (!data.ok) process.exit(1);
}

if (cmd === 'info') {
  await call('getWebhookInfo');
} else if (cmd === 'delete') {
  await call('deleteWebhook', { drop_pending_updates: false });
} else {
  const webhookUrl = process.env.WEBHOOK_URL?.trim();
  const webhookSecret = process.env.WEBHOOK_SECRET?.trim();
  if (!webhookUrl || !webhookSecret) {
    console.error('Error: WEBHOOK_URL and WEBHOOK_SECRET are required.');
    process.exit(1);
  }
  await call('setWebhook', {
    url: webhookUrl,
    secret_token: webhookSecret,
    allowed_updates: ['message', 'callback_query', 'chat_join_request', 'chat_member'],
    drop_pending_updates: true,
  });
}
