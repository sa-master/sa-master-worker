import { callTelegram, removeMessage, answerCallbackQuery } from "../lib/telegram.js";
import { refusalKeyboard, replyText } from "../lib/reply.js";
import { statusLabel } from "../lib/statuses.js";
import { canOfferTransfer } from "../lib/transfer.js";
import { publishRequestToJobs } from "./bridge.js";
import { dropCard, pushCard, refreshCard } from "./request-card.js";

/* Переписка з клієнтом через бота + нагадування про заявки без відповіді.
 *
 * Клієнт після заявки на сайті відкриває t.me/<бот>?start=req_<token>,
 * і його чат прив'язується до заявки. Повідомлення клієнтів і власника
 * сюди пересилає sa-master-bot (він тримає webhook бота).
 *
 * Власник відповідає кнопкою або звичайною «відповіддю» на картку заявки
 * (request-card.js): за кодом у першому рядку знаємо, кому писати.
 * Той самий вираз є в sa-master-bot (CLIENT_CHAT_RE), міняти разом.
 */

const BOT_USERNAME = "sa_master_pro_bot";
const CLIENT_CHAT_RE = /^\S+ (SM-R-\d{4}-\d+) · /;
const LINK_TTL_DAYS = 30;

const REMIND_FROM_HOUR = 8; // за Києвом
const REMIND_TO_HOUR = 21;

// Скільки заявка чекає на власника, перш ніж піти майстрам (якщо клієнт дозволив)
const URGENT_TIMING = "Якнайшвидше";
const TRANSFER_MINUTES = 120;
const URGENT_TRANSFER_MINUTES = 30;

let tableReady = false;

export async function ensureTable(env) {
  if (tableReady) return;
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS request_chats (
      request_id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      client_tg_id TEXT,
      linked_at TEXT,
      waiting_since TEXT,
      reminders INTEGER NOT NULL DEFAULT 0,
      reminded_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      transfer_due_at TEXT,
      card_message_id INTEGER,
      prompt_message_id INTEGER
    )
  `).run();
  // таблиця могла з'явитися раніше за ці колонки
  for (const column of ["transfer_due_at TEXT", "card_message_id INTEGER", "prompt_message_id INTEGER"]) {
    try {
      await env.DB.prepare(`ALTER TABLE request_chats ADD COLUMN ${column}`).run();
    } catch (err) {
      if (!/duplicate column/i.test(String(err?.message || err))) throw err;
    }
  }
  tableReady = true;
}

function cut(value, max) {
  const chars = Array.from(String(value || ""));
  return chars.length > max ? chars.slice(0, max).join("") + "…" : chars.join("");
}

/* Історія в «Деталях». Повідомлення вже доставлено, тож помилка тут не критична. */
export async function logChat(env, req, author, text) {
  try {
    await env.DB.prepare(`
      INSERT INTO events (object_id, request_id, event_type, content, author_type)
      VALUES (?, ?, 'chat_message', ?, ?)
    `).bind(
      req.object_id || null,
      req.id,
      `${author === "client" ? "Клієнт" : "Ви"}: ${cut(text, 300)}`,
      author === "client" ? "client" : "system"
    ).run();
  } catch (err) {
    console.error("Chat log failed:", err);
  }
}

export const requestByCode = (env, code) => env.DB.prepare(`
  SELECT * FROM requests WHERE request_code = ? LIMIT 1
`).bind(code).first();

/* =========================================================
 * Стан чату заявки
 * ========================================================= */

/* Нова заявка: повертає посилання для клієнта або null. Помилка тут
 * не повинна зірвати саму заявку. */
export async function createRequestChat(env, requestId, req = {}) {
  try {
    await ensureTable(env);
    const token = crypto.randomUUID().replaceAll("-", "");
    await env.DB.prepare(`
      INSERT INTO request_chats (request_id, token, waiting_since, transfer_due_at)
      VALUES (?, ?, CURRENT_TIMESTAMP, ?)
    `).bind(requestId, token, canOfferTransfer(req) ? transferDueAt(req.timing) : null).run();
    return `https://t.me/${BOT_USERNAME}?start=req_${token}`;
  } catch (err) {
    console.error("Create request chat failed:", err);
    return null;
  }
}

export async function getRequestChat(env, requestId) {
  try {
    await ensureTable(env);
    return await env.DB.prepare(`
      SELECT * FROM request_chats WHERE request_id = ? LIMIT 1
    `).bind(requestId).first();
  } catch (err) {
    console.error("Get request chat failed:", err);
    return null;
  }
}

export async function markAnswered(env, requestId) {
  try {
    await ensureTable(env);
    await env.DB.prepare(`
      UPDATE request_chats
      SET waiting_since = NULL, reminders = 0, reminded_at = NULL, transfer_due_at = NULL
      WHERE request_id = ?
    `).bind(requestId).run();
  } catch (err) {
    console.error("Mark answered failed:", err);
  }
}

export async function markWaiting(env, requestId) {
  await env.DB.prepare(`
    UPDATE request_chats
    SET
      reminders = CASE WHEN waiting_since IS NULL THEN 0 ELSE reminders END,
      waiting_since = COALESCE(waiting_since, CURRENT_TIMESTAMP)
    WHERE request_id = ?
  `).bind(requestId).run();
}

/* =========================================================
 * Клієнт → власник
 * ========================================================= */

async function linkClient(env, msg, token, origin) {
  const say = (text) => callTelegram(env, "sendMessage", { chat_id: msg.chat.id, text });

  await ensureTable(env);
  const chat = await env.DB.prepare(`
    SELECT request_id, client_tg_id
    FROM request_chats
    WHERE token = ?
      AND created_at > datetime('now', '-${LINK_TTL_DAYS} days')
    LIMIT 1
  `).bind(token).first();

  const tgId = String(msg.from.id);

  if (!chat || (chat.client_tg_id && chat.client_tg_id !== tgId)) {
    await say("Це посилання вже недійсне. Якщо потрібна допомога, залиште нову заявку на sa-master.pro.");
    return;
  }

  if (tgId === String(env.CHAT_ID)) {
    await say("Цю кнопку натискає клієнт. Щоб перевірити чат, відкрийте посилання з іншого акаунта Telegram.");
    return;
  }

  const req = await env.DB.prepare(`
    SELECT * FROM requests WHERE id = ? LIMIT 1
  `).bind(chat.request_id).first();
  if (!req) return;

  await env.DB.prepare(`
    UPDATE request_chats
    SET client_tg_id = ?, linked_at = CURRENT_TIMESTAMP
    WHERE request_id = ?
  `).bind(tgId, req.id).run();

  await say(
    `Вітаю! Вашу заявку ${req.request_code} отримано. Відповідь надійде сюди. ` +
    "Якщо хочете щось додати, напишіть або надішліть фото в цей чат."
  );

  if (!chat.client_tg_id) await refreshCard(env, req.id, origin);
}

/* Повертає true, якщо повідомлення належить до чату із заявкою. */
export async function handleClientMessage(env, msg, origin) {
  if (!msg?.from?.id || msg.chat?.type !== "private") return false;

  const start = String(msg.text || "").match(/^\/start req_([0-9a-f]{32})$/);
  if (start) {
    await linkClient(env, msg, start[1], origin);
    return true;
  }

  await ensureTable(env);
  const req = await env.DB.prepare(`
    SELECT r.*
    FROM request_chats c
    JOIN requests r ON r.id = c.request_id
    WHERE c.client_tg_id = ?
      AND (
        r.status NOT IN ('completed', 'cancelled')
        OR r.updated_at > datetime('now', '-${LINK_TTL_DAYS} days')
      )
    ORDER BY c.linked_at DESC, c.request_id DESC
    LIMIT 1
  `).bind(String(msg.from.id)).first();
  if (!req) return false;

  // Фото й файли йдуть окремим повідомленням над карткою
  if (!msg.text) {
    const copied = await callTelegram(env, "copyMessage", {
      chat_id: env.CHAT_ID,
      from_chat_id: msg.chat.id,
      message_id: msg.message_id,
      disable_notification: true,
    });
    if (!copied.ok) {
      await callTelegram(env, "sendMessage", {
        chat_id: msg.chat.id,
        text: "Не вдалося передати повідомлення. Спробуйте, будь ласка, ще раз.",
      });
      return true;
    }
  }

  await markWaiting(env, req.id);
  await logChat(env, req, "client", msg.text || msg.caption || "файл або фото");
  await pushCard(env, req.id, origin, { icon: "💬", text: `${req.name || "Клієнт"} пише` });

  return true;
}

/* =========================================================
 * Власник → клієнт
 * ========================================================= */

export const NOT_DELIVERED =
  "❌ Не доставлено: клієнт закрив чат із ботом. Напишіть йому в месенджер або подзвоніть.";

/* send(chatId) → відповідь Telegram. Повертає true, якщо доставлено. */
export async function deliver(env, req, text, send) {
  const chat = await getRequestChat(env, req.id);
  if (!chat?.client_tg_id) return false;

  const result = await send(chat.client_tg_id);
  if (!result.ok) {
    // 403 = клієнт заблокував бота: повертаємо кнопки месенджерів
    if (result.error_code === 403) {
      await env.DB.prepare(`
        UPDATE request_chats SET client_tg_id = NULL WHERE request_id = ?
      `).bind(req.id).run();
    }
    return false;
  }

  await markAnswered(env, req.id);
  await logChat(env, req, "owner", text);
  return true;
}

/* Власник відповів на повідомлення з кодом заявки. */
export async function handleOwnerReply(env, msg, origin) {
  const code = String(msg.reply_to_message?.text || "").match(CLIENT_CHAT_RE)?.[1];
  if (!code || !msg.reply_to_message.from?.is_bot) return false;

  const req = await requestByCode(env, code);
  const ok = req && await deliver(
    env,
    req,
    msg.text || msg.caption || "файл або фото",
    (chatId) => callTelegram(env, "copyMessage", {
      chat_id: chatId,
      from_chat_id: msg.chat.id,
      message_id: msg.message_id,
    })
  );

  if (!ok) {
    await callTelegram(env, "sendMessage", {
      chat_id: msg.chat.id,
      text: req && !(await getRequestChat(env, req.id))?.client_tg_id
        ? `Клієнт не відкрив чат у боті. Напишіть йому в месенджер або подзвоніть: ${req.phone || "—"}`
        : NOT_DELIVERED,
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    });
    return true;
  }

  // Прибираємо підказку й сам текст: він уже є в картці
  const prompt = (await getRequestChat(env, req.id))?.prompt_message_id;
  if (prompt) {
    await env.DB.prepare(`
      UPDATE request_chats SET prompt_message_id = NULL WHERE request_id = ?
    `).bind(req.id).run();
    await removeMessage(env, msg.chat.id, prompt);
  }
  if (msg.text) await removeMessage(env, msg.chat.id, msg.message_id);
  await pushCard(env, req.id, origin, { icon: "✅", text: "надіслано клієнту" }, true);
  return true;
}

/* Кнопки чату. Повертає true, якщо кнопка звідси. */
export async function handleChatCallback(env, cq, origin) {
  const [action, code, template] = String(cq.data || "").split(":");
  if (!["chat_write", "chat_cancel", "chat_send", "chat_answered"].includes(action)) return false;

  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const req = await requestByCode(env, code);

  if (!req) {
    await answerCallbackQuery(env, cq.id, "❌ Заявку не знайдено", true);
    return true;
  }

  if (action === "chat_answered") {
    await markAnswered(env, req.id);
    await refreshCard(env, req.id, origin, messageId);
    await answerCallbackQuery(env, cq.id, "Нагадувань не буде");
    return true;
  }

  if (action === "chat_write") {
    const previous = (await getRequestChat(env, req.id))?.prompt_message_id;
    const prompt = await callTelegram(env, "sendMessage", {
      chat_id: chatId,
      text: `✉️ ${code} · ${req.name || "Клієнт"}\nНапишіть повідомлення для клієнта. Можна додати фото.`,
      // не force_reply: через нього Telegram назавжди ховає нижнє меню.
      // Наступне повідомлення власника сюди спрямує sa-master-bot (trackClientDraft).
      reply_markup: { inline_keyboard: [[{ text: "✖️ Скасувати", callback_data: `chat_cancel:${code}` }]] },
    });
    if (prompt.ok) {
      await env.DB.prepare(`
        UPDATE request_chats SET prompt_message_id = ? WHERE request_id = ?
      `).bind(prompt.result.message_id, req.id).run();
      if (previous) await removeMessage(env, chatId, previous);
    }
    await answerCallbackQuery(env, cq.id, "");
    return true;
  }

  if (action === "chat_cancel") {
    await env.DB.prepare(`
      UPDATE request_chats SET prompt_message_id = NULL WHERE request_id = ?
    `).bind(req.id).run();
    await removeMessage(env, chatId, messageId);
    await answerCallbackQuery(env, cq.id, "Скасовано");
    return true;
  }

  // Рахуємо надісланим лише той шаблон, який справді є
  const index = ["0", "1", "2", "3"].includes(template) ? Number(template) : 0;
  const draft = replyText(req, index, canOfferTransfer(req));
  const keyboard = refusalKeyboard(req, index);
  const ok = await deliver(env, req, draft, (to) => callTelegram(env, "sendMessage", {
    chat_id: to,
    text: draft,
    ...(keyboard && { reply_markup: keyboard }),
  }));

  if (ok) await refreshCard(env, req.id, origin, messageId);
  await answerCallbackQuery(env, cq.id, ok ? "Надіслано" : NOT_DELIVERED, !ok);
  return true;
}

/* =========================================================
 * Нагадування (sa-master-bot викликає кожні 5 хвилин)
 * ========================================================= */

const kyivClock = (date) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
}).format(date);

const kyivHour = () => Number(kyivClock(new Date()).slice(0, 2));

/* Термінова: рівно за 30 хв. Звичайна: за 2 години робочого часу (8:00–21:00). */
export function transferDueAt(timing, now = new Date()) {
  const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  let time = now.getTime();
  if (timing === URGENT_TIMING) return utc(time + URGENT_TRANSFER_MINUTES * 60000);

  let left = TRANSFER_MINUTES;
  for (let guard = 0; guard < 10; guard++) {
    const [h, m] = kyivClock(new Date(time)).split(":").map(Number);
    const minute = h * 60 + m;
    let skip = 0;
    if (h < REMIND_FROM_HOUR) skip = REMIND_FROM_HOUR * 60 - minute;
    else if (h >= REMIND_TO_HOUR) skip = (24 + REMIND_FROM_HOUR) * 60 - minute;
    if (skip) {
      time += skip * 60000;
      continue;
    }
    const today = REMIND_TO_HOUR * 60 - minute;
    if (left <= today) break;
    time += today * 60000;
    left -= today;
  }
  return utc(time + left * 60000);
}

/* Власник не відреагував вчасно, а клієнт дозволив передачу: віддаємо майстрам. */
export async function runAutoTransfer(env, origin) {
  await ensureTable(env);
  const rows = (await env.DB.prepare(`
    SELECT r.*
    FROM request_chats c
    JOIN requests r ON r.id = c.request_id
    WHERE c.transfer_due_at <= datetime('now')
      AND r.status = 'new'
      AND COALESCE(r.transferred_to_jobs, 0) = 0
    ORDER BY c.transfer_due_at
    LIMIT 3
  `).all()).results || [];

  let moved = 0;
  for (const req of rows) {
    // Одна спроба: якщо міст не спрацював, він сам повідомить власника,
    // а заявка лишиться в нагадуваннях і ранковому списку.
    const claim = await env.DB.prepare(`
      UPDATE request_chats SET transfer_due_at = NULL
      WHERE request_id = ? AND transfer_due_at IS NOT NULL
    `).bind(req.id).run();
    if (!claim.meta?.changes || !canOfferTransfer(req)) continue;

    const result = await publishRequestToJobs(env, req, "віддано майстрам, бо минув час");
    if (!result.ok) continue;
    moved++;

    await markAnswered(env, req.id);
    try {
      await env.DB.prepare(`
        INSERT INTO events (object_id, request_id, event_type, content, author_type)
        VALUES (?, ?, 'transferred_to_jobs', 'Передано майстрам: минув час на рішення', 'system')
      `).bind(req.object_id || null, req.id).run();
    } catch (err) {
      console.error("Auto transfer log failed:", err);
    }
    // У новому боті заявка отримує свою картку з номером, ця вже зайва
    if (result.new_request_id) await dropCard(env, req.id);
    else await pushCard(env, req.id, origin, { icon: "📤", text: "віддано майстрам, бо минув час" }, true);
  }
  return moved;
}

/* Для ранкового списку sa-master-bot. */
export async function listPending(env) {
  await ensureTable(env);
  const rows = (await env.DB.prepare(`
    SELECT r.request_code AS code, r.name
    FROM request_chats c
    JOIN requests r ON r.id = c.request_id
    WHERE c.waiting_since IS NOT NULL
      AND r.status NOT IN ('completed', 'cancelled')
      AND r.created_at > datetime('now', '-14 days')
    ORDER BY c.waiting_since
    LIMIT 15
  `).all()).results || [];
  return rows.map((r) => ({ code: r.code, name: cut(r.name || "Клієнт", 40) }));
}

/* Для спільного списку заявок у sa-master-bot. Передані майстрам активні
 * заявки там уже є під своїм номером, тож тут лише ті, де клієнт щось написав. */
export async function listRequests(env, closed) {
  await ensureTable(env);
  const rows = (await env.DB.prepare(`
    SELECT r.request_code AS code, r.name, r.status, c.waiting_since
    FROM requests r
    LEFT JOIN request_chats c ON c.request_id = r.id
    WHERE ${closed
      ? "r.status IN ('completed', 'cancelled')"
      : "r.status NOT IN ('completed', 'cancelled') AND (COALESCE(r.transferred_to_jobs, 0) = 0 OR c.waiting_since IS NOT NULL)"}
    ORDER BY r.id DESC
    LIMIT 20
  `).all()).results || [];
  return rows.map((r) => ({
    code: r.code,
    name: cut(r.name || "Клієнт", 40),
    icon: closed ? "✔️" : r.waiting_since ? "💬" : "🏠",
    label: !closed && r.waiting_since ? "чекає на відповідь" : statusLabel(r.status).toLowerCase(),
  }));
}

/* Службове повідомлення клієнту (майстра знайдено тощо). true = доставлено. */
export async function notifyClient(env, { code, text } = {}) {
  const req = code && text ? await requestByCode(env, code) : null;
  const chat = req ? await getRequestChat(env, req.id) : null;
  if (!chat?.client_tg_id) return false;
  const sent = await callTelegram(env, "sendMessage", { chat_id: chat.client_tg_id, text: cut(text, 3500) });
  return Boolean(sent.ok);
}

function waitingLabel(minutes) {
  if (minutes < 60) return `${minutes} хв`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} год` : `${Math.floor(hours / 24)} дн`;
}

export async function runReminders(env, origin, hour = kyivHour()) {
  if (hour < REMIND_FROM_HOUR || hour >= REMIND_TO_HOUR) return 0;
  await ensureTable(env);

  // Перше нагадування: за годину, друге ще за 3 години, третє й останнє ще за 12.
  // Якщо заявка сама піде майстрам: одне нагадування за пів години до цього.
  // Термінові («Якнайшвидше»): без повторів, лише одне повідомлення за 30 хв,
  // і тільки коли передати майстрам не можна.
  const rows = (await env.DB.prepare(`
    SELECT
      r.id,
      COALESCE(r.timing, '') = 'Якнайшвидше' AS urgent,
      CAST((julianday('now') - julianday(c.waiting_since)) * 1440 AS INTEGER) AS minutes,
      c.transfer_due_at
    FROM request_chats c
    JOIN requests r ON r.id = c.request_id
    WHERE c.waiting_since IS NOT NULL
      AND r.status NOT IN ('completed', 'cancelled')
      AND (
        (c.transfer_due_at IS NOT NULL AND c.reminders = 0
          AND COALESCE(r.timing, '') != 'Якнайшвидше'
          AND c.transfer_due_at <= datetime('now', '+30 minutes'))
        OR (c.transfer_due_at IS NULL AND c.reminders = 0 AND c.waiting_since <= datetime('now',
          CASE WHEN r.timing = 'Якнайшвидше' THEN '-30 minutes' ELSE '-60 minutes' END))
        OR (c.transfer_due_at IS NULL AND COALESCE(r.timing, '') != 'Якнайшвидше' AND (
          (c.reminders = 1 AND c.reminded_at <= datetime('now', '-3 hours'))
          OR (c.reminders = 2 AND c.reminded_at <= datetime('now', '-12 hours'))
        ))
      )
    ORDER BY c.waiting_since
    LIMIT 3
  `).all()).results || [];

  let reminded = 0;
  for (const row of rows) {
    const sent = await pushCard(env, row.id, origin, {
      icon: row.urgent ? "🔥" : "⏰",
      text: row.transfer_due_at
        ? `о ${kyivClock(new Date(`${row.transfer_due_at.replace(" ", "T")}Z`))} віддам майстрам`
        : `${row.urgent ? "термінова, " : ""}чекає на відповідь ${waitingLabel(row.minutes)}`,
    });
    if (!sent.ok) continue;
    reminded++;
    await env.DB.prepare(`
      UPDATE request_chats
      SET reminders = reminders + 1, reminded_at = CURRENT_TIMESTAMP
      WHERE request_id = ?
    `).bind(row.id).run();
  }
  return reminded;
}
