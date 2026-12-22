/* Те, що клієнт написав своїми словами: опис робіт / питання + коментар. */

const MAX_LENGTH = 1500; // ліміт повідомлення Telegram — 4096 разом з рештою

const CHANNEL_LABELS = {
  viber: "Viber",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  call: "Подзвонити",
};

function requestDetails(req) {
  const details = req?.request_details;
  if (typeof details !== "string") return details || null;
  try {
    return JSON.parse(details);
  } catch {
    return null;
  }
}

/* Куди клієнт просив відповісти: viber | telegram | whatsapp | call | "" */
export function contactChannel(req) {
  const channel = requestDetails(req)?.contact_channel;
  return Object.hasOwn(CHANNEL_LABELS, channel) ? channel : "";
}

export function contactChannelLine(req) {
  const channel = contactChannel(req);
  return channel ? `💬 Відповідь: ${CHANNEL_LABELS[channel]}` : null;
}

export function clientText(req) {
  const details = requestDetails(req);

  const main = String(details?.work_description || details?.question || "").trim();
  const notes = String(req?.notes || "").trim();

  // У заявках від майстрів notes уже містить той самий опис
  const parts = main && notes.includes(main) ? [notes] : [main, notes];
  const text = parts.filter(Boolean).join("\n");

  const chars = Array.from(text);
  return chars.length > MAX_LENGTH
    ? chars.slice(0, MAX_LENGTH).join("") + "…"
    : text;
}

/* Рядок для повідомлення або null, якщо клієнт нічого не написав. */
export function clientTextLine(req) {
  const text = clientText(req);
  return text ? `📝 ${text}` : null;
}
