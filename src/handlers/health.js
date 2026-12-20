import { json } from "../lib/json.js";
import { flags } from "../lib/flags.js";

export async function handleHealth(request, env, headers) {
  return json(
    {
      ok: true,
      environment: env.ENVIRONMENT || "unknown",
      bindings: {
        DB: !!env.DB,
        FILES: !!env.FILES,
        BOT_TOKEN: !!env.BOT_TOKEN,
        CHAT_ID: !!env.CHAT_ID,
        ADMIN_TOKEN: !!env.ADMIN_TOKEN,
      },
      // Етап 1: видно, чи увімкнено тарифні обмеження (для швидкої перевірки після деплою)
      flags: flags(env),
      time: new Date().toISOString(),
    },
    headers
  );
}
