import { waitUntil } from '@vercel/functions';
import { getConfig } from '../lib/config.js';
import { safeEqual } from '../lib/crypto.js';
import { deleteJoinRequest, isAuthorizedAdmin, recordJoinRequest } from '../lib/db.js';
import { handleAdminCallback, handleAdminMessage } from '../lib/admin.js';
import { handleUserCallback, handleUserMessage, handleUserStartWithToken } from '../lib/user.js';
import { runOpportunisticCleanup } from '../lib/cleanup.js';
import type { TelegramUpdate } from '../lib/types.js';

export function GET(): Response {
  return Response.json({
    ok: true,
    service: 'tg-forcesub-vault-bot',
    status: 'running',
  });
}

export async function POST(request: Request): Promise<Response> {
  let cfg;
  try {
    cfg = getConfig();
  } catch (err) {
    console.error('Configuration error:', err);
    return new Response('Server misconfigured', { status: 500 });
  }

  // Verify Telegram webhook secret token header (constant-time)
  const receivedSecret = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!receivedSecret || !safeEqual(receivedSecret, cfg.webhookSecret)) {
    return new Response('Unauthorized', { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  try {
    if (update.chat_join_request) {
      // Save pending join request (do NOT auto-approve; owner accepts later!)
      await recordJoinRequest(
        update.chat_join_request.chat.id,
        update.chat_join_request.from.id
      );
    } else if (update.chat_member) {
      // Whenever a user joins (accepted) OR leaves/is kicked, remove any stale join request
      // row so that leaving later ALWAYS triggers force-sub immediately!
      const cm = update.chat_member;
      const status = cm.new_chat_member?.status;
      const targetUserId = cm.new_chat_member?.user?.id;
      if (
        targetUserId &&
        (status === 'member' ||
          status === 'administrator' ||
          status === 'creator' ||
          status === 'left' ||
          status === 'kicked')
      ) {
        await deleteJoinRequest(cm.chat.id, targetUserId);
      }
    } else if (update.callback_query) {
      const query = update.callback_query;
      const fromId = query.from.id;
      const data = query.data ?? '';

      if (data.startsWith('usr:')) {
        // Allows both normal users and admins (when testing links) to verify joins
        await handleUserCallback(query);
      } else {
        const auth = await isAuthorizedAdmin(fromId);
        if (auth.isAdmin) {
          await handleAdminCallback(query, auth.isOwner);
        }
        // Non-admin or OFF admin clicking any admin callback is silently ignored
      }
    } else if (update.message && update.message.chat.type === 'private') {
      const msg = update.message;
      const fromId = msg.from?.id;

      if (fromId) {
        const text = msg.text?.trim() ?? '';
        const auth = await isAuthorizedAdmin(fromId);

        if (auth.isAdmin) {
          // If admin opens a deep link (/start <token>), let them preview the user flow
          if (text.startsWith('/start ')) {
            const token = text.slice('/start '.length).trim();
            if (token) {
              await handleUserStartWithToken(msg.chat.id, fromId, token);
            } else {
              await handleAdminMessage(msg, auth.isOwner);
            }
          } else {
            await handleAdminMessage(msg, auth.isOwner);
          }
        } else {
          await handleUserMessage(msg);
        }
      }
    }

    // Trigger throttled auto-delete cleanup in background without delaying Telegram reply
    waitUntil(
      runOpportunisticCleanup().catch((err) => {
        console.error('Opportunistic cleanup error:', err);
      })
    );
  } catch (err) {
    console.error('Webhook processing error:', err);
    // Return 200 to prevent Telegram from retrying poison updates indefinitely
  }

  return new Response('OK', { status: 200 });
}
