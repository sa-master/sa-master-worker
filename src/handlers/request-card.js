import {
  answerCallbackQuery,
  callTelegram,
  editMessageText,
  removeMessage,
} from "../lib/telegram.js";
import { buildStatusButtons, canChangeStatus } from "../lib/telegram-buttons.js";
import { statusLabel } from "../lib/statuses.js";
import { askTransferRows, buildReplyRows } from "../lib/reply.js";
import { clientTextLine, contactChannelLine } from "../lib/client-text.js";
import { canOfferTransfer } from "../lib/transfer.js";
import { ensureTable, getRequestChat } from "./client-chat.js";

/* Одна картка на заявку з сайту в чаті власника.
 *
 * Нова подія надсилає картку внизу чату й прибирає попередню, дрібна зміна
 * тихо оновлює картку на місці. Перший рядок — значок, код заявки і стан:
 * за ним «відповідь» власника на картку йде клієнту (див. client-chat.js).
 */

const CLOSED = ["completed", "cancelled"];
const BACK = { text: "📋 Усі заявки", callback_data: "ls:o" }; // спільний список у sa-master-bot

export function calculatorUrl(requestCode, token, workerOrigin, env) {
  if (!token || !env.CALCULATOR_URL) return "";

  const url = new URL(env.CALCULATOR_URL);

  url.searchParams.set("request", requestCode);
  url.searchParams.set("token", token);
  url.searchParams.set("api", workerOrigin);

  return url.toString();
}

async function chatLines(env, requestId) {
  const rows = (await env.DB.prepare(`
    SELECT content, author_type
    FROM events
    WHERE request_id = ? AND event_type = 'chat_message'
    ORDER BY id DESC
    LIMIT 5
  `).bind(requestId).all()).results || [];

  return rows.reverse().map((row) =>
    `${row.author_type === "client" ? "💬" : "➡️"} ${row.content}`);
}

/* Під карткою лише те, що робимо найчастіше. Решта — за «Ще»,
 * а «Вже відповів» — у «Відповісти». */
export function cardButtons(req, calculator) {
  const code = req.request_code;
  return [
    ...buildReplyRows(req),
    ...buildStatusButtons(code, req.status, calculator),
    ...(canOfferTransfer(req)
      ? [[{ text: "🤝 Передати майстрам", callback_data: `transfer_to_jobs:${code}` }]]
      : []),
    [{ text: "⋯ Ще", callback_data: `more:${code}` }],
  ];
}

function moreButtons(req) {
  const code = req.request_code;
  return [
    [{ text: "ℹ️ Деталі", callback_data: `details:${code}` }],
    ...askTransferRows(req),
    ...(canChangeStatus(req.status, "cancelled")
      ? [[{ text: "🗄 Закрити заявку", callback_data: `status:${code}:cancelled` }]]
      : []),
    [{ text: "⬅️ Назад", callback_data: `request_open:${code}` }],
  ];
}

/* head: { icon, text } — якщо треба сказати щось інше, ніж статус. */
export async function buildRequestCard(env, req, origin, head = null) {
  const code = req.request_code;
  const name = req.name || "Клієнт";

  if (CLOSED.includes(req.status)) {
    return {
      text: `✔️ ${code} · ${name} · ${statusLabel(req.status)}`,
      buttons: [[{ text: "ℹ️ Деталі", callback_data: `details:${code}` }]],
    };
  }

  const chat = await getRequestChat(env, req.id);
  const talk = await chatLines(env, req.id);
  const h = head || (chat?.waiting_since
    ? { icon: "🏠", text: "чекає на відповідь" }
    : { icon: "🏠", text: statusLabel(req.status) });

  const text = [
    `${h.icon} ${code} · ${h.text}`,
    "",
    `👤 ${name}`,
    `📞 ${req.phone || "—"}`,
    contactChannelLine(req),
    `🔧 ${req.type_label || req.type || "—"}`,
    `📍 ${req.location || "—"}`,
    req.address ? `🏠 ${req.address}` : null,
    req.project ? `📐 Дизайн-проєкт: ${req.project}` : null,
    req.timing ? `🗓 Початок: ${req.timing}` : null,
    req.consultation_date ? `📅 Консультація: ${req.consultation_date}` : null,
    clientTextLine(req),
    req.transferred_to_jobs ? "🤝 Передано майстрам" : null,
    ...(talk.length ? ["", ...talk] : []),
    chat?.client_tg_id ? "\nКлієнт у боті. Щоб написати йому, свайпніть це повідомлення." : null,
  ].filter((line) => line !== null).join("\n");

  const buttons = cardButtons(req, calculatorUrl(code, req.estimate_token, origin, env));

  return { text, buttons };
}

const requestById = (env, id) => env.DB.prepare(`
  SELECT * FROM requests WHERE id = ? LIMIT 1
`).bind(id).first();

async function setCard(env, requestId, messageId) {
  await ensureTable(env);
  await env.DB.prepare(`
    UPDATE request_chats SET card_message_id = ? WHERE request_id = ?
  `).bind(messageId, requestId).run();
}

/* Запам'ятати надіслану картку, попередню прибрати. */
export async function trackCard(env, requestId, messageId) {
  try {
    const previous = (await getRequestChat(env, requestId))?.card_message_id;
    await setCard(env, requestId, messageId);
    if (previous && previous !== messageId) await removeMessage(env, env.CHAT_ID, previous);
  } catch (err) {
    console.error("Track card failed:", err);
  }
}

export async function dropCard(env, requestId) {
  try {
    const previous = (await getRequestChat(env, requestId))?.card_message_id;
    if (!previous) return;
    await setCard(env, requestId, null);
    await removeMessage(env, env.CHAT_ID, previous);
  } catch (err) {
    console.error("Drop card failed:", err);
  }
}

/* Нова картка внизу чату. */
export async function pushCard(env, requestId, origin, head = null, silent = false) {
  const req = await requestById(env, requestId);
  if (!req) return { ok: false };

  const { text, buttons } = await buildRequestCard(env, req, origin, head);
  const sent = await callTelegram(env, "sendMessage", {
    chat_id: env.CHAT_ID,
    text,
    disable_web_page_preview: true,
    disable_notification: silent,
    reply_markup: { inline_keyboard: buttons },
  });
  if (sent.ok) await trackCard(env, requestId, sent.result.message_id);
  return sent;
}

/* Тихо оновити картку і повідомлення, в якому натиснуто кнопку. */
export async function refreshCard(env, requestId, origin, pressedId = null) {
  const req = await requestById(env, requestId);
  if (!req) return;

  const { text, buttons } = await buildRequestCard(env, req, origin);
  const tracked = (await getRequestChat(env, requestId))?.card_message_id;

  if (tracked) {
    const edited = await editMessageText(env, env.CHAT_ID, tracked, text, buttons);
    // картку видалили вручну: надсилаємо нову без звуку
    if (!edited.ok && !pressedId && !/not modified/i.test(edited.description || "")) {
      await pushCard(env, requestId, origin, null, true);
    }
  }
  if (pressedId && pressedId !== tracked) {
    await editMessageText(env, env.CHAT_ID, pressedId, text, [...buttons, [BACK]]);
  }
}

/* «Ще»: та сама картка, інші кнопки. Повертає true, якщо кнопка звідси. */
export async function handleMoreCallback(env, cq, origin) {
  const [action, code] = String(cq.data || "").split(":");
  if (action !== "more") return false;

  const req = await env.DB.prepare(`
    SELECT * FROM requests WHERE request_code = ? LIMIT 1
  `).bind(code).first();
  if (!req) {
    await answerCallbackQuery(env, cq.id, "❌ Заявку не знайдено", true);
    return true;
  }

  const { text, buttons } = await buildRequestCard(env, req, origin);
  await editMessageText(
    env,
    cq.message.chat.id,
    cq.message.message_id,
    text,
    CLOSED.includes(req.status) ? buttons : moreButtons(req)
  );
  await answerCallbackQuery(env, cq.id, "");
  return true;
}
