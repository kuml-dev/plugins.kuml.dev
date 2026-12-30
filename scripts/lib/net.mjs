/**
 * Bounded https download of a release artefact from a host named by a pull request.
 *
 * Every hop is checked anew: https on port 443, no user information, no IP literal, every
 * DNS answer public, and the connection is pinned to a checked address (DNS rebinding).
 * TLS is still verified against the host name.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { CheckError } from './check-error.mjs';

const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['168.63.129.16', 32],
]) {
  blockedV4.addSubnet(address, prefix, 'ipv4');
}

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
]) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

/** True only for a public unicast address; anything unparsable or with a zone index is false. */
export function isPublicAddress(address) {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  return false;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function checkHop(url) {
  const reason =
    url.protocol !== 'https:' ? 'not https'
    : url.port !== '' ? 'a port other than 443'
    : url.username !== '' || url.password !== '' ? 'user information'
    : url.hostname.startsWith('[') || isIP(url.hostname) ? 'an IP address as host'
    : url.hostname.endsWith('.') ? 'a host ending with a dot'
    : null;
  // Only the host is named: a redirect query can carry a signed token.
  if (reason) throw new CheckError('URL_INVALID', `refusing to request ${url.hostname || '(no host)'}: ${reason}`);
}

/** The address to connect to, after every address of the host has been checked. */
async function resolve(host, lookup) {
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch (e) {
    throw new CheckError('NETWORK', `cannot resolve ${host} (${e.code ?? 'lookup failed'})`);
  }
  if (!Array.isArray(addresses) || addresses.length === 0) throw new CheckError('NETWORK', `cannot resolve ${host}`);
  if (!addresses.every((a) => isPublicAddress(a.address))) {
    throw new CheckError('ADDRESS_FORBIDDEN', `${host} resolves to an address that is not public`);
  }
  // IPv4 first: CI runners have no IPv6 route.
  const chosen = addresses.find((a) => isIP(a.address) === 4) ?? addresses[0];
  return { address: chosen.address, family: isIP(chosen.address) };
}

/**
 * Downloads url and returns { body, finalHost }.
 * maxBytes bounds the body; timeoutMs bounds everything, including DNS and redirects.
 */
export async function download(
  url,
  { maxBytes, timeoutMs, maxRedirects = 5, lookup = dnsLookup, request = httpsRequest },
) {
  const controller = new AbortController();
  // A ref'ed timer (not AbortSignal.timeout): a hanging lookup must not let the process exit early.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const timedOut = () => new CheckError('TIMEOUT', `the download did not finish within ${timeoutMs} ms`);
  const aborted = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(timedOut()), { once: true });
  });
  aborted.catch(() => {});

  /** One hop: resolves with { location } for a redirect, otherwise with { body }. */
  async function hop(current, pinned) {
    let req;
    let res;
    const done = new Promise((fulfil, reject) => {
      const failed = (e) => {
        if (controller.signal.aborted) reject(timedOut());
        else reject(new CheckError('NETWORK', `request to ${current.hostname} failed (${e?.code ?? e?.name ?? 'error'})`));
      };
      const options = {
        method: 'GET',
        agent: false,
        servername: current.hostname,
        // Explicit, so that NODE_TLS_REJECT_UNAUTHORIZED cannot switch verification off.
        rejectUnauthorized: true,
        signal: controller.signal,
        headers: { 'user-agent': 'kuml-registry-check', accept: '*/*', 'accept-encoding': 'identity' },
        lookup: (_host, opts, callback) => {
          const cb = typeof opts === 'function' ? opts : callback;
          if (opts?.all) cb(null, [{ ...pinned }]);
          else cb(null, pinned.address, pinned.family);
        },
      };
      req = request(current, options, (response) => {
        res = response;
        res.on('error', failed);
        const status = res.statusCode;
        if (REDIRECTS.has(status) && res.headers.location) return fulfil({ location: res.headers.location });
        if (status !== 200) return reject(new CheckError('HTTP_STATUS', `${current.hostname} answered with status ${Number(status)}`));
        const encoding = res.headers['content-encoding'];
        if (encoding !== undefined && encoding !== 'identity') {
          return reject(new CheckError('NETWORK', `${current.hostname} sent a content encoding although none was requested`));
        }
        const tooLarge = () => new CheckError('TOO_LARGE', `the artefact is larger than the ${maxBytes} bytes in the registry`);
        if (Number(res.headers['content-length']) > maxBytes) return reject(tooLarge());
        const chunks = [];
        let length = 0;
        res.on('data', (chunk) => {
          length += chunk.length;
          if (length > maxBytes) {
            reject(tooLarge());
            res.destroy();
          } else {
            chunks.push(chunk);
          }
        });
        res.on('end', () => fulfil({ body: Buffer.concat(chunks) }));
        res.on('close', () => {
          if (!res.complete) failed({ code: 'connection closed early' });
        });
      });
      req.on('error', failed);
      req.end();
    });
    try {
      return await Promise.race([done, aborted]);
    } finally {
      res?.destroy();
      req?.destroy();
    }
  }

  try {
    let current;
    try {
      current = new URL(url);
    } catch {
      throw new CheckError('URL_INVALID', 'the url is not an absolute URL');
    }
    for (let redirects = 0; ; redirects++) {
      checkHop(current);
      const pinned = await Promise.race([resolve(current.hostname, lookup), aborted]);
      const result = await hop(current, pinned);
      if (result.location === undefined) return { body: result.body, finalHost: current.hostname };
      if (redirects >= maxRedirects) throw new CheckError('TOO_MANY_REDIRECTS', `more than ${maxRedirects} redirects`);
      try {
        current = new URL(result.location, current);
      } catch {
        throw new CheckError('URL_INVALID', `${current.hostname} redirected to something that is not a URL`);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
