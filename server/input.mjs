import { isIP } from 'node:net';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function object(value, label = 'Body') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${label} must be an object.`);
  return value;
}

export function keys(value, allowed, label = 'Body') {
  object(value, label);
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new HttpError(400, `${label} contains an unsupported field.`);
}

export function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new HttpError(400, 'Invalid identifier.');
  return value;
}

export function boolean(value) {
  if (typeof value !== 'boolean') throw new HttpError(400, 'Expected a boolean value.');
  return value;
}

export function number(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new HttpError(400, `Invalid ${label}.`);
  return value;
}

// Only globally routable unicast addresses are eligible. DNS answers, including
// every redirect's answers, pass this check before a socket is opened.
export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168 || (b === 31 && c === 196) || (b === 175 && c === 48))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family !== 6 || address.includes('%')) return false;
  const [left, right = ''] = address.toLowerCase().split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const words = address.includes('::') ? [...start, ...Array(8 - start.length - end.length).fill('0'), ...end] : start;
  // Restrict to 2000::/3; this also rejects mapped/compatible IPv4,
  // translation prefixes, local, multicast, unspecified and scoped addresses.
  const first = parseInt(words[0], 16), second = parseInt(words[1], 16);
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second <= 0x01ff || second === 0x0db8)) return false;
  if (first === 0x2002 || first === 0x3ffe || (first === 0x3fff && second <= 0x0fff)) return false;
  if (first === 0x2620 && second === 0x004f && parseInt(words[2], 16) === 0x8000) return false;
  return true;
}

export function publicUrl(value, base) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value)) throw new HttpError(400, 'Use a public HTTP or HTTPS URL without credentials.');
  let url;
  try { url = new URL(value, base); } catch { throw new HttpError(400, 'Invalid URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new HttpError(400, 'Use a public HTTP or HTTPS URL on a standard port, without credentials.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host.endsWith('.') || (!isIP(host) && (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|example|onion)$/.test(host)))) throw new HttpError(400, 'The URL must point to a public host.');
  if (isIP(host) && !isPublicAddress(host)) throw new HttpError(400, 'The URL must point to a public address.');
  url.hash = '';
  return url;
}

export function timestamp(value, now = Date.now()) {
  const result = typeof value === 'string' ? Date.parse(value) : value;
  return number(result, 0, now + 300_000, 'progress timestamp');
}

export function validateActions(value, now = Date.now()) {
  keys(value, ['actions']);
  if (!Array.isArray(value.actions) || !value.actions.length || value.actions.length > 200) throw new HttpError(400, 'Provide between 1 and 200 actions.');
  return value.actions.map(action => {
    object(action, 'Action');
    switch (action.type) {
      case 'current':
        keys(action, ['type', 'id', 'updatedAt'], 'Action');
        if (action.id !== null) identifier(action.id);
        return { ...action, updatedAt: timestamp(action.updatedAt === undefined ? now : action.updatedAt, now) };
      case 'progress':
        keys(action, ['type', 'id', 'position', 'duration', 'played', 'updatedAt'], 'Action');
        identifier(action.id);
        number(action.position, 0, 31_536_000, 'position');
        number(action.duration, 0, 31_536_000, 'duration');
        boolean(action.played);
        if (action.duration > 0 && action.position > action.duration + 1) throw new HttpError(400, 'Position exceeds duration.');
        return { ...action, updatedAt: timestamp(action.updatedAt, now) };
      case 'enqueue': case 'dequeue':
        keys(action, ['type', 'id'], 'Action');
        identifier(action.id);
        break;
      case 'queueOrder':
        keys(action, ['type', 'ids'], 'Action');
        if (!Array.isArray(action.ids) || action.ids.length > 2000) throw new HttpError(400, 'Invalid queue order.');
        action.ids.forEach(identifier);
        if (new Set(action.ids).size !== action.ids.length) throw new HttpError(400, 'Queue order contains duplicate episodes.');
        break;
      case 'favorite': case 'pin': case 'followState':
        keys(action, ['type', 'id', 'value'], 'Action');
        identifier(action.id);
        boolean(action.value);
        break;
      case 'settings':
        keys(action, ['type', 'value'], 'Action');
        keys(action.value, ['speed', 'back', 'forward', 'cleanup'], 'Settings');
        for (const [key, setting] of Object.entries(action.value)) {
          if (key === 'cleanup') boolean(setting);
          else if (key === 'speed') number(setting, 0.5, 3, 'playback speed');
          else number(setting, 1, 300, 'skip interval');
        }
        break;
      default: throw new HttpError(400, 'Unsupported action type.');
    }
    return action;
  });
}
