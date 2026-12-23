import { clientText, contactChannel, contactChannelLine } from "./client-text.js";
import { asksInRefusal, canAskTransfer } from "./transfer.js";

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
    body: (place, { canTransfer, asks }) => asks
      ? `Дякуємо за заявку${place}. На жаль, зараз не зможемо взяти цю роботу. Показати вашу заявку іншим майстрам?`
      : canTransfer
      ? `Дякуємо за заявку${place}. На жаль, зараз не зможемо взятися за цю роботу. Якщо ви не проти, покажемо заявку іншим майстрам, можливо, хтось із них зможе вам допомогти.`
      : `Дякуємо за заявку${place}. На жаль, зараз не зможемо взяти цю роботу. Вибачте за незручності.`,
  },
];

export function replyText(req, index, canTransfer = false) {
  const name = cut(String(req.name || "").trim().split(/\s+/)[0], 30);
  const place = cut(req.location, 60);
  const hello = `Доброго дня${name ? `, ${name}` : ""}! Це SA-MASTER. `;
  const context = { hasText: Boolean(clientText(req)), canTransfer, asks: asksInRefusal(req) };
  const build = (p) => hello + TEMPLATES[index].body(p, context);

  const full = build(place ? ` (${place})` : "");
  return full.length <= COPY_LIMIT ? full : build("");
}

/* Відмова з питанням про інших майстрів: клієнт у боті відповідає кнопкою. */
export function refusalKeyboard(req, index) {
  if (!TEMPLATES[index].refusal || !asksInRefusal(req)) return null;
  return consentKeyboard(req, "✅ Так");
}

export function consentKeyboard(req, yes) {
  return {
    inline_keyboard: [[
      { text: yes, callback_data: `consent:${req.request_code}:yes` },
      { text: "Ні", callback_data: `consent:${req.request_code}:no` },
    ]],
  };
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

const askButton = (req) => ({
  text: "🤝 Спитати згоду на передачу",
  callback_data: `ask_transfer:${req.request_code}`,
});

export function askTransferRows(req) {
  return canAskTransfer(req) ? [[askButton(req)]] : [];
}

const agreedButton = (req) => ({
  text: "✅ Клієнт погодився",
  callback_data: `ask_yes:${req.request_code}`,
});

/* Номер телефону майстри не бачать: у sa-master-bot вимкнено share_client_contact. */
export function consentText(req) {
  return `Можемо показати вашу заявку ${req.request_code} іншим майстрам, можливо, хтось із них зможе взятися. ` +
    "Ваш номер телефону їм не показуємо. Ви не проти?";
}

/* Екран «Спитати згоду»: { text, buttons }. */
export function buildConsentScreen(req, env, chat = null) {
  const linked = Boolean(chat?.client_tg_id);
  const draft = linked ? consentText(req) : `Доброго дня! Це SA-MASTER. ${consentText(req)}`;
  const phone = String(req.phone || "").replace(/\D/g, "");

  return {
    text: [
      `🤝 ЗГОДА НА ПЕРЕДАЧУ · ${req.request_code}`,
      `👤 ${req.name || "—"}`,
      "",
      "Текст для клієнта:",
      "",
      draft,
      "",
      linked
        ? "Клієнт побачить під текстом кнопки «Так» і «Ні». Якщо погодиться, у вас з'явиться «Передати майстрам»."
        : "Клієнт не в боті. Надішліть текст у месенджер, а коли погодиться, натисніть «Клієнт погодився».",
    ].join("\n"),
    buttons: [
      ...(linked
        ? [[{ text: "📨 Надіслати клієнту", callback_data: `ask_send:${req.request_code}` }]]
        : [
            ...(phone ? [messengerButtons(req, phone, draft, env)] : []),
            [{ text: "📋 Скопіювати текст", copy_text: { text: draft } }],
          ]),
      [agreedButton(req)],
      [{ text: "⬅️ До заявки", callback_data: `request_open:${req.request_code}` }],
    ],
  };
}

/* Поки заявка чекає відповіді, власник може позначити, що вже відповів
 * телефоном чи в месенджері: тоді бот не нагадуватиме. */
export function answeredRows(req, chat) {
  if (!chat?.waiting_since || CLOSED_STATUSES.includes(req.status)) return [];
  return [[{ text: "✅ Вже відповів", callback_data: `chat_answered:${req.request_code}` }]];
}

/* Якщо клієнт обрав месенджер на сайті — показуємо лише його,
 * інакше всі: дізнатися за номером, де є клієнт, бот не може. */
function messengerButtons(req, phone, draft, env) {
  const encoded = encodeURIComponent(draft);
  const all = {
    telegram: { text: "Telegram", url: `https://t.me/+${phone}?text=${encoded}` },
    whatsapp: { text: "WhatsApp", url: `https://wa.me/${phone}?text=${encoded}` },
  };

  if (env.CALCULATOR_URL) {
    // Кнопки Telegram не приймають viber:// — відкриваємо через сторінку сайту
    const url = new URL("/viber.html", env.CALCULATOR_URL).href;
    all.viber = { text: "Viber", url: `${url}#${phone}/${encoded}` };
  }

  const chosen = all[contactChannel(req)];
  return chosen ? [chosen] : Object.values(all);
}

/* Екран відповіді: { text, buttons }.
 * canTransfer — клієнт дозволив передачу і заявку ще не передано.
 * chat — рядок request_chats: чи відкрив клієнт чат у боті і чи чекає відповіді. */
export function buildReplyScreen(req, rawIndex, env, canTransfer = false, chat = null) {
  const index = TEMPLATES[rawIndex] ? Number(rawIndex) : 0;
  const draft = replyText(req, index, canTransfer);
  const written = clientText(req);
  const phone = String(req.phone || "").replace(/\D/g, "");
  const asks = Boolean(TEMPLATES[index].refusal) && asksInRefusal(req);

  const text = [
    `✍️ ВІДПОВІДЬ · ${req.request_code}`,
    `👤 ${req.name || "—"}`,
    `📞 ${req.phone || "—"}`,
    contactChannelLine(req),
    written ? `📝 ${written}` : null,
    "",
    "Текст для клієнта:",
    "",
    draft,
    "",
    chat?.client_tg_id
      ? asks
        ? "Під текстом клієнт побачить кнопки «Так» і «Ні». Якщо погодиться, у вас з'явиться «Передати майстрам»."
        : "Клієнт на зв'язку в боті. Надішліть цей текст або напишіть свій."
      : asks
        ? "Оберіть, куди надіслати. Коли клієнт погодиться, натисніть «Клієнт погодився»."
        : "Оберіть, куди надіслати. Перед надсиланням текст можна змінити.",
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
      ...(chat?.client_tg_id
        ? [
            [{ text: "📨 Надіслати цей текст", callback_data: `chat_send:${req.request_code}:${index}` }],
            [{ text: "✏️ Написати свій", callback_data: `chat_write:${req.request_code}` }],
          ]
        : [
            messengerButtons(req, phone, draft, env),
            [{ text: "📋 Скопіювати текст", copy_text: { text: draft } }],
          ]),
      ...answeredRows(req, chat),
      ...(TEMPLATES[index].refusal && canTransfer ? [[transferButton(req)]] : []),
      ...(asks
        ? [[agreedButton(req)]]
        : TEMPLATES[index].refusal ? askTransferRows(req) : []),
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
