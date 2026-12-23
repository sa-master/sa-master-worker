import { answerCallbackQuery, callTelegram, editMessageText } from "../lib/telegram.js";
import { buildConsentScreen, consentKeyboard, consentText } from "../lib/reply.js";
import { canAskTransfer } from "../lib/transfer.js";
import { deliver, getRequestChat, logChat, markWaiting, NOT_DELIVERED, requestByCode } from "./client-chat.js";
import { pushCard, refreshCard } from "./request-card.js";

/* Згода клієнта на передачу заявки іншим майстрам, якщо на сайті він її не дав.
 *
 * Власник: ask_transfer (екран), ask_send (питання клієнту в бот),
 * ask_yes (клієнт погодився телефоном чи в месенджері).
 * Те саме питання йде й у готовій відмові (refusalKeyboard у reply.js).
 * Клієнт: consent:<код>:yes|no. Цю кнопку сюди пересилає sa-master-bot.
 * Згода лише відкриває кнопку «Передати майстрам», сама заявка нікуди не йде.
 */

async function saveConsent(env, req, value) {
  await env.DB.prepare(`
    UPDATE requests
    SET
      request_details = json_set(
        CASE WHEN json_valid(request_details) THEN request_details ELSE '{}' END,
        '$.transfer_consent', ?
      ),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(value, req.id).run();
}

/* Кнопки власника. Повертає true, якщо кнопка звідси. */
export async function handleConsentCallback(env, cq, origin) {
  const [action, code] = String(cq.data || "").split(":");
  if (!["ask_transfer", "ask_send", "ask_yes"].includes(action)) return false;

  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const req = await requestByCode(env, code);

  if (!req || !canAskTransfer(req)) {
    if (req) await refreshCard(env, req.id, origin, messageId);
    await answerCallbackQuery(env, cq.id, req ? "Питати вже не потрібно" : "❌ Заявку не знайдено", !req);
    return true;
  }

  const showScreen = async () => {
    const { text, buttons } = buildConsentScreen(req, env, await getRequestChat(env, req.id));
    await editMessageText(env, chatId, messageId, text, buttons);
  };

  if (action === "ask_transfer") {
    await showScreen();
    await answerCallbackQuery(env, cq.id, "");
    return true;
  }

  if (action === "ask_yes") {
    await saveConsent(env, req, "yes");
    await logChat(env, req, "owner", "клієнт погодився на передачу майстрам");
    await refreshCard(env, req.id, origin, messageId);
    await answerCallbackQuery(env, cq.id, "Тепер заявку можна передати майстрам");
    return true;
  }

  const draft = consentText(req);
  const ok = await deliver(env, req, draft, (to) => callTelegram(env, "sendMessage", {
    chat_id: to,
    text: draft,
    reply_markup: consentKeyboard(req, "✅ Так, не проти"),
  }));

  if (ok) await refreshCard(env, req.id, origin, messageId);
  else await showScreen(); // клієнт міг закрити чат: покажемо месенджери
  await answerCallbackQuery(env, cq.id, ok ? "Надіслано" : NOT_DELIVERED, !ok);
  return true;
}

/* Відповідь клієнта на питання. Повертає true, якщо кнопка звідси. */
export async function handleClientConsent(env, cq, origin) {
  const match = String(cq.data || "").match(/^consent:(SM-R-\d{4}-\d+):(yes|no)$/);
  if (!match) return false;

  const [, code, value] = match;
  const req = await requestByCode(env, code);
  const chat = req && await getRequestChat(env, req.id);

  // Відповісти може лише той, чий чат прив'язано до цієї заявки
  if (!chat?.client_tg_id || chat.client_tg_id !== String(cq.from?.id)) {
    await answerCallbackQuery(env, cq.id, "Ця кнопка вже недійсна", true);
    return true;
  }

  const finish = (text) => cq.message
    ? editMessageText(env, cq.message.chat.id, cq.message.message_id, text, [])
    : null;

  if (!canAskTransfer(req)) {
    await finish(req.transferred_to_jobs
      ? `Заявку ${code} уже показано майстрам.`
      : `Відповідь щодо заявки ${code} вже отримано.`);
    await answerCallbackQuery(env, cq.id, "");
    return true;
  }

  const yes = value === "yes";
  const asked = cq.message?.text || consentText(req); // питання могло бути у відмові
  await saveConsent(env, req, value);
  await finish(yes
    ? `${asked}\n\n✅ Ви погодилися. Якщо хтось із майстрів візьметься, напишемо вам сюди.`
    : `${asked}\n\nВи відмовилися. Іншим майстрам заявку не показуємо.`);
  await answerCallbackQuery(env, cq.id, "Дякуємо за відповідь");

  await logChat(env, req, "client", yes ? "Так, можна показати майстрам" : "Ні, майстрам не показувати");
  if (yes) await markWaiting(env, req.id); // далі крок власника: нагадаємо, якщо забуде
  await pushCard(env, req.id, origin, yes
    ? { icon: "🤝", text: "клієнт дозволив передати" }
    : { icon: "🏠", text: "клієнт проти передачі" });
  return true;
}
