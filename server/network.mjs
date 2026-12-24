import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { HttpError, isPublicAddress, publicUrl } from './input.mjs';

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function abortError() { return new HttpError(504, 'The remote server took too long to respond.'); }

async function resolvePublic(host, signal) {
  if (isIP(host)) return { address: host, family: isIP(host) };
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason || abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    const addresses = await Promise.race([lookup(host, { all: true, verbatim: true }), aborted]);
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new HttpError(400, 'The remote host does not resolve exclusively to public addresses.');
    return addresses[0];
  } finally { signal.removeEventListener('abort', onAbort); }
}

// A fresh connection and a pinned lookup prevent DNS rebinding between the
// validation above and the actual socket connection (including redirects).
export async function requestPublic(value, { headers = {}, signal, timeoutMs = 30_000, method = 'GET' } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(abortError()), timeoutMs);
  const headersTimeout = setTimeout(() => controller.abort(abortError()), Math.min(timeoutMs, 20_000));
  timeout.unref();
  headersTimeout.unref();
  const onAbort = () => controller.abort(signal.reason || new HttpError(499, 'Request cancelled.'));
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let response;
  const close = () => {
    clearTimeout(timeout);
    clearTimeout(headersTimeout);
    signal?.removeEventListener('abort', onAbort);
    response?.destroy();
  };
  try {
    let url = publicUrl(value instanceof URL ? value.href : value);
    for (let redirects = 0; ; redirects++) {
      if (controller.signal.aborted) throw controller.signal.reason;
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const target = await resolvePublic(host, controller.signal);
      response = await new Promise((resolve, reject) => {
        const transport = url.protocol === 'https:' ? https : http;
        const request = transport.request(url, {
          method,
          agent: false,
          autoSelectFamily: false,
          signal: controller.signal,
          maxHeaderSize: 16_384,
          headers: { 'User-Agent': 'Podbud/1.0', 'Accept-Encoding': 'identity', ...headers },
          lookup: (_hostname, options, callback) => {
            if (options?.all) callback(null, [target]);
            else callback(null, target.address, target.family);
          },
        }, resolve);
        request.on('error', reject);
        request.end();
      });
      if (!REDIRECTS.has(response.statusCode)) {
        clearTimeout(headersTimeout);
        return { response, url, close };
      }
      const location = response.headers.location;
      response.destroy();
      if (!location || redirects >= 5) throw new HttpError(502, 'The remote server returned too many redirects.');
      const next = publicUrl(location, url);
      if (url.protocol === 'https:' && next.protocol !== 'https:') throw new HttpError(502, 'Insecure remote redirect refused.');
      url = next;
    }
  } catch (error) {
    close();
    if (controller.signal.aborted) throw controller.signal.reason;
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'Unable to reach the remote server.');
  }
}

export async function readPublic(value, { maxBytes = 8 * 1024 * 1024, accept, ...options } = {}) {
  const remote = await requestPublic(value, { ...options, headers: { Accept: accept || '*/*', ...options.headers } });
  try {
    const { response } = remote;
    if (response.statusCode !== 200) throw new HttpError(502, 'The remote server did not return a usable response.');
    if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') throw new HttpError(502, 'Unexpected remote content encoding.');
    if (Number(response.headers['content-length']) > maxBytes) throw new HttpError(502, 'The remote response is too large.');
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maxBytes) throw new HttpError(502, 'The remote response is too large.');
      chunks.push(chunk);
    }
    return { body: Buffer.concat(chunks, size).toString('utf8'), url: remote.url, type: response.headers['content-type'] || '' };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'The remote response could not be read.');
  } finally { remote.close(); }
}
