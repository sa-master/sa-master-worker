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

export function canOfferTransfer(req) {
  return !req.transferred_to_jobs && requestAllowsMasterTransfer(req);
}
