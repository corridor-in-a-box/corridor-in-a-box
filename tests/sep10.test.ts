import { describe, expect, it, vi } from "vitest";
import { Sep10Client, type Sep10Signer } from "@corridor/adapter-kit";

const PASSPHRASE = "Test SDF Network ; September 2015";

function jwt(expMs: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: expMs / 1000 })).toString("base64url");
  return `header.${payload}.signature`;
}

function response(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

function signer(): Sep10Signer {
  return {
    account: "GSIGNER",
    signChallenge: async (challenge, networkPassphrase) => {
      expect(challenge).toBe("CHALLENGE_XDR");
      expect(networkPassphrase).toBe(PASSPHRASE);
      return "SIGNED_CHALLENGE_XDR";
    },
  };
}

describe("Sep10Client", () => {
  it("returns anonymous access when no signer is configured", async () => {
    const fetchImpl = vi.fn();
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      undefined,
      fetchImpl,
    );

    const result = await client.token();

    expect(result).toEqual({ ok: true, value: undefined });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed with a retryable error when the challenge is unavailable", async () => {
    const fetchImpl = vi.fn(async () => response({}, false, 500));
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      signer(),
      fetchImpl,
    );

    const result = await client.token();

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("ANCHOR_UNAVAILABLE");
      expect(result.error.retryable).toBe(true);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("caches a JWT until the 30-second expiry safety window", async () => {
    const now = 1_700_000_000_000;
    const token = jwt(now + 60_000);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token }));
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      signer(),
      fetchImpl,
    );

    await expect(client.token()).resolves.toEqual({ ok: true, value: token });
    await expect(client.token()).resolves.toEqual({ ok: true, value: token });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    nowSpy.mockReturnValue(now + 30_000);
    fetchImpl
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token: "refreshed-token" }));

    await expect(client.token()).resolves.toEqual({ ok: true, value: "refreshed-token" });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    nowSpy.mockRestore();
  });

  it("proactively refreshes when remaining lifetime enters the 30-second clock-skew buffer", async () => {
    const now = 1_700_000_000_000;
    const firstToken = jwt(now + 60_000);
    const secondToken = jwt(now + 120_000);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token: firstToken }))
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token: secondToken }));
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      signer(),
      fetchImpl,
    );

    await expect(client.token()).resolves.toEqual({ ok: true, value: firstToken });

    // 30,001 ms before expiry -> still valid, uses cache
    nowSpy.mockReturnValue(now + 29_999);
    await expect(client.token()).resolves.toEqual({ ok: true, value: firstToken });
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // Inside the 30s skew buffer (25s left) -> triggers proactive refresh
    nowSpy.mockReturnValue(now + 35_000);
    await expect(client.token()).resolves.toEqual({ ok: true, value: secondToken });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    nowSpy.mockRestore();
  });

  it("deduplicates concurrent token() calls near expiry into a single SEP-10 handshake", async () => {
    const now = 1_700_000_000_000;
    const refreshedToken = jwt(now + 120_000);
    let releaseChallenge!: () => void;
    const challengeGate = new Promise<void>((resolve) => {
      releaseChallenge = resolve;
    });
    const fetchImpl = vi
      .fn()
      .mockImplementationOnce(async () => {
        await challengeGate;
        return response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE });
      })
      .mockResolvedValueOnce(response({ token: refreshedToken }));
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      signer(),
      fetchImpl,
    );

    const p1 = client.token();
    const p2 = client.token();
    releaseChallenge();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true, value: refreshedToken });
    expect(r2).toEqual({ ok: true, value: refreshedToken });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it("does not cache tokens with malformed or missing exp claims", async () => {
    const now = 1_700_000_000_000;
    const badExpPayload = Buffer.from(JSON.stringify({ exp: "not-a-number" })).toString(
      "base64url",
    );
    const malformedToken = `header.${badExpPayload}.sig`;
    const validToken = jwt(now + 120_000);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token: malformedToken }))
      .mockResolvedValueOnce(
        response({ transaction: "CHALLENGE_XDR", network_passphrase: PASSPHRASE }),
      )
      .mockResolvedValueOnce(response({ token: validToken }));
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const client = new Sep10Client(
      "https://anchor.example/auth",
      "anchor.example",
      signer(),
      fetchImpl,
    );

    await expect(client.token()).resolves.toEqual({ ok: true, value: malformedToken });
    // Second call must re-authenticate instead of serving the malformed-exp token from cache
    await expect(client.token()).resolves.toEqual({ ok: true, value: validToken });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    nowSpy.mockRestore();
  });
});
