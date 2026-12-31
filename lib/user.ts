import { getConfig } from './config.js';
import { verifyPassword } from './crypto.js';
import {
  clearUserState,
  deleteJoinRequest,
  getActiveChannels,
  getDb,
  getPendingRequestChatIds,
  getUserState,
  setUserState,
} from './db.js';
import {
  answerCallbackQuery,
  copyMessage,
  editMessageText,
  escapeHtml,
  getChatMember,
  isJoinedStatus,
  sendMessage,
} from './telegram.js';
import type {
  InlineKeyboardButton,
  TelegramCallbackQuery,
  TelegramMessage,
  TgChannelRow,
  TgLinkItemRow,
  TgLinkRow,
} from './types.js';

async function findActiveLinkByToken(token: string): Promise<TgLinkRow | null> {
  const { data, error } = await getDb()
    .from('tg_links')
    .select('id, token, has_password, password_hash, password_salt, status, item_count, access_count, created_by, created_at')
    .eq('token', token)
    .eq('status', 'active')
    .maybeSingle();

  if (error) {
    console.error('findActiveLinkByToken error:', error);
    return null;
  }
  return data as TgLinkRow | null;
}

async function getUnjoinedChannels(userId: number): Promise<TgChannelRow[]> {
  const channels = await getActiveChannels();
  if (channels.length === 0) return [];

  // Always check real-time membership status for ALL active channels (old & new links,
  // every user including owner & sub-admins).
  const checks = await Promise.all(
    channels.map(async (ch) => {
      const member = await getChatMember(ch.chat_id, userId);
      const joined = isJoinedStatus(member);
      const kicked = member?.status === 'kicked';
      return { ch, joined, kicked };
    })
  );

  // If user is now a real member, clean up any old pending join request row so that
  // if they leave the channel later, force-sub IMMEDIATELY blocks them again!
  const joinedReqIds = checks
    .filter((c) => c.joined && c.ch.join_mode === 'request')
    .map((c) => c.ch.chat_id);
  if (joinedReqIds.length > 0) {
    void Promise.all(joinedReqIds.map((cid) => deleteJoinRequest(cid, userId)));
  }

  const notYetMember = checks.filter((c) => !c.joined);
  if (notYetMember.length === 0) return [];

  // For Request Mode channels (and ONLY when user is not banned/kicked),
  // a pending join request counts as joined until owner accepts/rejects.
  const requestModeIds = notYetMember
    .filter((c) => !c.kicked && c.ch.join_mode === 'request')
    .map((c) => c.ch.chat_id);

  if (requestModeIds.length === 0) {
    return notYetMember.map((c) => c.ch);
  }

  const requestedIds = await getPendingRequestChatIds(userId, requestModeIds);
  return notYetMember
    .filter((c) => !(!c.kicked && c.ch.join_mode === 'request' && requestedIds.has(c.ch.chat_id)))
    .map((c) => c.ch);
}

async function promptJoinChannels(
  chatId: number,
  token: string,
  unjoined: TgChannelRow[],
  editMessageId?: number
): Promise<void> {
  const rows: InlineKeyboardButton[][] = unjoined.map((ch) => [
    {
      text: `${ch.join_mode === 'request' ? '📩 Request' : '📢 Join'} ${ch.title.slice(0, 30)}`,
      url: ch.invite_link,
    },
  ]);
  rows.push([{ text: '🔄 Try Again / Verify Join', callback_data: `usr:chk:${token}` }]);

  const hasRequestMode = unjoined.some((ch) => ch.join_mode === 'request');
  const note = hasRequestMode
    ? `<i>Join ya Request bhejne ke baad <b>Try Again</b> button dabayein.</i>`
    : `<i>Join karne ke baad <b>Try Again</b> button dabayein.</i>`;

  const text =
    `<b>🔐 Access Locked!</b>\n\n` +
    `File pane ke liye pehle neeche diye gaye sabhi channels / groups join karein (${unjoined.length} pending):\n\n` +
    note;

  if (
    editMessageId &&
    (await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: rows },
    }))
  ) {
    return;
  }

  await sendMessage(chatId, text, {
    reply_markup: { inline_keyboard: rows },
  });
}

async function scheduleDeletions(
  chatId: number,
  messageIds: number[],
  deleteAfterMinutes: number
): Promise<void> {
  if (messageIds.length === 0) return;

  const deleteAt = new Date(Date.now() + deleteAfterMinutes * 60_000).toISOString();
  const rows = messageIds.map((messageId) => ({
    chat_id: chatId,
    message_id: messageId,
    delete_at: deleteAt,
  }));

  const { error } = await getDb().from('tg_scheduled_deletions').insert(rows);
  if (error) {
    console.error('scheduleDeletions error:', error);
  }
}

async function deliverLinkItems(chatId: number, link: TgLinkRow): Promise<void> {
  const cfg = getConfig();
  const { data, error } = await getDb()
    .from('tg_link_items')
    .select('id, link_id, order_index, source_chat_id, source_message_id, msg_type, file_id, file_name, file_size, caption_preview')
    .eq('link_id', link.id)
    .order('order_index', { ascending: true });

  if (error || !data || data.length === 0) {
    console.error('deliverLinkItems fetch error:', error);
    await sendMessage(chatId, '❌ Is link me abhi koi files available nahi hain.');
    return;
  }

  const items = data as TgLinkItemRow[];
  const sentMessageIds: number[] = [];

  // Copy strictly sequentially so user receives files in exact #1, #2, #3 order
  // and Telegram strips any "Forwarded from" header. Instant even for 400MB+ files!
  for (const item of items) {
    const newMsgId = await copyMessage(chatId, item.source_chat_id, item.source_message_id);
    if (newMsgId) {
      sentMessageIds.push(newMsgId);
    }
  }

  const notice = await sendMessage(
    chatId,
    `⏰ <b>Important:</b> Yeh sabhi messages <b>${cfg.autoDeleteMinutes} minute</b> baad automatically delete ho jayenge.\n` +
      `<i>Kripya jaldi save ya forward kar lein!</i>`
  );
  if (notice) {
    sentMessageIds.push(notice.message_id);
  }

  await Promise.all([
    scheduleDeletions(chatId, sentMessageIds, cfg.autoDeleteMinutes),
    getDb().rpc('tg_increment_link_access', { p_link_id: link.id }),
  ]);
}

async function proceedAfterJoin(chatId: number, userId: number, link: TgLinkRow): Promise<void> {
  if (!link.has_password) {
    await clearUserState(userId);
    await deliverLinkItems(chatId, link);
    return;
  }

  await setUserState(userId, 'user_awaiting_password', {
    link_id: link.id,
    token: link.token,
  });

  await sendMessage(
    chatId,
    `<b>🔒 Password Required</b>\n\n` +
      `Is file ke liye <b>5-digit password</b> enter karein:`
  );
}

export async function handleUserStartWithToken(
  chatId: number,
  userId: number,
  token: string
): Promise<void> {
  const cleanToken = token.trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanToken)) {
    return; // Ignore garbage payloads silently
  }

  const link = await findActiveLinkByToken(cleanToken);
  if (!link) {
    await sendMessage(chatId, '❌ Yeh link invalid hai ya admin ne delete kar diya hai.');
    return;
  }

  const unjoined = await getUnjoinedChannels(userId);
  if (unjoined.length > 0) {
    await promptJoinChannels(chatId, link.token, unjoined);
    return;
  }

  await proceedAfterJoin(chatId, userId, link);
}

export async function handleUserMessage(msg: TelegramMessage): Promise<void> {
  const userId = msg.from?.id;
  if (!userId) return;

  const text = msg.text?.trim() ?? '';

  // Deep link: /start <token>
  if (text.startsWith('/start ')) {
    const token = text.slice('/start '.length).trim();
    if (token) {
      await handleUserStartWithToken(msg.chat.id, userId, token);
      return;
    }
  }

  // Plain /start (no token) or ANY other command/message from non-admin -> ZERO RESPONSE!
  if (text.startsWith('/') && !text.startsWith('/start ')) {
    return;
  }

  const state = await getUserState(userId);
  if (!state || state.state !== 'user_awaiting_password') {
    return;
  }

  const linkId = Number(state.data['link_id']);
  const token = String(state.data['token'] ?? '');
  if (!Number.isSafeInteger(linkId) || !token) {
    await clearUserState(userId);
    return;
  }

  const cfg = getConfig();

  // Check brute-force lockout
  const { data: attemptRow } = await getDb()
    .from('tg_password_attempts')
    .select('failed_attempts, locked_until')
    .eq('user_id', userId)
    .eq('link_id', linkId)
    .maybeSingle();

  if (attemptRow?.locked_until) {
    const lockedUntilMs = new Date(attemptRow.locked_until).getTime();
    if (lockedUntilMs > Date.now()) {
      const minsLeft = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 60_000));
      await sendMessage(
        msg.chat.id,
        `⛔ Bahut zyada galat attempts! Kripya <b>${minsLeft} minute</b> baad dobara try karein.`
      );
      return;
    }
  }

  // Re-verify link still exists
  const link = await findActiveLinkByToken(token);
  if (!link || !link.has_password || !link.password_hash || !link.password_salt) {
    await clearUserState(userId);
    await sendMessage(msg.chat.id, '❌ Yeh link ab available nahi hai.');
    return;
  }

  // Re-verify user is still joined to ALL current channels (including newly added ones!)
  const unjoined = await getUnjoinedChannels(userId);
  if (unjoined.length > 0) {
    await clearUserState(userId);
    await promptJoinChannels(msg.chat.id, link.token, unjoined);
    return;
  }

  // Never waste CPU running scrypt on oversized/non-5-digit payloads (still counts as a failed attempt)
  const isFiveDigit = /^\d{5}$/.test(text);
  const isMatch = isFiveDigit && verifyPassword(text, link.password_hash, link.password_salt);
  if (!isMatch) {
    const prevAttempts =
      attemptRow?.locked_until && new Date(attemptRow.locked_until).getTime() <= Date.now()
        ? 0
        : (attemptRow?.failed_attempts ?? 0);
    const nextAttempts = prevAttempts + 1;
    const isNowLocked = nextAttempts >= cfg.maxPasswordAttempts;
    const lockedUntil = isNowLocked
      ? new Date(Date.now() + cfg.lockoutMinutes * 60_000).toISOString()
      : null;

    await getDb()
      .from('tg_password_attempts')
      .upsert(
        {
          user_id: userId,
          link_id: linkId,
          failed_attempts: nextAttempts,
          locked_until: lockedUntil,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,link_id' }
      );

    if (isNowLocked) {
      await sendMessage(
        msg.chat.id,
        `⛔ <b>Wrong password!</b> Limit cross ho gayi. Aap <b>${cfg.lockoutMinutes} minute</b> ke liye lock ho gaye hain.`
      );
    } else {
      const left = cfg.maxPasswordAttempts - nextAttempts;
      await sendMessage(
        msg.chat.id,
        `❌ <b>Wrong password!</b> Dobara sahi 5-digit password daalein. (${left} attempts left)`
      );
    }
    return;
  }

  // Password correct! Reset attempts, clear state, deliver files
  await Promise.all([
    clearUserState(userId),
    getDb()
      .from('tg_password_attempts')
      .delete()
      .eq('user_id', userId)
      .eq('link_id', linkId),
  ]);

  await deliverLinkItems(msg.chat.id, link);
}

export async function handleUserCallback(query: TelegramCallbackQuery): Promise<void> {
  const userId = query.from.id;
  const chatId = query.message?.chat.id;
  const messageId = query.message?.message_id;
  const data = query.data ?? '';

  if (!chatId || !data.startsWith('usr:chk:')) {
    await answerCallbackQuery(query.id);
    return;
  }

  const token = data.slice('usr:chk:'.length).trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) {
    await answerCallbackQuery(query.id);
    return;
  }

  const link = await findActiveLinkByToken(token);
  if (!link) {
    await answerCallbackQuery(query.id, 'Link invalid ya delete ho chuka hai!', true);
    return;
  }

  const unjoined = await getUnjoinedChannels(userId);
  if (unjoined.length > 0) {
    await answerCallbackQuery(
      query.id,
      `Abhi ${unjoined.length} channel/group join karna baaki hai!`,
      true
    );
    await promptJoinChannels(chatId, token, unjoined, messageId);
    return;
  }

  await answerCallbackQuery(query.id, '✅ Verified!');
  if (messageId) {
    await editMessageText(chatId, messageId, `✅ <b>Verified!</b> ${escapeHtml('Ab process aage badh raha hai...')}`);
  }
  await proceedAfterJoin(chatId, userId, link);
}
