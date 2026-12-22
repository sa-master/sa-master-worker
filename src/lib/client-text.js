/* Те, що клієнт написав своїми словами: опис робіт / питання + коментар. */

const MAX_LENGTH = 1500; // ліміт повідомлення Telegram — 4096 разом з рештою

export function clientText(req) {
  let details = req?.request_details;
  if (typeof details === "string") {
    try {
      details = JSON.parse(details);
    } catch {
      details = null;
    }
  }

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
