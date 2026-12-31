export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  invite_link?: string;
}

export interface TelegramFileBase {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  forward_origin?: Record<string, unknown>;
  forward_from_chat?: TelegramChat;
  forward_from?: TelegramUser;
  document?: TelegramFileBase;
  video?: TelegramFileBase;
  audio?: TelegramFileBase;
  voice?: TelegramFileBase;
  animation?: TelegramFileBase;
  sticker?: TelegramFileBase;
  video_note?: TelegramFileBase;
  photo?: TelegramFileBase[];
  media_group_id?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramChatJoinRequest {
  chat: TelegramChat;
  from: TelegramUser;
  date: number;
}

export interface TelegramChatMemberUpdated {
  chat: TelegramChat;
  from: TelegramUser;
  date: number;
  new_chat_member: {
    user: TelegramUser;
    status: string;
    is_member?: boolean;
  };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  chat_join_request?: TelegramChatJoinRequest;
  chat_member?: TelegramChatMemberUpdated;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  copy_text?: { text: string };
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface TgChannelRow {
  id: number;
  chat_id: number;
  title: string;
  username: string | null;
  invite_link: string;
  chat_type: 'channel' | 'group' | 'supergroup';
  join_mode: 'normal' | 'request';
  is_active: boolean;
  added_at: string;
}

export interface TgLinkRow {
  id: number;
  token: string;
  has_password: boolean;
  password_hash: string | null;
  password_salt: string | null;
  status: 'draft' | 'active';
  item_count: number;
  access_count: number;
  created_by: number;
  created_at: string;
}

export interface TgLinkItemRow {
  id: number;
  link_id: number;
  order_index: number;
  source_chat_id: number;
  source_message_id: number;
  msg_type: string;
  file_id: string | null;
  file_name: string | null;
  file_size: number | null;
  caption_preview: string | null;
}

export interface TgUserStateRow {
  user_id: number;
  state: string;
  data: Record<string, unknown>;
  updated_at: string;
}

export interface TgAdminRow {
  user_id: number;
  label: string | null;
  is_active: boolean;
  added_by: number;
  added_at: string;
}
