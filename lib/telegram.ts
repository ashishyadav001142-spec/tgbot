import { getConfig } from './config.js';
import type {
  InlineKeyboardMarkup,
  TelegramChat,
  TelegramMessage,
  TelegramUser,
} from './types.js';

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export async function callTelegram<T = unknown>(
  method: string,
  payload: Record<string, unknown>
): Promise<TelegramApiResponse<T>> {
  const { botToken } = getConfig();
  const url = `https://api.telegram.org/bot${botToken}/${method}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = (await res.json()) as TelegramApiResponse<T>;
  if (!data.ok) {
    console.error(`Telegram API ${method} failed:`, data.error_code, data.description);
  }
  return data;
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export async function sendMessage(
  chatId: number,
  text: string,
  options: {
    reply_markup?: InlineKeyboardMarkup;
    parse_mode?: 'HTML';
    disable_web_page_preview?: boolean;
  } = {}
): Promise<TelegramMessage | null> {
  const res = await callTelegram<TelegramMessage>('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: options.parse_mode ?? 'HTML',
    link_preview_options: { is_disabled: options.disable_web_page_preview ?? true },
    ...(options.reply_markup ? { reply_markup: options.reply_markup } : {}),
  });
  return res.ok && res.result ? res.result : null;
}

export async function editMessageText(
  chatId: number,
  messageId: number,
  text: string,
  options: {
    reply_markup?: InlineKeyboardMarkup;
    parse_mode?: 'HTML';
    disable_web_page_preview?: boolean;
  } = {}
): Promise<boolean> {
  const res = await callTelegram('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: options.parse_mode ?? 'HTML',
    link_preview_options: { is_disabled: options.disable_web_page_preview ?? true },
    ...(options.reply_markup ? { reply_markup: options.reply_markup } : {}),
  });
  return res.ok;
}

export async function answerCallbackQuery(
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<void> {
  await callTelegram('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    ...(text ? { text } : {}),
    show_alert: showAlert,
  });
}

/**
 * Copies a message cleanly without "Forwarded from" header.
 * Instant even for 400MB-2GB files because Telegram copies server-side!
 */
export async function copyMessage(
  toChatId: number,
  fromChatId: number,
  messageId: number
): Promise<number | null> {
  const res = await callTelegram<{ message_id: number }>('copyMessage', {
    chat_id: toChatId,
    from_chat_id: fromChatId,
    message_id: messageId,
  });
  return res.ok && res.result ? res.result.message_id : null;
}

export async function deleteMessage(chatId: number, messageId: number): Promise<boolean> {
  const res = await callTelegram('deleteMessage', {
    chat_id: chatId,
    message_id: messageId,
  });
  return res.ok;
}

export async function getMe(): Promise<TelegramUser | null> {
  const res = await callTelegram<TelegramUser>('getMe', {});
  return res.ok && res.result ? res.result : null;
}

export async function getChat(chatIdOrUsername: number | string): Promise<TelegramChat | null> {
  const res = await callTelegram<TelegramChat>('getChat', {
    chat_id: chatIdOrUsername,
  });
  return res.ok && res.result ? res.result : null;
}

export async function getChatMember(
  chatId: number | string,
  userId: number
): Promise<{ status: string; is_member?: boolean } | null> {
  const res = await callTelegram<{ status: string; is_member?: boolean }>('getChatMember', {
    chat_id: chatId,
    user_id: userId,
  });
  return res.ok && res.result ? res.result : null;
}

export async function exportChatInviteLink(chatId: number): Promise<string | null> {
  const res = await callTelegram<string>('exportChatInviteLink', {
    chat_id: chatId,
  });
  return res.ok && typeof res.result === 'string' ? res.result : null;
}

export async function createChatInviteLink(
  chatId: number,
  options: { createsJoinRequest?: boolean; name?: string } = {}
): Promise<string | null> {
  const res = await callTelegram<{ invite_link: string }>('createChatInviteLink', {
    chat_id: chatId,
    ...(options.createsJoinRequest ? { creates_join_request: true } : {}),
    ...(options.name ? { name: options.name.slice(0, 32) } : {}),
  });
  return res.ok && res.result?.invite_link ? res.result.invite_link : null;
}

export function isJoinedStatus(member: { status: string; is_member?: boolean } | null): boolean {
  if (!member) return false;
  if (
    member.status === 'creator' ||
    member.status === 'administrator' ||
    member.status === 'member'
  ) {
    return true;
  }
  return member.status === 'restricted' && member.is_member === true;
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
