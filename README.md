# Telegram Force-Sub & Password-Protected File Vault Bot

Fast, secure, **24/7 serverless** Telegram bot built for **GitHub + Vercel + Supabase**.

## Features
- **Admin-Only Control**: Sirf `ADMIN_ID` ko `/start` par Admin Panel milta hai. Normal user bina link ke `/start` kare ya random message bheje to **zero response** aata hai.
- **Force Subscribe (Dynamic)**:
  - **Add Channel** & **Add Group** buttons (message forward, `@username`, ya `-100...` ID se add karein).
  - Bot verify karta hai ki vo channel/group me admin hai.
  - **Naya channel add karne par old links pe bhi automatic lag jata hai.**
  - Jab tak user **saare** active channels/groups join na kare aur **Try Again** button na dabaye, aage nahi badh sakta.
- **Password & No-Password Links**:
  - **Get Link** pe click karke 5-digit password set karein, ya **No Password** button dabayein.
  - Password `scrypt` + random salt se hashed store hota hai (crack/timing attack safe).
  - Wrong password pe rate-limiting / lockout (default: 5 galat attempts → 15 min lock).
- **400MB+ Fast File Delivery & No Forward Tag**:
  - Bot files download/upload **nahi** karta! Sirf Telegram `copyMessage` (`source_chat_id`, `source_message_id`) aur metadata Supabase me save karta hai.
  - **400MB–2GB files bhi instant** jaati hain.
  - User ko **"Forwarded from"** tag kabhi nahi dikhta.
  - Jo message admin pehle bhejega vo user ko exact **line se (#1, #2, #3...)** milega.
- **15-Minute Auto-Delete**:
  - Delivered messages (aur warning notice) Supabase `tg_scheduled_deletions` table me `delete_at = now() + 15 min` ke saath queue ho jaate hain.
  - `/api/cleanup` endpoint (secured by `CRON_SECRET`) + opportunistic background cleanup (`waitUntil`) inhe auto-delete karta hai.
- **Old Links Manager**: Admin panel se purane links dekh aur delete kar sakte ho.

---

## Setup Guide (Step-by-Step)

### 1. Supabase Database Setup
1. Supabase project kholo → **SQL Editor** me jao.
2. [`supabase/migration.sql`](supabase/migration.sql) ka poora SQL paste karke **Run** karo.
   - Saare tables `tg_` prefix ke saath banenge (existing tables safe rahenge).
   - RLS enabled hai (public access completely blocked).
3. **Project Settings → API** se copy karo:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (secret key — sirf Vercel env me daalna hai)

### 2. Telegram Bot & Optional Storage Channel
1. `@BotFather` se bot banao → `BOT_TOKEN` aur `BOT_USERNAME` note karo.
2. `@userinfobot` se apna Telegram User ID lo → `ADMIN_ID`.
3. **(Recommended)** Ek **private channel** banao, bot ko usme Admin banao, aur uski ID (`-100...`) ko `STORAGE_CHANNEL_ID` me daalo. Isse agar aap bot ke saath apni DM chat history delete bhi kar do, files fir bhi safe rahengi!
4. Har us Channel / Group me bot ko **Admin** banao (Invite Users via Link permission ke saath) jise force-sub me add karna hai.

### 3. GitHub + Vercel Deploy
1. Is folder (`c:\tgbot`) ko GitHub repo me push karo.
2. Vercel pe **Add New Project** → GitHub repo import karo.
3. **Environment Variables** me ye sab add karo (`.env.example` dekho):
   - `BOT_TOKEN`
   - `BOT_USERNAME` (bina `@` ke)
   - `ADMIN_ID`
   - `STORAGE_CHANNEL_ID` (optional)
   - `WEBHOOK_SECRET` (random 32+ char string, sirf `A-Z a-z 0-9 _ -`)
   - `CRON_SECRET` (random 32+ char string)
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. **Deploy** karo → aapko URL milega, e.g. `https://your-bot.vercel.app`.

### 4. Telegram Webhook Set Karo
PowerShell me chalao:
```powershell
$env:BOT_TOKEN="YOUR_BOT_TOKEN"
$env:WEBHOOK_SECRET="YOUR_WEBHOOK_SECRET"
$env:WEBHOOK_URL="https://your-bot.vercel.app/api/webhook"
node scripts/set-webhook.mjs
```
Check karne ke liye:
```powershell
node scripts/set-webhook.mjs info
```

### 5. Exact 15-Minute Auto-Delete Cron (Free Options)
Bot incoming webhook pe bhi background cleanup chalata hai (`waitUntil`), **lekin jab bot idle ho tab bhi exact 15 min pe delete karne ke liye** niche me se koi ek laga lo:

- **Option A — cron-job.org (Recommended, Free, 1-minute precision)**
  - New Cronjob → URL: `https://your-bot.vercel.app/api/cleanup`
  - Schedule: Every **1 minute**
  - Header: `Authorization: Bearer YOUR_CRON_SECRET`

- **Option B — GitHub Actions (Already included!)**
  - Repo → Settings → Secrets and variables → Actions → add:
    - `CLEANUP_URL` = `https://your-bot.vercel.app/api/cleanup`
    - `CRON_SECRET` = `YOUR_CRON_SECRET`
  - [`.github/workflows/cleanup.yml`](.github/workflows/cleanup.yml) har 5 minute me automatically call karega.

- **Option C — Supabase `pg_cron` + `pg_net`**
  - Supabase SQL Editor me `pg_cron` & `pg_net` enable karke har 1 minute me `https://your-bot.vercel.app/api/cleanup` call kar sakte ho.
