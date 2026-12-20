/* FEATURE FLAGS екосистеми SA-MASTER.
 * Значення задаються у wrangler.toml → [vars] (або в Cloudflare → Settings → Variables).
 * ENABLE_PAYWALL = "false" — система працює як раніше, тарифні обмеження вимкнені.
 * ENABLE_PAYWALL = "true"  — вмикаються обмеження тарифів master/pro (Етап 2).
 * Усе, крім точного "true", вважаємо вимкненим — помилка в конфігу не заблокує людей. */
export function flags(env) {
  return {
    paywall: String(env?.ENABLE_PAYWALL || "").trim().toLowerCase() === "true",
  };
}
