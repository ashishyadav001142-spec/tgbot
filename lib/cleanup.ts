import { getDb } from './db.js';
import { deleteMessage } from './telegram.js';

const BATCH_SIZE = 50;
const THROTTLE_SECONDS = 30;
const MAX_ATTEMPTS = 3;

interface DueDeletion {
  id: number;
  chat_id: number;
  message_id: number;
  attempts: number;
}

/**
 * Deletes up to BATCH_SIZE expired messages from Telegram.
 * Also marks messages that fail MAX_ATTEMPTS times (e.g. already deleted by user) as done.
 */
export async function runScheduledDeletions(): Promise<{ processed: number; deleted: number }> {
  const nowIso = new Date().toISOString();
  const { data, error } = await getDb()
    .from('tg_scheduled_deletions')
    .select('id, chat_id, message_id, attempts')
    .eq('deleted', false)
    .lte('delete_at', nowIso)
    .order('delete_at', { ascending: true })
    .limit(BATCH_SIZE);

  if (error) {
    console.error('runScheduledDeletions query error:', error);
    return { processed: 0, deleted: 0 };
  }

  const rows = (data ?? []) as DueDeletion[];
  if (rows.length === 0) {
    return { processed: 0, deleted: 0 };
  }

  let deletedCount = 0;

  await Promise.all(
    rows.map(async (row) => {
      const ok = await deleteMessage(row.chat_id, row.message_id);
      const nextAttempts = row.attempts + 1;
      const done = ok || nextAttempts >= MAX_ATTEMPTS;

      if (ok) deletedCount += 1;

      await getDb()
        .from('tg_scheduled_deletions')
        .update({
          deleted: done,
          attempts: nextAttempts,
        })
        .eq('id', row.id);
    })
  );

  // Opportunistically prune old completed rows (> 24h)
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  await getDb()
    .from('tg_scheduled_deletions')
    .delete()
    .eq('deleted', true)
    .lte('created_at', cutoffIso);

  return { processed: rows.length, deleted: deletedCount };
}

/**
 * Throttled background cleanup triggered inside waitUntil() on incoming webhooks
 * so expired messages still get cleaned promptly even without a frequent external cron.
 */
export async function runOpportunisticCleanup(): Promise<void> {
  const key = 'last_cleanup_at';
  const now = Date.now();

  const { data } = await getDb()
    .from('tg_meta')
    .select('value')
    .eq('key', key)
    .maybeSingle();

  if (data?.value) {
    const lastMs = Number(data.value);
    if (Number.isFinite(lastMs) && now - lastMs < THROTTLE_SECONDS * 1000) {
      return;
    }
  }

  await getDb()
    .from('tg_meta')
    .upsert(
      { key, value: String(now), updated_at: new Date(now).toISOString() },
      { onConflict: 'key' }
    );

  await runScheduledDeletions();
}
