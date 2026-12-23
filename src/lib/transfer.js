/* Чи можна передати заявку майстрам: лише за згодою клієнта. */

function transferConsent(req) {
  if (!req?.request_details) return null;
  try {
    const details = typeof req.request_details === "string"
      ? JSON.parse(req.request_details)
      : req.request_details;
    return details?.transfer_consent || null;
  } catch {
    return null;
  }
}

export function requestAllowsMasterTransfer(req) {
  return transferConsent(req) === "yes";
}

/* Згоди ще немає, а роботу не розпочато: можна спитати клієнта. */
export function canAskTransfer(req) {
  return ["new", "processing", "estimate"].includes(req.status) &&
    !req.transferred_to_jobs && !requestAllowsMasterTransfer(req);
}

/* Питаємо одразу у відмові. Хто вже відповів «Ні», того вдруге самі не питаємо. */
export function asksInRefusal(req) {
  return canAskTransfer(req) && transferConsent(req) !== "no";
}

export function canOfferTransfer(req) {
  return !req.transferred_to_jobs && requestAllowsMasterTransfer(req);
}
