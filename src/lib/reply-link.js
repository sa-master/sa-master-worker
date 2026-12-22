/* Кнопка «Відповісти» у заявці (лише для власника).
 *
 * Відкриває sa-master.pro/reply.html з готовим текстом для клієнта.
 * Дані йдуть після # — браузер не передає цю частину на сервер,
 * тому телефон клієнта не потрапляє в журнали.
 */

const MAX_URL_LENGTH = 1900;
const CLOSED_STATUSES = ["completed", "cancelled"];

function cut(value, max) {
  // Array.from — щоб не розрізати емодзі навпіл
  return Array.from(String(value || "").trim()).slice(0, max).join("");
}

function toBase64Url(text) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function workDescription(req) {
  try {
    const details = typeof req.request_details === "string"
      ? JSON.parse(req.request_details)
      : req.request_details;
    return details?.work_description || req.notes || "";
  } catch {
    return req.notes || "";
  }
}

export function replyUrl(req, env) {
  if (!req?.phone || !env.CALCULATOR_URL) return "";

  const data = {
    c: req.request_code,
    n: cut(req.name, 40),
    p: req.phone,
    l: cut(req.location, 80),
    a: cut(req.address, 80),
    d: cut(workDescription(req), 250),
  };

  const url = new URL("/reply.html", env.CALCULATOR_URL);
  url.hash = toBase64Url(JSON.stringify(data));

  // Задовге посилання в кнопці може зірвати надсилання всієї заявки,
  // тож спершу жертвуємо подробицями.
  if (url.href.length > MAX_URL_LENGTH) {
    url.hash = toBase64Url(JSON.stringify({ c: data.c, n: data.n, p: data.p }));
  }

  return url.href;
}

/* Повертає рядки клавіатури: [] якщо кнопка не потрібна. */
export function buildReplyRows(req, env) {
  if (CLOSED_STATUSES.includes(req?.status)) return [];

  const url = replyUrl(req, env);
  return url ? [[{ text: "✍️ Відповісти", url }]] : [];
}
