import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  AnchorKeyResolver,
  DEFAULT_KEY_TTL_MS,
  DEFAULT_ROTATION_WINDOW_MS,
  type AnchorKeyErrorCode,
  type AnchorKeyResolverOptions,
} from "@corridor/receipts";

const DOMAIN = "anchor.example";
const TTL = 60_000;
const WINDOW = 3_600_000;

const newKey = () => Keypair.random().publicKey();
const tomlWith = (key: string, quote = '"') =>
  `VERSION = "2.0.0"\nSIGNING_KEY = ${quote}${key}${quote}\nTRANSFER_SERVER_SEP0024 = "https://api.anchor.example/sep24"\n`;

/** A resolver wired to a fake clock and a fake network, plus handles to drive both. */
function setup(options: Partial<AnchorKeyResolverOptions> = {}) {
  let time = 1_000_000;
  const respond = vi.fn<(url: string) => Promise<Response>>();
  const fetchImpl = ((input: Parameters<typeof fetch>[0]) =>
    respond(String(input))) as typeof fetch;
  const resolver = new AnchorKeyResolver({
    fetchImpl,
    ttlMs: TTL,
    rotationWindowMs: WINDOW,
    now: () => time,
    ...options,
  });
  return {
    resolver,
    respond,
    advance: (ms: number) => {
      time += ms;
    },
    serve: (toml: string) => respond.mockImplementation(async () => new Response(toml)),
  };
}

async function errorCode(result: ReturnType<AnchorKeyResolver["resolve"]>): Promise<string> {
  const outcome = await result;
  if (outcome.ok) throw new Error("expected a failure");
  return outcome.error.code satisfies AnchorKeyErrorCode;
}

describe("AnchorKeyResolver", () => {
  describe("reading the key", () => {
    it("reads SIGNING_KEY from the anchor's stellar.toml", async () => {
      const key = newKey();
      const { resolver, respond, serve } = setup();
      serve(tomlWith(key));

      const result = await resolver.resolve(DOMAIN);

      expect(result).toEqual({ ok: true, value: { current: key } });
      expect(respond).toHaveBeenCalledWith(`https://${DOMAIN}/.well-known/stellar.toml`);
    });

    it("accepts a single-quoted SIGNING_KEY", async () => {
      const key = newKey();
      const { resolver, serve } = setup();
      serve(tomlWith(key, "'"));
      expect(await resolver.resolve(DOMAIN)).toEqual({ ok: true, value: { current: key } });
    });

    it("sends a timeout signal and identifies itself", async () => {
      const fetchImpl = vi.fn(async () => new Response(tomlWith(newKey())));
      const resolver = new AnchorKeyResolver({
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      await resolver.resolve(DOMAIN);

      const init = (fetchImpl.mock.calls[0] as unknown[])[1] as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect((init.headers as Record<string, string>)["user-agent"]).toMatch(
        /corridor-in-a-box/,
      );
    });

    it("keeps separate keys for separate domains", async () => {
      const first = newKey();
      const second = newKey();
      const { resolver, respond } = setup();
      respond.mockImplementation(
        async (url) => new Response(tomlWith(url.includes("one.example") ? first : second)),
      );

      expect(await resolver.resolve("one.example")).toEqual({
        ok: true,
        value: { current: first },
      });
      expect(await resolver.resolve("two.example")).toEqual({
        ok: true,
        value: { current: second },
      });
      expect(respond).toHaveBeenCalledTimes(2);
    });

    it("has defaults of 15 minutes for the cache and 24 hours for rotation", () => {
      expect(DEFAULT_KEY_TTL_MS).toBe(15 * 60_000);
      expect(DEFAULT_ROTATION_WINDOW_MS).toBe(24 * 60 * 60_000);
    });
  });

  describe("cache", () => {
    it("serves a hit from memory without fetching again", async () => {
      const key = newKey();
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(key));

      await resolver.resolve(DOMAIN);
      advance(TTL - 1);
      const hit = await resolver.resolve(DOMAIN);

      expect(hit).toEqual({ ok: true, value: { current: key } });
      expect(respond).toHaveBeenCalledTimes(1);
    });

    it("does not fetch once per callback", async () => {
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(newKey()));

      for (let callback = 0; callback < 50; callback++) {
        await resolver.resolve(DOMAIN);
        advance(100);
      }

      expect(respond).toHaveBeenCalledTimes(1);
    });

    it("shares one request between concurrent lookups for a domain", async () => {
      const key = newKey();
      const { resolver, respond } = setup();
      let release: (response: Response) => void = () => {};
      respond.mockImplementation(
        () => new Promise<Response>((resolve) => (release = resolve)),
      );

      const lookups = [
        resolver.resolve(DOMAIN),
        resolver.resolve(DOMAIN),
        resolver.resolve(DOMAIN),
      ];
      release(new Response(tomlWith(key)));
      const results = await Promise.all(lookups);

      expect(respond).toHaveBeenCalledTimes(1);
      for (const result of results)
        expect(result).toEqual({ ok: true, value: { current: key } });
    });

    it("fetches again once the entry is older than the TTL", async () => {
      const key = newKey();
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(key));

      await resolver.resolve(DOMAIN);
      advance(TTL);
      const refreshed = await resolver.resolve(DOMAIN);

      expect(refreshed).toEqual({ ok: true, value: { current: key } });
      expect(respond).toHaveBeenCalledTimes(2);
    });

    it("counts the TTL from the latest fetch, not the first", async () => {
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(newKey()));

      await resolver.resolve(DOMAIN);
      advance(TTL);
      await resolver.resolve(DOMAIN); // refetch, restarts the TTL
      advance(TTL - 1);
      await resolver.resolve(DOMAIN); // still a hit

      expect(respond).toHaveBeenCalledTimes(2);
    });
  });

  describe("fetch failure", () => {
    it.each([
      ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
      ["a timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
      ["an HTTP error", () => Promise.resolve(new Response("down", { status: 503 }))],
    ])("reports %s as FETCH_FAILED", async (_name, failWith) => {
      const { resolver, respond } = setup();
      respond.mockImplementation(failWith);

      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("FETCH_FAILED");
    });

    it("does not remember a failure: the next call tries again", async () => {
      const key = newKey();
      const { resolver, respond } = setup();
      respond.mockRejectedValueOnce(new TypeError("fetch failed"));
      respond.mockResolvedValueOnce(new Response(tomlWith(key)));

      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("FETCH_FAILED");
      expect(await resolver.resolve(DOMAIN)).toEqual({ ok: true, value: { current: key } });
      expect(respond).toHaveBeenCalledTimes(2);
    });

    it("fails closed: an expired key is not served when the refresh fails", async () => {
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(newKey()));
      await resolver.resolve(DOMAIN);

      advance(TTL);
      respond.mockImplementation(async () => new Response("down", { status: 500 }));

      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("FETCH_FAILED");
    });

    it("still serves the cached key before it expires, even if the anchor is down", async () => {
      const key = newKey();
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(key));
      await resolver.resolve(DOMAIN);

      advance(TTL - 1);
      respond.mockRejectedValue(new TypeError("fetch failed"));

      expect(await resolver.resolve(DOMAIN)).toEqual({ ok: true, value: { current: key } });
    });

    it("shares a failed request between concurrent lookups, then tries again", async () => {
      const key = newKey();
      const { resolver, respond } = setup();
      let reject: (reason: unknown) => void = () => {};
      respond.mockImplementationOnce(
        () => new Promise<Response>((_, fail) => (reject = fail)),
      );
      respond.mockResolvedValueOnce(new Response(tomlWith(key)));

      const lookups = [resolver.resolve(DOMAIN), resolver.resolve(DOMAIN)];
      reject(new TypeError("fetch failed"));
      expect(await Promise.all(lookups.map(errorCode))).toEqual([
        "FETCH_FAILED",
        "FETCH_FAILED",
      ]);
      expect(respond).toHaveBeenCalledTimes(1);

      expect(await resolver.resolve(DOMAIN)).toEqual({ ok: true, value: { current: key } });
    });
  });

  describe("rotation", () => {
    it("keeps the old key as previous when the toml publishes a new one", async () => {
      const oldKey = newKey();
      const nextKey = newKey();
      const { resolver, advance, serve } = setup();
      serve(tomlWith(oldKey));
      await resolver.resolve(DOMAIN);

      serve(tomlWith(nextKey));
      advance(TTL);
      const rotated = await resolver.resolve(DOMAIN);

      expect(rotated).toEqual({ ok: true, value: { current: nextKey, previous: oldKey } });
    });

    it("has no previous key before any rotation", async () => {
      const { resolver, serve } = setup();
      serve(tomlWith(newKey()));
      const first = await resolver.resolve(DOMAIN);
      expect(first.ok && "previous" in first.value).toBe(false);
    });

    it("drops the previous key once the rotation window has passed", async () => {
      const oldKey = newKey();
      const nextKey = newKey();
      const { resolver, advance, serve } = setup();
      serve(tomlWith(oldKey));
      await resolver.resolve(DOMAIN);
      serve(tomlWith(nextKey));
      advance(TTL);
      await resolver.resolve(DOMAIN); // rotation seen here

      advance(WINDOW - 1);
      const inside = await resolver.resolve(DOMAIN);
      expect(inside.ok && inside.value.previous).toBe(oldKey);

      advance(1);
      const outside = await resolver.resolve(DOMAIN);
      expect(outside).toEqual({ ok: true, value: { current: nextKey } });
    });

    it("does not extend the window when the same key is fetched again", async () => {
      const oldKey = newKey();
      const nextKey = newKey();
      const { resolver, advance, serve } = setup({ ttlMs: 1_000, rotationWindowMs: 10_000 });
      serve(tomlWith(oldKey));
      await resolver.resolve(DOMAIN);
      serve(tomlWith(nextKey));
      advance(1_000);
      await resolver.resolve(DOMAIN); // rotation seen, window runs to +10_000

      for (let i = 0; i < 9; i++) {
        advance(1_000);
        await resolver.resolve(DOMAIN); // refetches, same key
      }
      const stillOpen = await resolver.resolve(DOMAIN);
      expect(stillOpen.ok && stillOpen.value.previous).toBe(oldKey);

      advance(1_000); // 10s after the rotation was seen, after nine refetches of the same key
      const closed = await resolver.resolve(DOMAIN);

      expect(closed).toEqual({ ok: true, value: { current: nextKey } });
    });

    it("keeps the previous key through refreshes that return the same current key", async () => {
      const oldKey = newKey();
      const nextKey = newKey();
      const { resolver, advance, serve } = setup({ ttlMs: 1_000, rotationWindowMs: 10_000 });
      serve(tomlWith(oldKey));
      await resolver.resolve(DOMAIN);
      serve(tomlWith(nextKey));
      advance(1_000);
      await resolver.resolve(DOMAIN);

      advance(1_000);
      const later = await resolver.resolve(DOMAIN); // refetched, same key, window still open

      expect(later).toEqual({ ok: true, value: { current: nextKey, previous: oldKey } });
    });

    it("keeps only the immediately previous key after two rotations", async () => {
      const [a, b, c] = [newKey(), newKey(), newKey()];
      const { resolver, advance, serve } = setup();
      serve(tomlWith(a));
      await resolver.resolve(DOMAIN);
      serve(tomlWith(b));
      advance(TTL);
      await resolver.resolve(DOMAIN);
      serve(tomlWith(c));
      advance(TTL);

      expect(await resolver.resolve(DOMAIN)).toEqual({
        ok: true,
        value: { current: c, previous: b },
      });
    });

    it("keeps no previous key when the rotation window is zero", async () => {
      const nextKey = newKey();
      const { resolver, advance, serve } = setup({ rotationWindowMs: 0 });
      serve(tomlWith(newKey()));
      await resolver.resolve(DOMAIN);
      serve(tomlWith(nextKey));
      advance(TTL);

      expect(await resolver.resolve(DOMAIN)).toEqual({
        ok: true,
        value: { current: nextKey },
      });
    });

    it("keeps the old key across a failed refresh and still rotates on the next good one", async () => {
      const oldKey = newKey();
      const nextKey = newKey();
      const { resolver, respond, advance, serve } = setup();
      serve(tomlWith(oldKey));
      await resolver.resolve(DOMAIN);

      advance(TTL);
      respond.mockRejectedValueOnce(new TypeError("fetch failed"));
      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("FETCH_FAILED");

      serve(tomlWith(nextKey));
      expect(await resolver.resolve(DOMAIN)).toEqual({
        ok: true,
        value: { current: nextKey, previous: oldKey },
      });
    });
  });

  describe("rejecting bad input and bad tomls", () => {
    it.each([
      ["upper case", "Anchor.Example"],
      ["a trailing dot", "anchor.example."],
      ["a URL", "https://anchor.example/"],
      ["a path", "anchor.example/path"],
      ["an empty string", ""],
    ])("rejects %s as BAD_DOMAIN without fetching", async (_name, domain) => {
      const { resolver, respond } = setup();
      expect(await errorCode(resolver.resolve(domain))).toBe("BAD_DOMAIN");
      expect(respond).not.toHaveBeenCalled();
    });

    it.each(["localhost", "127.0.0.1", "10.0.0.5", "169.254.169.254"])(
      "refuses to fetch %s as UNSAFE_URL",
      async (domain) => {
        const { resolver, respond } = setup();
        expect(await errorCode(resolver.resolve(domain))).toBe("UNSAFE_URL");
        expect(respond).not.toHaveBeenCalled();
      },
    );

    it("rejects an HTML page served with 200 as BAD_TOML", async () => {
      const { resolver, serve } = setup();
      serve("<!doctype html><html><body>Not found</body></html>");
      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("BAD_TOML");
    });

    it("rejects a toml with no SIGNING_KEY as NO_SIGNING_KEY", async () => {
      const { resolver, serve } = setup();
      serve('VERSION = "2.0.0"\nTRANSFER_SERVER = "https://api.anchor.example"\n');
      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("NO_SIGNING_KEY");
    });

    it.each([
      ["a secret seed", Keypair.random().secret()],
      ["a truncated key", newKey().slice(0, 30)],
      ["garbage", "not-a-key"],
    ])("rejects %s as BAD_SIGNING_KEY", async (_name, value) => {
      const { resolver, serve } = setup();
      serve(tomlWith(value));
      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("BAD_SIGNING_KEY");
    });

    it("never caches a toml it rejected", async () => {
      const key = newKey();
      const { resolver, respond } = setup();
      respond.mockResolvedValueOnce(new Response('VERSION = "2.0.0"\n'));
      respond.mockResolvedValueOnce(new Response(tomlWith(key)));

      expect(await errorCode(resolver.resolve(DOMAIN))).toBe("NO_SIGNING_KEY");
      expect(await resolver.resolve(DOMAIN)).toEqual({ ok: true, value: { current: key } });
    });
  });
});
