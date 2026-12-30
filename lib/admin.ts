import { getConfig } from './config.js';
import { generateLinkToken, hashPassword } from './crypto.js';
import {
  clearUserState,
  getActiveChannels,
  getAllAdmins,
  getDb,
  getUserState,
  setUserState,
} from './db.js';
import {
  answerCallbackQuery,
  copyMessage,
  createChatInviteLink,
  editMessageText,
  escapeHtml,
  exportChatInviteLink,
  formatBytes,
  getChat,
  getChatMember,
  getMe,
  sendMessage,
} from './telegram.js';
import { handleUserMessage } from './user.js';
import type {
  InlineKeyboardMarkup,
  TelegramCallbackQuery,
  TelegramMessage,
  TgLinkRow,
} from './types.js';

const LINKS_PER_PAGE = 5;

function adminMenuKeyboard(isOwner: boolean): InlineKeyboardMarkup {
  const rows: InlineKeyboardMarkup['inline_keyboard'] = [
    [
      { text: '➕ Add Channel', callback_data: 'adm:add_channel' },
      { text: '➕ Add Group', callback_data: 'adm:add_group' },
    ],
    [
      { text: '🔗 Get Link', callback_data: 'adm:get_link' },
      { text: '📁 Old Links', callback_data: 'adm:old_links:0' },
    ],
    [{ text: '📢 Manage Channels / Groups', callback_data: 'adm:channels' }],
  ];
  if (isOwner) {
    rows.push([{ text: '👥 Manage Admins (ON/OFF)', callback_data: 'adm:admins' }]);
  }
  return { inline_keyboard: rows };
}

function cancelKeyboard(label = '❌ Cancel'): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[{ text: label, callback_data: 'adm:cancel' }]],
  };
}

function collectingKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [{ text: '✅ Generate Link', callback_data: 'adm:gen_link' }],
      [{ text: '❌ Cancel', callback_data: 'adm:cancel' }],
    ],
  };
}

export async function sendAdminHome(
  chatId: number,
  isOwner: boolean,
  editMessageId?: number
): Promise<void> {
  const [channels, linksRes, adminsRes] = await Promise.all([
    getActiveChannels(),
    getDb().from('tg_links').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    isOwner
      ? getDb().from('tg_admins').select('user_id', { count: 'exact', head: true }).eq('is_active', true)
      : Promise.resolve({ count: 0 }),
  ]);

  const ownerLine = isOwner ? `\n👥 Active Sub-Admins: <b>${adminsRes.count ?? 0}</b>` : '';
  const text =
    `<b>👑 ${isOwner ? 'Owner Admin Panel' : 'Admin Panel'}</b>\n\n` +
    `📢 Force-Sub Channels/Groups: <b>${channels.length}</b>\n` +
    `🔗 Active Links: <b>${linksRes.count ?? 0}</b>${ownerLine}\n\n` +
    `<i>Neeche se option choose karein:</i>`;

  if (editMessageId) {
    const edited = await editMessageText(chatId, editMessageId, text, {
      reply_markup: adminMenuKeyboard(isOwner),
    });
    if (edited) return;
  }

  await sendMessage(chatId, text, { reply_markup: adminMenuKeyboard(isOwner) });
}

function safePreview(text?: string): string | null {
  if (!text) return null;
  // Slice by full Unicode code points so emojis/surrogate pairs are never split
  const sliced = Array.from(text).slice(0, 100).join('');
  // Strip any stray lone UTF-16 surrogates that Postgres rejects
  const cleaned = sliced.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ''
  );
  return cleaned || null;
}

function extractMessageMeta(msg: TelegramMessage): {
  msgType: string;
  fileId: string | null;
  fileName: string | null;
  fileSize: number | null;
  captionPreview: string | null;
} {
  const captionPreview = safePreview(msg.caption ?? msg.text);

  if (msg.document) {
    return {
      msgType: 'document',
      fileId: msg.document.file_id,
      fileName: msg.document.file_name ?? 'document',
      fileSize: msg.document.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.video) {
    return {
      msgType: 'video',
      fileId: msg.video.file_id,
      fileName: msg.video.file_name ?? 'video.mp4',
      fileSize: msg.video.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return {
      msgType: 'photo',
      fileId: largest.file_id,
      fileName: 'photo.jpg',
      fileSize: largest.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.audio) {
    return {
      msgType: 'audio',
      fileId: msg.audio.file_id,
      fileName: msg.audio.file_name ?? 'audio',
      fileSize: msg.audio.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.voice) {
    return {
      msgType: 'voice',
      fileId: msg.voice.file_id,
      fileName: 'voice.ogg',
      fileSize: msg.voice.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.animation) {
    return {
      msgType: 'animation',
      fileId: msg.animation.file_id,
      fileName: msg.animation.file_name ?? 'animation.gif',
      fileSize: msg.animation.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.sticker) {
    return {
      msgType: 'sticker',
      fileId: msg.sticker.file_id,
      fileName: 'sticker',
      fileSize: msg.sticker.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.video_note) {
    return {
      msgType: 'video_note',
      fileId: msg.video_note.file_id,
      fileName: 'video_note',
      fileSize: msg.video_note.file_size ?? null,
      captionPreview,
    };
  }
  if (msg.text) {
    return {
      msgType: 'text',
      fileId: null,
      fileName: null,
      fileSize: null,
      captionPreview,
    };
  }

  return {
    msgType: 'other',
    fileId: null,
    fileName: null,
    fileSize: null,
    captionPreview,
  };
}

function resolveChatIdentifier(msg: TelegramMessage): string | number | null {
  // Forwarded from a channel/supergroup (legacy field)
  if (msg.forward_from_chat?.id) {
    return msg.forward_from_chat.id;
  }

  // Forwarded from a channel/group (Bot API 7+ forward_origin)
  const origin = msg.forward_origin;
  if (origin && origin['type'] === 'channel') {
    const chat = origin['chat'] as { id?: number } | undefined;
    if (chat?.id) return chat.id;
  }

  const text = msg.text?.trim();
  if (!text) return null;

  // Numeric chat ID like -1001234567890
  if (/^-?\d{5,20}$/.test(text)) {
    return Number(text);
  }

  // @username
  if (/^@[A-Za-z0-9_]{4,}$/.test(text)) {
    return text;
  }

  // https://t.me/username link
  const linkMatch = text.match(/^(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{4,})$/i);
  if (linkMatch) {
    return `@${linkMatch[1]}`;
  }

  return null;
}

async function handleAddChannelMessage(
  msg: TelegramMessage,
  expectedKind: 'channel' | 'group',
  isOwner: boolean
): Promise<void> {
  const chatId = msg.chat.id;
  const identifier = resolveChatIdentifier(msg);

  if (!identifier) {
    await sendMessage(
      chatId,
      `❌ Valid ${expectedKind} ID ya username nahi mila.\n\n` +
        `Aap ye bhej sakte ho:\n` +
        `• Us ${expectedKind} ka koi message yahan <b>forward</b> karo\n` +
        `• Ya <code>@username</code> bhejo\n` +
        `• Ya numeric ID bhejo (e.g. <code>-1001234567890</code>)`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  const chat = await getChat(identifier);
  if (!chat) {
    await sendMessage(
      chatId,
      `❌ Bot is ${expectedKind} ko access nahi kar paa raha.\n\n` +
        `Pehle bot ko is ${expectedKind} me <b>Admin</b> banayein, fir dobara try karein.`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  if (chat.type === 'private') {
    await sendMessage(chatId, `❌ Yeh private chat hai. Channel ya group bhejein.`, {
      reply_markup: cancelKeyboard(),
    });
    return;
  }

  const bot = await getMe();
  if (!bot) {
    await sendMessage(chatId, '❌ Telegram API error. Dobara try karein.');
    return;
  }

  const botMember = await getChatMember(chat.id, bot.id);
  if (!botMember || (botMember.status !== 'administrator' && botMember.status !== 'creator')) {
    await sendMessage(
      chatId,
      `⚠️ Bot <b>${escapeHtml(chat.title ?? String(chat.id))}</b> me Admin nahi hai!\n\n` +
        `Force-sub check karne ke liye pehle bot ko <b>Admin</b> banayein (invite link permission ke saath), fir dobara try karein.`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  // Store pending channel details and ask admin: Normal Join vs Request Mode
  await setUserState(msg.from!.id, 'admin_choose_join_mode', {
    chat_id: chat.id,
    title: chat.title ?? chat.username ?? String(chat.id),
    username: chat.username ?? null,
    chat_type: chat.type,
    existing_invite_link: chat.invite_link ?? null,
  });

  await sendMessage(
    chatId,
    `✅ <b>${escapeHtml(chat.title ?? String(chat.id))}</b> verify ho gaya!\n\n` +
      `Ab <b>Join Mode</b> choose karein:\n` +
      `• <b>📢 Normal Mode:</b> User direct channel/group join karega.\n` +
      `• <b>📩 Request Mode (Private):</b> User join request bhejega aur bot use <b>joined</b> maan lega (owner baad me accept kar lega).`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📢 Normal Join', callback_data: 'adm:ch_mode:normal' },
            { text: '📩 Request Mode', callback_data: 'adm:ch_mode:request' },
          ],
          [{ text: '❌ Cancel', callback_data: 'adm:cancel' }],
        ],
      },
    }
  );
}

async function finalizeAddChannel(
  chatId: number,
  adminId: number,
  joinMode: 'normal' | 'request',
  isOwner: boolean,
  editMessageId?: number
): Promise<void> {
  const state = await getUserState(adminId);
  if (!state || state.state !== 'admin_choose_join_mode') {
    await sendAdminHome(chatId, isOwner, editMessageId);
    return;
  }

  const targetChatId = Number(state.data['chat_id']);
  const title = String(state.data['title'] ?? targetChatId);
  const username = state.data['username'] ? String(state.data['username']) : null;
  const chatType = String(state.data['chat_type'] ?? 'channel') as
    | 'channel'
    | 'group'
    | 'supergroup';
  const existingInvite = state.data['existing_invite_link']
    ? String(state.data['existing_invite_link'])
    : null;

  let inviteLink: string | null = null;
  if (joinMode === 'request') {
    // Always create a dedicated invite link with creates_join_request: true
    inviteLink = await createChatInviteLink(targetChatId, {
      createsJoinRequest: true,
      name: 'Bot Request Link',
    });
    if (!inviteLink) {
      await clearUserState(adminId);
      await sendMessage(
        chatId,
        `⚠️ <b>Request Mode</b> link create nahi ho paaya!\n\n` +
          `Bot ko channel/group me <b>Invite Users via Link</b> permission dein (aur private channel me check karein), fir dobara add karein.`,
        { reply_markup: adminMenuKeyboard(isOwner) }
      );
      return;
    }
  } else {
    inviteLink = username ? `https://t.me/${username}` : existingInvite;
    if (!inviteLink) {
      inviteLink = await exportChatInviteLink(targetChatId);
    }
    if (!inviteLink) {
      await clearUserState(adminId);
      await sendMessage(
        chatId,
        `⚠️ Invite link nahi mil paaya! Bot ko <b>Invite Users via Link</b> permission de kar dobara try karein.`,
        { reply_markup: adminMenuKeyboard(isOwner) }
      );
      return;
    }
  }

  const { error } = await getDb()
    .from('tg_channels')
    .upsert(
      {
        chat_id: targetChatId,
        title,
        username,
        invite_link: inviteLink,
        chat_type: chatType,
        join_mode: joinMode,
        is_active: true,
        added_at: new Date().toISOString(),
      },
      { onConflict: 'chat_id' }
    );

  if (error) {
    console.error('Upsert channel error:', error);
    await sendMessage(chatId, '❌ Database error. Dobara try karein.');
    return;
  }

  await clearUserState(adminId);

  const modeBadge =
    joinMode === 'request'
      ? '📩 <b>Request Mode</b> (request daalte hi user aage badh jayega; owner baad me accept kar lega)'
      : '📢 <b>Normal Join Mode</b>';

  const doneText =
    `✅ <b>${escapeHtml(title)}</b> (${chatType}) force-sub me add ho gaya!\n\n` +
    `Mode: ${modeBadge}\n` +
    `🔗 Invite Link: ${escapeHtml(inviteLink)}\n` +
    `<i>Yeh ab sabhi old aur new links pe automatically lag gaya hai!</i>`;

  if (editMessageId) {
    const edited = await editMessageText(chatId, editMessageId, doneText, {
      reply_markup: adminMenuKeyboard(isOwner),
    });
    if (edited) return;
  }

  await sendMessage(chatId, doneText, { reply_markup: adminMenuKeyboard(isOwner) });
}

async function startDraftLink(
  adminId: number,
  chatId: number,
  hasPassword: boolean,
  password: string | null
): Promise<void> {
  // Clean up any leftover draft by this admin
  await getDb()
    .from('tg_links')
    .delete()
    .eq('created_by', adminId)
    .eq('status', 'draft');

  const token = generateLinkToken();
  let passwordHash: string | null = null;
  let passwordSalt: string | null = null;

  if (hasPassword && password) {
    const hashed = hashPassword(password);
    passwordHash = hashed.hash;
    passwordSalt = hashed.salt;
  }

  const { data: link, error } = await getDb()
    .from('tg_links')
    .insert({
      token,
      has_password: hasPassword,
      password_hash: passwordHash,
      password_salt: passwordSalt,
      status: 'draft',
      item_count: 0,
      created_by: adminId,
    })
    .select('id, token, has_password')
    .single();

  if (error || !link) {
    console.error('Create draft link error:', error);
    await sendMessage(chatId, '❌ Link draft create nahi hua. Dobara try karein.');
    return;
  }

  await setUserState(adminId, 'admin_collecting_items', {
    link_id: link.id,
    token: link.token,
    has_password: hasPassword,
  });

  const lockLabel = hasPassword ? '🔒 5-digit Password SET ho gaya' : '🔓 No Password mode ON';
  await sendMessage(
    chatId,
    `<b>${lockLabel}</b>\n\n` +
      `Ab mujhe vo sabhi messages bhejein ya forward karein jo is link me daalne hain:\n` +
      `• Text SMS\n` +
      `• APK / ZIP / Document (400MB+ bhi instant!)\n` +
      `• Photo / Video / Audio\n\n` +
      `<i>Jo pehle bhejoge vo user ko pehle milega (exact order me). Forwarded tag hide rahega!</i>`,
    { reply_markup: collectingKeyboard() }
  );
}

async function handleCollectingItem(
  msg: TelegramMessage,
  stateData: Record<string, unknown>,
  isOwner: boolean
): Promise<void> {
  const chatId = msg.chat.id;
  const linkId = Number(stateData['link_id']);
  if (!Number.isSafeInteger(linkId)) {
    await clearUserState(msg.from!.id);
    await sendAdminHome(chatId, isOwner);
    return;
  }

  const cfg = getConfig();
  let sourceChatId = msg.chat.id;
  let sourceMessageId = msg.message_id;

  // If private storage channel is configured, copy once immediately (instant server-side copy,
  // strips forward header and protects against admin clearing chat history).
  if (cfg.storageChannelId) {
    const storedMsgId = await copyMessage(cfg.storageChannelId, msg.chat.id, msg.message_id);
    if (storedMsgId) {
      sourceChatId = cfg.storageChannelId;
      sourceMessageId = storedMsgId;
    } else {
      console.warn('Could not copy to STORAGE_CHANNEL_ID, falling back to admin DM source.');
    }
  }

  const meta = extractMessageMeta(msg);
  const { data: orderIndex, error } = await getDb().rpc('tg_add_link_item', {
    p_link_id: linkId,
    p_source_chat_id: sourceChatId,
    p_source_message_id: sourceMessageId,
    p_msg_type: meta.msgType,
    p_file_id: meta.fileId,
    p_file_name: meta.fileName,
    p_file_size: meta.fileSize,
    p_caption_preview: meta.captionPreview,
  });

  if (error) {
    console.error('tg_add_link_item error:', error);
    await sendMessage(chatId, '❌ Item save nahi ho paaya. Dobara bhejein.', {
      reply_markup: collectingKeyboard(),
    });
    return;
  }

  const detail = meta.fileName
    ? `${meta.msgType.toUpperCase()} • ${escapeHtml(meta.fileName)}${meta.fileSize ? ` (${formatBytes(meta.fileSize)})` : ''}`
    : meta.msgType.toUpperCase();

  await sendMessage(
    chatId,
    `✅ <b>Save ho gaya! (#${orderIndex})</b>\n` +
      `📦 ${detail}\n\n` +
      `Kya koi aur add karna hai to bhej do, ya link generate karu?`,
    { reply_markup: collectingKeyboard() }
  );
}

async function handleGenerateLink(
  chatId: number,
  adminId: number,
  isOwner: boolean,
  messageId?: number
): Promise<void> {
  const state = await getUserState(adminId);
  if (!state || state.state !== 'admin_collecting_items') {
    await sendAdminHome(chatId, isOwner, messageId);
    return;
  }

  const linkId = Number(state.data['link_id']);
  const { data: link, error } = await getDb()
    .from('tg_links')
    .select('id, token, has_password, item_count, status')
    .eq('id', linkId)
    .maybeSingle();

  if (error || !link) {
    await clearUserState(adminId);
    await sendMessage(chatId, '❌ Draft link nahi mila.', { reply_markup: adminMenuKeyboard(isOwner) });
    return;
  }

  if (link.item_count <= 0) {
    await sendMessage(
      chatId,
      '⚠️ Abhi tak koi file ya message add nahi kiya!\n\nPehle kam se kam 1 message/file bhejein, fir Generate Link dabayein.',
      { reply_markup: collectingKeyboard() }
    );
    return;
  }

  const { error: updError } = await getDb()
    .from('tg_links')
    .update({ status: 'active' })
    .eq('id', link.id);

  if (updError) {
    console.error('Activate link error:', updError);
    await sendMessage(chatId, '❌ Link generate nahi hua. Dobara try karein.');
    return;
  }

  await clearUserState(adminId);

  const cfg = getConfig();
  const channels = await getActiveChannels();
  const deepLink = `https://t.me/${cfg.botUsername}?start=${link.token}`;

  const text =
    `🎉 <b>Link Ready Hai!</b>\n\n` +
    `${deepLink}\n\n` +
    `📦 Items: <b>${link.item_count}</b> • 🔐 ${link.has_password ? 'Password ON' : 'No Password'} • ⏰ ${cfg.autoDeleteMinutes}m Auto-Delete\n` +
    `📢 Force-Sub: <b>${channels.length}</b>`;

  await sendMessage(chatId, text, {
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📋 Copy Link', copy_text: { text: deepLink } },
          { text: '🚀 Open Link', url: deepLink },
        ],
        [
          {
            text: '📤 Share',
            url: `https://t.me/share/url?url=${encodeURIComponent(deepLink)}`,
          },
          { text: '🏠 Admin Panel', callback_data: 'adm:home' },
        ],
      ],
    },
  });
}

async function showChannelsList(chatId: number, editMessageId?: number): Promise<void> {
  const channels = await getActiveChannels();

  if (channels.length === 0) {
    const text = `<b>📢 Force-Sub Channels / Groups</b>\n\nAbhi koi channel ya group add nahi hai.`;
    const kb: InlineKeyboardMarkup = {
      inline_keyboard: [
        [
          { text: '➕ Add Channel', callback_data: 'adm:add_channel' },
          { text: '➕ Add Group', callback_data: 'adm:add_group' },
        ],
        [{ text: '⬅️ Back', callback_data: 'adm:home' }],
      ],
    };
    if (editMessageId && (await editMessageText(chatId, editMessageId, text, { reply_markup: kb }))) {
      return;
    }
    await sendMessage(chatId, text, { reply_markup: kb });
    return;
  }

  const lines = channels.map((c, idx) => {
    const modeBadge = c.join_mode === 'request' ? '📩 Request' : '📢 Normal';
    return `${idx + 1}. <b>${escapeHtml(c.title)}</b> (${c.chat_type} • ${modeBadge})\n   <a href="${escapeHtml(c.invite_link)}">Invite Link</a>`;
  });

  const buttons = channels.map((c) => [
    { text: `🗑️ Remove: ${c.title.slice(0, 26)}`, callback_data: `adm:del_ch:${c.id}` },
  ]);
  buttons.push([
    { text: '➕ Add Channel', callback_data: 'adm:add_channel' },
    { text: '➕ Add Group', callback_data: 'adm:add_group' },
  ]);
  buttons.push([{ text: '⬅️ Back', callback_data: 'adm:home' }]);

  const text =
    `<b>📢 Active Force-Sub (${channels.length})</b>\n\n` +
    `${lines.join('\n')}\n\n` +
    `<i>Naya channel add karne par old links pe bhi automatic lag jata hai.</i>`;

  if (
    editMessageId &&
    (await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: buttons },
    }))
  ) {
    return;
  }
  await sendMessage(chatId, text, { reply_markup: { inline_keyboard: buttons } });
}

async function showOldLinks(chatId: number, page: number, editMessageId?: number): Promise<void> {
  const safePage = Math.max(0, page);
  const from = safePage * LINKS_PER_PAGE;
  const to = from + LINKS_PER_PAGE - 1;

  const { data, count, error } = await getDb()
    .from('tg_links')
    .select('id, token, has_password, item_count, access_count, created_at', { count: 'exact' })
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .range(from, to);

  if (error) {
    console.error('showOldLinks error:', error);
    await sendMessage(chatId, '❌ Links load nahi ho paaye.');
    return;
  }

  const links = (data ?? []) as Pick<
    TgLinkRow,
    'id' | 'token' | 'has_password' | 'item_count' | 'access_count' | 'created_at'
  >[];
  const total = count ?? 0;

  if (total === 0) {
    const text = `<b>📁 Old Links</b>\n\nAbhi koi active link nahi hai.`;
    const kb: InlineKeyboardMarkup = {
      inline_keyboard: [
        [{ text: '🔗 Get Link', callback_data: 'adm:get_link' }],
        [{ text: '⬅️ Back', callback_data: 'adm:home' }],
      ],
    };
    if (editMessageId && (await editMessageText(chatId, editMessageId, text, { reply_markup: kb }))) {
      return;
    }
    await sendMessage(chatId, text, { reply_markup: kb });
    return;
  }

  const cfg = getConfig();
  const lines = links.map((l, i) => {
    const lock = l.has_password ? '🔒' : '🔓';
    const url = `https://t.me/${cfg.botUsername}?start=${l.token}`;
    return (
      `<b>${from + i + 1}.</b> ${lock} ${l.item_count} items • ${l.access_count} opens\n` +
      `${url}`
    );
  });

  const keyboardRows: InlineKeyboardMarkup['inline_keyboard'] = links.map((l, i) => {
    const url = `https://t.me/${cfg.botUsername}?start=${l.token}`;
    return [
      { text: `📋 Copy #${from + i + 1}`, copy_text: { text: url } },
      {
        text: `🗑️ Delete #${from + i + 1}`,
        callback_data: `adm:del_lk:${l.id}:${safePage}`,
      },
    ];
  });

  const navRow: InlineKeyboardMarkup['inline_keyboard'][number] = [];
  if (safePage > 0) {
    navRow.push({ text: '⬅️ Prev', callback_data: `adm:old_links:${safePage - 1}` });
  }
  if (to + 1 < total) {
    navRow.push({ text: 'Next ➡️', callback_data: `adm:old_links:${safePage + 1}` });
  }
  if (navRow.length > 0) keyboardRows.push(navRow);
  keyboardRows.push([{ text: '🏠 Back to Panel', callback_data: 'adm:home' }]);

  const text =
    `<b>📁 Old Links (Total: ${total})</b>\n\n` +
    `${lines.join('\n\n')}`;

  if (
    editMessageId &&
    (await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: keyboardRows },
    }))
  ) {
    return;
  }
  await sendMessage(chatId, text, { reply_markup: { inline_keyboard: keyboardRows } });
}

async function showAdminsList(chatId: number, editMessageId?: number): Promise<void> {
  const admins = await getAllAdmins();
  const buttons: InlineKeyboardMarkup['inline_keyboard'] = [];

  let body: string;
  if (admins.length === 0) {
    body = `Abhi koi extra admin add nahi hai.\n\n<i>Sirf aap (Owner) bot control kar rahe ho.</i>`;
  } else {
    const lines = admins.map((a, idx) => {
      const badge = a.is_active ? '🟢 ON' : '🔴 OFF';
      const name = a.label ? ` (${escapeHtml(a.label)})` : '';
      return `${idx + 1}. <code>${a.user_id}</code>${name} — <b>${badge}</b>`;
    });
    body = lines.join('\n');

    for (const a of admins) {
      const toggleLabel = a.is_active ? `⏸️ OFF: ${a.user_id}` : `▶️ ON: ${a.user_id}`;
      buttons.push([
        { text: toggleLabel, callback_data: `adm:tog_ad:${a.user_id}:${a.is_active ? 0 : 1}` },
        { text: '🗑️ Remove', callback_data: `adm:del_ad:${a.user_id}` },
      ]);
    }
  }

  buttons.push([{ text: '➕ Add New Admin', callback_data: 'adm:add_admin' }]);
  buttons.push([{ text: '⬅️ Back', callback_data: 'adm:home' }]);

  const text = `<b>👥 Manage Admins (${admins.length})</b>\n\n${body}`;

  if (
    editMessageId &&
    (await editMessageText(chatId, editMessageId, text, {
      reply_markup: { inline_keyboard: buttons },
    }))
  ) {
    return;
  }
  await sendMessage(chatId, text, { reply_markup: { inline_keyboard: buttons } });
}

async function handleAddAdminMessage(msg: TelegramMessage): Promise<void> {
  const chatId = msg.chat.id;
  const ownerId = msg.from!.id;

  let targetUserId: number | null = null;
  let label: string | null = null;

  // Case 1: Forwarded message from the user
  if (msg.forward_from?.id) {
    targetUserId = msg.forward_from.id;
    label = msg.forward_from.username
      ? `@${msg.forward_from.username}`
      : msg.forward_from.first_name;
  } else if (msg.forward_origin && msg.forward_origin['type'] === 'user') {
    const sender = msg.forward_origin['sender_user'] as
      | { id?: number; username?: string; first_name?: string }
      | undefined;
    if (sender?.id) {
      targetUserId = sender.id;
      label = sender.username ? `@${sender.username}` : (sender.first_name ?? null);
    }
  }

  // Case 2: Numeric user ID (optionally followed by a label/name)
  if (!targetUserId && msg.text) {
    const match = msg.text.trim().match(/^(\d{5,20})(?:\s+(.+))?$/);
    if (match) {
      targetUserId = Number(match[1]);
      label = match[2]?.trim().slice(0, 40) || null;
    }
  }

  if (!targetUserId || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
    await sendMessage(
      chatId,
      `❌ Valid User ID nahi mila!\n\n` +
        `Aap ye bhej sakte ho:\n` +
        `• Numeric ID (e.g. <code>123456789</code> ya <code>123456789 Rahul</code>)\n` +
        `• Ya us user ka koi message yahan <b>forward</b> karo`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  const cfg = getConfig();
  if (targetUserId === cfg.adminId) {
    await sendMessage(chatId, '⚠️ Aap already Owner / Super Admin hain!', {
      reply_markup: adminMenuKeyboard(true),
    });
    await clearUserState(ownerId);
    return;
  }

  const { error } = await getDb()
    .from('tg_admins')
    .upsert(
      {
        user_id: targetUserId,
        label,
        is_active: true,
        added_by: ownerId,
        added_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );

  if (error) {
    console.error('Add admin error:', error);
    await sendMessage(chatId, '❌ Admin add nahi hua. Dobara try karein.');
    return;
  }

  await clearUserState(ownerId);
  await sendMessage(
    chatId,
    `✅ New Admin add ho gaya!\n\n` +
      `🆔 User ID: <code>${targetUserId}</code>${label ? `\n👤 Name: <b>${escapeHtml(label)}</b>` : ''}\n` +
      `🟢 Status: <b>ON</b>\n\n` +
      `<i>Ab aap Manage Admins se kabhi bhi ON/OFF ya Remove kar sakte hain.</i>`,
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: '👥 Manage Admins', callback_data: 'adm:admins' }],
          [{ text: '🏠 Admin Panel', callback_data: 'adm:home' }],
        ],
      },
    }
  );
}

export async function handleAdminMessage(msg: TelegramMessage, isOwner: boolean): Promise<void> {
  const adminId = msg.from!.id;
  const chatId = msg.chat.id;
  const text = msg.text?.trim() ?? '';
  const isSlashCmd = text.startsWith('/');
  const cmdName = isSlashCmd ? text.split(/\s+/)[0].toLowerCase().split('@')[0] : '';

  if (cmdName === '/cancel') {
    const existing = await getUserState(adminId);
    if (existing?.state === 'admin_collecting_items') {
      const linkId = Number(existing.data['link_id']);
      if (Number.isSafeInteger(linkId)) {
        await getDb().from('tg_links').delete().eq('id', linkId).eq('status', 'draft');
      }
    }
    await clearUserState(adminId);
    await sendAdminHome(chatId, isOwner);
    return;
  }

  if (cmdName === '/start' || cmdName === '/admin') {
    await clearUserState(adminId);
    await sendAdminHome(chatId, isOwner);
    return;
  }

  // Silently ignore any unknown slash commands (e.g. /env, /api, /debug, /hack, etc.)
  // from both sub-admins and owner so nothing leaks and no backdoor probing works.
  if (isSlashCmd) {
    return;
  }

  const state = await getUserState(adminId);
  if (!state) {
    // Sub-admins sending random/idle messages get ZERO response; only owner sees home panel.
    if (isOwner) {
      await sendAdminHome(chatId, isOwner);
    }
    return;
  }

  if (state.state === 'admin_add_channel') {
    await handleAddChannelMessage(msg, 'channel', isOwner);
    return;
  }

  if (state.state === 'admin_add_group') {
    await handleAddChannelMessage(msg, 'group', isOwner);
    return;
  }

  if (state.state === 'admin_add_admin') {
    if (!isOwner) {
      await clearUserState(adminId);
      await sendAdminHome(chatId, isOwner);
      return;
    }
    await handleAddAdminMessage(msg);
    return;
  }

  if (state.state === 'admin_awaiting_password') {
    if (!/^\d{5}$/.test(text)) {
      await sendMessage(
        chatId,
        '⚠️ Please sirf <b>5-digit number</b> password bhejein (e.g. <code>12345</code>), ya neeche <b>No Password</b> button dabayein.',
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: '🔓 No Password', callback_data: 'adm:no_pass' }],
              [{ text: '❌ Cancel', callback_data: 'adm:cancel' }],
            ],
          },
        }
      );
      return;
    }

    await startDraftLink(adminId, chatId, true, text);
    return;
  }

  if (state.state === 'admin_collecting_items') {
    await handleCollectingItem(msg, state.data, isOwner);
    return;
  }

  // If admin opened a deep link to test it, verify password / deliver files normally
  // (typing /start, /admin, or /cancel brings back the Admin Panel).
  if (state.state === 'user_awaiting_password') {
    await handleUserMessage(msg);
    return;
  }

  await sendAdminHome(chatId, isOwner);
}

export async function handleAdminCallback(
  query: TelegramCallbackQuery,
  isOwner: boolean
): Promise<void> {
  const adminId = query.from.id;
  const chatId = query.message?.chat.id;
  const messageId = query.message?.message_id;
  const data = query.data ?? '';

  if (!chatId) {
    await answerCallbackQuery(query.id);
    return;
  }

  if (data === 'adm:home') {
    await answerCallbackQuery(query.id);
    await clearUserState(adminId);
    await sendAdminHome(chatId, isOwner, messageId);
    return;
  }

  if (data === 'adm:cancel') {
    const existing = await getUserState(adminId);
    if (existing?.state === 'admin_collecting_items') {
      const linkId = Number(existing.data['link_id']);
      if (Number.isSafeInteger(linkId)) {
        await getDb().from('tg_links').delete().eq('id', linkId).eq('status', 'draft');
      }
    }
    await clearUserState(adminId);
    await answerCallbackQuery(query.id, 'Cancelled');
    await sendAdminHome(chatId, isOwner, messageId);
    return;
  }

  // Owner-only admin management callbacks
  if (
    data === 'adm:admins' ||
    data === 'adm:add_admin' ||
    data.startsWith('adm:tog_ad:') ||
    data.startsWith('adm:del_ad:')
  ) {
    if (!isOwner) {
      await answerCallbackQuery(query.id, '⛔ Sirf Owner hi admins manage kar sakta hai!', true);
      return;
    }

    if (data === 'adm:admins') {
      await answerCallbackQuery(query.id);
      await showAdminsList(chatId, messageId);
      return;
    }

    if (data === 'adm:add_admin') {
      await answerCallbackQuery(query.id);
      await setUserState(adminId, 'admin_add_admin', {});
      await sendMessage(
        chatId,
        `<b>➕ Add New Admin</b>\n\n` +
          `Naye admin ka:\n` +
          `• Numeric Telegram User ID bhejein (e.g. <code>123456789</code> ya <code>123456789 Name</code>)\n` +
          `• Ya us user ka koi message yahan <b>Forward</b> karein`,
        { reply_markup: cancelKeyboard() }
      );
      return;
    }

    if (data.startsWith('adm:tog_ad:')) {
      const parts = data.split(':');
      const targetId = Number(parts[2]);
      const nextActive = parts[3] === '1';
      if (Number.isSafeInteger(targetId)) {
        await getDb().from('tg_admins').update({ is_active: nextActive }).eq('user_id', targetId);
        if (!nextActive) {
          await clearUserState(targetId);
        }
      }
      await answerCallbackQuery(query.id, nextActive ? '🟢 Admin ON!' : '🔴 Admin OFF!');
      await showAdminsList(chatId, messageId);
      return;
    }

    if (data.startsWith('adm:del_ad:')) {
      const targetId = Number(data.slice('adm:del_ad:'.length));
      if (Number.isSafeInteger(targetId)) {
        await Promise.all([
          getDb().from('tg_admins').delete().eq('user_id', targetId),
          clearUserState(targetId),
        ]);
      }
      await answerCallbackQuery(query.id, '🗑️ Admin Removed!');
      await showAdminsList(chatId, messageId);
      return;
    }
  }

  if (data === 'adm:add_channel') {
    await answerCallbackQuery(query.id);
    await setUserState(adminId, 'admin_add_channel', {});
    await sendMessage(
      chatId,
      `<b>➕ Add Channel (Force Subscribe)</b>\n\n` +
        `1. Pehle is bot ko apne channel me <b>Admin</b> banayein.\n` +
        `2. Fir us channel ka koi message yahan <b>Forward</b> karein, ya <code>@username</code> / <code>-100...</code> ID bhejein.`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  if (data === 'adm:add_group') {
    await answerCallbackQuery(query.id);
    await setUserState(adminId, 'admin_add_group', {});
    await sendMessage(
      chatId,
      `<b>➕ Add Group (Force Subscribe)</b>\n\n` +
        `1. Pehle is bot ko apne group me <b>Admin</b> banayein (Invite link permission ke saath).\n` +
        `2. Fir us group ka <code>@username</code> ya numeric ID (e.g. <code>-1001234567890</code>) yahan bhejein.`,
      { reply_markup: cancelKeyboard() }
    );
    return;
  }

  if (data === 'adm:ch_mode:normal' || data === 'adm:ch_mode:request') {
    const mode = data.endsWith(':request') ? 'request' : 'normal';
    await answerCallbackQuery(query.id, mode === 'request' ? '📩 Request Mode' : '📢 Normal Mode');
    await finalizeAddChannel(chatId, adminId, mode, isOwner, messageId);
    return;
  }

  if (data === 'adm:channels') {
    await answerCallbackQuery(query.id);
    await showChannelsList(chatId, messageId);
    return;
  }

  if (data.startsWith('adm:del_ch:')) {
    const chId = Number(data.slice('adm:del_ch:'.length));
    if (Number.isSafeInteger(chId)) {
      await getDb().from('tg_channels').delete().eq('id', chId);
    }
    await answerCallbackQuery(query.id, 'Removed!');
    await showChannelsList(chatId, messageId);
    return;
  }

  if (data === 'adm:get_link') {
    await answerCallbackQuery(query.id);
    await setUserState(adminId, 'admin_awaiting_password', {});
    await sendMessage(
      chatId,
      `<b>🔗 Get New Link</b>\n\n` +
        `Is link ke liye <b>5-digit password</b> bhejein (jaise <code>48291</code>).\n` +
        `Ya agar password nahi lagana hai to <b>No Password</b> button dabayein:`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔓 No Password', callback_data: 'adm:no_pass' }],
            [{ text: '❌ Cancel', callback_data: 'adm:cancel' }],
          ],
        },
      }
    );
    return;
  }

  if (data === 'adm:no_pass') {
    await answerCallbackQuery(query.id, 'No Password mode');
    await startDraftLink(adminId, chatId, false, null);
    return;
  }

  if (data === 'adm:gen_link') {
    await answerCallbackQuery(query.id);
    await handleGenerateLink(chatId, adminId, isOwner, messageId);
    return;
  }

  if (data.startsWith('adm:old_links:')) {
    const page = Number.parseInt(data.slice('adm:old_links:'.length), 10) || 0;
    await answerCallbackQuery(query.id);
    await showOldLinks(chatId, page, messageId);
    return;
  }

  if (data.startsWith('adm:del_lk:')) {
    const parts = data.split(':');
    const linkId = Number(parts[2]);
    const page = Number.parseInt(parts[3] ?? '0', 10) || 0;
    if (Number.isSafeInteger(linkId)) {
      await getDb().from('tg_links').delete().eq('id', linkId);
    }
    await answerCallbackQuery(query.id, '🗑️ Link Deleted!');
    await showOldLinks(chatId, page, messageId);
    return;
  }

  await answerCallbackQuery(query.id);
}
