# oxlint-no-private-cache-data

Oxlint JS plugin that prevents `Set-Cookie` headers and raw `Cookie`, `Authorization`, or `Proxy-Authorization` values from entering shared Web Cache API entries or `Cache-Control: public` responses.

## The Problem

Caching private credentials or session cookies in a shared cache (such as Cloudflare's `caches.default`, named Cache API buckets, or an upstream CDN honoring `Cache-Control: public`) causes **cross-user session hijacking and credential leaks**:

- **Session fixation & account takeover**: Storing a `Set-Cookie` header in a shared cache serves one user's session cookie to every subsequent visitor hitting that cache key.
- **Credential leakage across tenants**: Embedding raw `Cookie`, `Authorization`, or `Proxy-Authorization` header values inside a cached response body or custom response header exposes private tokens to unrelated users.
- **Subtle indirection**: Data frequently slips into shared caches through `const` aliases, `Response.json(...)`, `JSON.stringify(...)`, template literals, cloned responses (`response.clone()`), or `new Headers(...)` tuple/object wrappers.

## Problematic Code

### Writing `Set-Cookie` or raw credentials into `caches.default` or `caches.open()`

```ts
async function cacheResponse(key: Request, req: Request) {
  // Error: raw Cookie header stored in shared cache body
  const bucket = await caches.open('pages');
  await bucket.put(key, new Response(req.headers.get('cookie')));

  // Error: Set-Cookie stored in shared cache entry
  await caches.default.put(
    key,
    new Response('ok', { headers: { 'Set-Cookie': 'session=abc' } }),
  );

  // Error: Authorization token embedded in Response.json()
  const data = { token: req.headers.get('authorization') };
  await caches.default.put(key, Response.json(data));
}
```

### Returning `Set-Cookie` or raw credentials on a `Cache-Control: public` response

```ts
function publicProfile(req: Request) {
  // Error: Cache-Control: public allows CDNs/proxies to cache this raw cookie
  return Response.json(
    { raw: req.headers.get('cookie') },
    { headers: { 'Cache-Control': 'public, max-age=60' } },
  );
}

const landingPage = () =>
  // Error: public response sets a cookie
  new Response('ok', {
    headers: [
      ['Cache-Control', 'public'],
      ['Set-Cookie', 'sid=123'],
    ],
  });
```

## Safe Alternatives

### Cache only a public projection and attach per-request headers after lookup

```ts
async function handleRequest(key: Request, req: Request) {
  let cached = await caches.default.match(key);
  if (!cached) {
    const publicBody = renderPublicCatalog();
    cached = new Response(publicBody, {
      headers: { 'Cache-Control': 'public, max-age=300' },
    });
    await caches.default.put(key, cached.clone());
  }

  // Attach per-user headers only on the uncached outgoing response
  const response = new Response(cached.body, cached);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Set-Cookie', buildSessionCookie(req));
  return response;
}
```

### Mark personalized responses `private` or `no-store`

```ts
function authenticatedProfile(req: Request) {
  return Response.json(
    { raw: req.headers.get('cookie') },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
```

## Usage

Install the plugin alongside `oxlint`:

```sh
npm install --save-dev oxlint oxlint-no-private-cache-data
```

Add it to your `.oxlintrc.json`:

```json
{
  "jsPlugins": ["oxlint-no-private-cache-data"],
  "rules": {
    "oxlint-no-private-cache-data/no-private-cache-data": "error"
  }
}
```

You can also import the standalone rule programmatically:

```js
import { rule } from 'oxlint-no-private-cache-data';

export default {
  meta: { name: 'my-plugin' },
  rules: {
    'no-private-cache-data': rule,
  },
};
```

## Development

```sh
npm install
npm test
```

## License

MIT © Brendan Irvine-Broque — see [LICENSE](LICENSE).
