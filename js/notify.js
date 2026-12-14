// Alerts that are not reminders: the one-time "series fully paid" message. The server decides WHEN (a save that clears the last unpaid occurrence, once per
// completion; see recordRecurring), this file only shows it: always in the app when it is open, and as a system notification where the browser supports it and
// the user has allowed it. The preference lives in Settings > Notifications. A failed save never gets here because there is no completion to announce.
import { toast } from './ui.js';
import { state } from './state.js';

export const completionText = (c) => `${c.name}: Payment recorded · Completed (${c.paid}/${c.total} paid).`;
export const notificationsEnabled = () => state.meta?.settings?.notifications?.recurringComplete !== false;

/** Shows the completion message (if the preference is on). Resolves true when something was announced. */
export async function announceCompletion(completion) {
  if (!completion || !notificationsEnabled()) return false;
  const text = completionText(completion); toast(text, 'ok');
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const opts = { body: text, tag: 'artha-complete-' + completion.id, icon: 'icons/icon-192.png' };    // the tag makes the OS replace, never repeat, the same alert
      const reg = await navigator.serviceWorker?.getRegistration?.();
      if (reg?.showNotification) await reg.showNotification('Artha', opts); else new Notification('Artha', opts);
    }
  } catch { /* the in-app message above is always shown */ }
  return true;
}
