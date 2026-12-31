import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getConfig } from './config.js';
import type { TgAdminRow, TgChannelRow, TgUserStateRow } from './types.js';

let client: SupabaseClient | null = null;

export function getDb(): SupabaseClient {
  if (client) return client;
  const cfg = getConfig();
  client = createClient(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return client;
}

export async function getUserState(userId: number): Promise<TgUserStateRow | null> {
  const { data, error } = await getDb()
    .from('tg_user_states')
    .select('user_id, state, data, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error('getUserState error:', error);
    return null;
  }
  return data as TgUserStateRow | null;
}

export async function setUserState(
  userId: number,
  state: string,
  data: Record<string, unknown> = {}
): Promise<void> {
  const { error } = await getDb()
    .from('tg_user_states')
    .upsert(
      {
        user_id: userId,
        state,
        data,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );

  if (error) {
    console.error('setUserState error:', error);
    throw error;
  }
}

export async function clearUserState(userId: number): Promise<void> {
  const { error } = await getDb()
    .from('tg_user_states')
    .delete()
    .eq('user_id', userId);

  if (error) {
    console.error('clearUserState error:', error);
  }
}

export async function getActiveChannels(): Promise<TgChannelRow[]> {
  const { data, error } = await getDb()
    .from('tg_channels')
    .select('id, chat_id, title, username, invite_link, chat_type, join_mode, is_active, added_at')
    .eq('is_active', true)
    .order('added_at', { ascending: true });

  if (error) {
    console.error('getActiveChannels error:', error);
    throw error;
  }
  return (data ?? []) as TgChannelRow[];
}

export async function recordJoinRequest(chatId: number, userId: number): Promise<void> {
  const { error } = await getDb()
    .from('tg_join_requests')
    .upsert(
      {
        chat_id: chatId,
        user_id: userId,
        requested_at: new Date().toISOString(),
      },
      { onConflict: 'chat_id,user_id' }
    );

  if (error) {
    console.error('recordJoinRequest error:', error);
  }
}

export async function deleteJoinRequest(chatId: number, userId: number): Promise<void> {
  const { error } = await getDb()
    .from('tg_join_requests')
    .delete()
    .eq('chat_id', chatId)
    .eq('user_id', userId);

  if (error) {
    console.error('deleteJoinRequest error:', error);
  }
}

export async function getPendingRequestChatIds(
  userId: number,
  chatIds: number[]
): Promise<Set<number>> {
  if (chatIds.length === 0) return new Set();
  const { data, error } = await getDb()
    .from('tg_join_requests')
    .select('chat_id')
    .eq('user_id', userId)
    .in('chat_id', chatIds);

  if (error) {
    console.error('getPendingRequestChatIds error:', error);
    return new Set();
  }
  return new Set((data ?? []).map((row) => Number(row.chat_id)));
}

export async function isAuthorizedAdmin(userId: number): Promise<{ isAdmin: boolean; isOwner: boolean }> {
  const cfg = getConfig();
  if (userId === cfg.adminId) {
    return { isAdmin: true, isOwner: true };
  }

  const { data, error } = await getDb()
    .from('tg_admins')
    .select('is_active')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    console.error('isAuthorizedAdmin error:', error);
    return { isAdmin: false, isOwner: false };
  }

  return { isAdmin: data?.is_active === true, isOwner: false };
}

export async function getAllAdmins(): Promise<TgAdminRow[]> {
  const { data, error } = await getDb()
    .from('tg_admins')
    .select('user_id, label, is_active, added_by, added_at')
    .order('added_at', { ascending: true });

  if (error) {
    console.error('getAllAdmins error:', error);
    throw error;
  }
  return (data ?? []) as TgAdminRow[];
}
