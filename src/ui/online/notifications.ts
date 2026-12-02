/** Turning on "your move" notifications in this browser for a seat. */
import type { Api } from '../../game/online/api';
import type { SeatGrant } from '../../game/online/protocol';

export const notificationsSupported = (): boolean =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** Asks the browser's leave and tells the server where to send. Returns what went wrong, or null. */
export async function enableNotifications(api: Api, seat: SeatGrant, pushKey: string): Promise<string | null> {
  if (!notificationsSupported()) {
    return 'This browser cannot do notifications. On an iPhone or iPad, add the game to the home screen and open it from there.';
  }
  try {
    if ((await Notification.requestPermission()) !== 'granted') return 'Notifications are blocked for this site in your browser’s settings.';
    await navigator.serviceWorker.register('sw.js');
    const worker = await navigator.serviceWorker.ready;
    const subscription =
      (await worker.pushManager.getSubscription()) ??
      (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(pushKey) }));
    await api.push(seat, subscription.endpoint, true);
    return null;
  } catch (e) {
    return `Could not turn notifications on: ${(e as Error).message}`;
  }
}
