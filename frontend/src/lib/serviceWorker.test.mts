import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

function worker(origin: string, match: (request: Request | string) => Promise<Response | undefined>, fetchResponse: () => Promise<Response>) {
  type FetchEvent = { request: Request; respondWith: (response: Promise<Response | undefined>) => void };
  const handlers = new Map<string, (event: FetchEvent) => void>();
  runInNewContext(source, {
    URL, Response,
    self: { location: new URL(origin), addEventListener: (name: string, callback: (event: FetchEvent) => void) => handlers.set(name, callback) },
    caches: { match },
    fetch: fetchResponse,
    console: { log() {}, warn() {} },
  });
  return (request: Request) => {
    let response: Promise<Response | undefined> | undefined;
    handlers.get("fetch")!({ request, respondWith: value => { response = value; } });
    return response;
  };
}

test("development requests bypass stale service-worker caches", () => {
  for (const origin of ["http://localhost:3100", "http://127.0.0.1:3100"]) {
    const dispatch = worker(origin, async () => new Response("old development bundle"), async () => new Response("fresh"));
    assert.equal(dispatch(new Request(origin + "/_next/static/chunks/client.js")), undefined);
  }
});

test("React navigation responses are never served from the static asset cache", () => {
  const dispatch = worker("https://hub.example", async () => new Response("old React payload"), async () => new Response("fresh"));
  assert.equal(dispatch(new Request("https://hub.example/inventory?_rsc=version", { headers: { RSC: "1" } })), undefined);
});

test("offline navigation falls back to the cached home shell when login is absent", async () => {
  const dispatch = worker("https://hub.example", async request => request === "/" ? new Response("cached home") : undefined, async () => { throw new TypeError("offline"); });
  const response = await dispatch(new Request("https://hub.example/missing-page", { headers: { accept: "text/html" } }));
  assert.ok(response);
  assert.equal(await response.text(), "cached home");
});

test("API responses stay network-only and offline mutations are never intercepted", async () => {
  let cacheReads = 0;
  const dispatch = worker("https://hub.example", async () => { cacheReads++; return new Response("sensitive cache"); }, async () => { throw new TypeError("offline"); });
  const response = await dispatch(new Request("https://hub.example/api/products"));
  assert.equal(response?.status, 503);
  assert.equal((await response!.json()).offline, true);
  assert.equal(cacheReads, 0);
  assert.equal(dispatch(new Request("https://hub.example/api/products", { method: "POST" })), undefined);
});
