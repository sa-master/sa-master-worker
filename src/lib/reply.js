import { clientText } from "./client-text.js";

/* Відповідь клієнту із заявки (лише для власника).
 *
 * Бот не може написати клієнту сам: Telegram дозволяє це лише
 * з тими, хто вже запускав бота. Тому бот показує готовий текст,
 * а кнопка відкриває чат із клієнтом, де текст уже підставлено.
 */

const CLOSED_STATUSES = ["completed", "cancelled"];
const COPY_LIMIT = 256; // ліміт copy_text у Telegram Bot API

function cut(value, max) {
  // Array.from — щоб не розрізати емодзі навпіл
  return Array.from(String(value || "").trim()).slice(0, max).join("");
}

const TEMPLATES = [
  {
    label: "Уточнити",
    body: (place, { hasText }) => hasText
      ? `Отримали вашу заявку${place}. Хочу уточнити кілька деталей, щоб зорієнтувати по вартості. Коли вам зручно поговорити?`
      : `Отримали вашу заявку${place}. Підкажіть, будь ласка, що саме потрібно зробити і коли вам зручно поговорити?`,
  },
  {
    label: "Огляд",
    body: (place) =>
      `Отримали вашу заявку${place}. Щоб точно оцінити роботи, хочу під’їхати й подивитися на місці. Який день і час вам зручні?`,
  },
  {
    label: "Не додзвонився",
    body: (place) =>
      `Телефонував щодо вашої заявки${place}, але не додзвонився. Напишіть, будь ласка, коли вам зручно поговорити.`,
  },
  {
    label: "Відмовити",
    refusal: true,
    body: (place, { canTransfer }) => canTransfer
      ? `Дякуємо за заявку${place}. На жаль, зараз не зможемо взяти цю роботу. Можемо передати її іншому перевіреному майстру. Підходить вам такий варіант?`
      : `Дякуємо за заявку${place}. На жаль, зараз не зможемо взяти цю роботу. Вибачте за незручності.`,
  },
];

export function replyText(req, index, canTransfer = false) {
  const name = cut(String(req.name || "").trim().split(/\s+/)[0], 30);
  const place = cut(req.location, 60);
  const hello = `Доброго дня${name ? `, ${name}` : ""}! Це SA-MASTER. `;
  const context = { hasText: Boolean(clientText(req)), canTransfer };
  const build = (p) => hello + TEMPLATES[index].body(p, context);

  const full = build(place ? ` (${place})` : "");
  return full.length <= COPY_LIMIT ? full : build("");
}

/* Рядок з кнопкою для картки заявки: [] якщо відповідати вже нікому. */
export function buildReplyRows(req) {
  if (!req?.phone || CLOSED_STATUSES.includes(req.status)) return [];

  return [[{
    text: "✍️ Відповісти",
    callback_data: `reply:${req.request_code}:0`,
  }]];
}

const transferButton = (req) => ({
  text: "🤝 Передати майстрам",
  callback_data: `transfer_to_jobs:${req.request_code}`,
});

/* Екран відповіді: { text, buttons }.
 * canTransfer — клієнт дозволив передачу і заявку ще не передано. */
export function buildReplyScreen(req, rawIndex, canTransfer = false) {
  const index = TEMPLATES[rawIndex] ? Number(rawIndex) : 0;
  const draft = replyText(req, index, canTransfer);
  const written = clientText(req);
  const phone = String(req.phone || "").replace(/\D/g, "");
  const encoded = encodeURIComponent(draft);

  const text = [
    `✍️ ВІДПОВІДЬ · ${req.request_code}`,
    `👤 ${req.name || "—"}`,
    `📞 ${req.phone || "—"}`,
    written ? `📝 ${written}` : null,
    "",
    "Текст для клієнта:",
    "",
    draft,
    "",
    "Оберіть, куди надіслати. Перед надсиланням текст можна змінити. Для Viber чи SMS скопіюйте його.",
  ].filter((line) => line !== null).join("\n");

  const choices = TEMPLATES.map((template, i) => ({
    text: `${i === index ? "✅ " : ""}${template.label}`,
    callback_data: `reply:${req.request_code}:${i}`,
  }));

  return {
    text,
    buttons: [
      choices.slice(0, 2),
      choices.slice(2),
      [
        { text: "Telegram", url: `https://t.me/+${phone}?text=${encoded}` },
        { text: "WhatsApp", url: `https://wa.me/${phone}?text=${encoded}` },
      ],
      [{ text: "📋 Скопіювати текст", copy_text: { text: draft } }],
      ...(TEMPLATES[index].refusal && canTransfer ? [[transferButton(req)]] : []),
      [{ text: "⬅️ До заявки", callback_data: `request_open:${req.request_code}` }],
    ],
  };
}

/* Перед остаточною відмовою пропонуємо передати заявку іншим майстрам. */
export function buildCancelScreen(req) {
  return {
    text: [
      `❌ ВІДМОВА · ${req.request_code}`,
      `👤 ${req.name || "—"}`,
      "",
      "Клієнт дозволив передати заявку іншим майстрам. Передати замість відмови?",
      "",
      "Після відмови заявка закриється остаточно. Клієнт повідомлення не отримає, напишіть йому самі.",
    ].join("\n"),
    buttons: [
      [transferButton(req)],
      [{
        text: "✍️ Написати клієнту про відмову",
        callback_data: `reply:${req.request_code}:${TEMPLATES.findIndex((t) => t.refusal)}`,
      }],
      [{ text: "❌ Усе одно відмовити", callback_data: `cancel_now:${req.request_code}` }],
      [{ text: "⬅️ До заявки", callback_data: `request_open:${req.request_code}` }],
    ],
  };
}
