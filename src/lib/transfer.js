/* Чи можна передати заявку майстрам: лише за згодою клієнта. */

export function requestAllowsMasterTransfer(req) {
  if (!req?.request_details) return false;
  try {
    const details = typeof req.request_details === "string"
      ? JSON.parse(req.request_details)
      : req.request_details;
    return details?.transfer_consent === "yes";
  } catch {
    return false;
  }
}

/* Згоди ще немає, а роботу не розпочато: можна спитати клієнта. */
export function canAskTransfer(req) {
  return ["new", "processing", "estimate"].includes(req.status) &&
    !req.transferred_to_jobs && !requestAllowsMasterTransfer(req);
}

export function canOfferTransfer(req) {
  return !req.transferred_to_jobs && requestAllowsMasterTransfer(req);
}
