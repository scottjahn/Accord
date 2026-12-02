/**
 * Web push without a message body: the service worker says "your move" itself,
 * so nothing about a game passes through the browser maker's push service and
 * no payload encryption is needed. Requests are signed with VAPID (RFC 8292).
 */
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';

export interface VapidKeys {
  /** The uncompressed public point, base64url: what a browser subscribes with. */
  publicKey: string;
  privateJwk: JsonWebKey;
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]);
  return { publicKey: point.toString('base64url'), privateJwk: privateKey.export({ format: 'jwk' }) };
}

/** The push services of the main browsers. The server sends requests nowhere else a client names. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && url.port === '' && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The Authorization header for one push service. `now` is in milliseconds. */
export function vapidHeader(keys: VapidKeys, endpoint: string, subject: string, now: number): string {
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: subject,
  })}`;
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: createPrivateKey({ key: keys.privateJwk, format: 'jwk' }),
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${keys.publicKey}`;
}

/** 'gone' means the browser has dropped the subscription and it should be forgotten. */
export async function sendPush(keys: VapidKeys, endpoint: string, subject: string): Promise<'sent' | 'gone' | 'failed'> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      // Kept for a day if the device is off; one waiting notice per game is enough.
      headers: { Authorization: vapidHeader(keys, endpoint, subject, Date.now()), TTL: '86400', Urgency: 'normal' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return 'sent';
    return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
  } catch {
    return 'failed';
  }
}
