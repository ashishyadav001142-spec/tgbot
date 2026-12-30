function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface AppConfig {
  botToken: string;
  botUsername: string;
  adminId: number;
  storageChannelId: number | null;
  webhookSecret: string;
  cronSecret: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  autoDeleteMinutes: number;
  maxPasswordAttempts: number;
  lockoutMinutes: number;
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;

  const adminIdRaw = requiredEnv('ADMIN_ID');
  const adminId = Number(adminIdRaw);
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new Error('ADMIN_ID must be a positive Telegram user ID integer');
  }

  const storageRaw = process.env['STORAGE_CHANNEL_ID']?.trim();
  let storageChannelId: number | null = null;
  if (storageRaw) {
    const parsed = Number(storageRaw);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error('STORAGE_CHANNEL_ID must be a valid Telegram chat ID integer');
    }
    storageChannelId = parsed;
  }

  cachedConfig = {
    botToken: requiredEnv('BOT_TOKEN'),
    botUsername: requiredEnv('BOT_USERNAME').replace(/^@/, ''),
    adminId,
    storageChannelId,
    webhookSecret: requiredEnv('WEBHOOK_SECRET'),
    cronSecret: requiredEnv('CRON_SECRET'),
    supabaseUrl: requiredEnv('SUPABASE_URL'),
    supabaseServiceRoleKey: requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    autoDeleteMinutes: optionalInt('AUTO_DELETE_MINUTES', 15),
    maxPasswordAttempts: optionalInt('MAX_PASSWORD_ATTEMPTS', 5),
    lockoutMinutes: optionalInt('LOCKOUT_MINUTES', 15),
  };

  return cachedConfig;
}
