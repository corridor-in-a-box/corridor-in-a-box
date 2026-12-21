// Record the callbacks an anchor sends to a client it has not registered.
//
//   pnpm record:callbacks https://<public host> [--port 8787] [--wait 120]
//
// Answers one question for signed receipts (RFC 0005, #949): if we pass our own
// `on_change_callback`, does anything arrive, and is it signed? It opens a SEP-6
// and a SEP-24 deposit on SDF's test anchor with a new friendbot account, follows
// both by polling, and records every request that reaches the endpoint. Headers
// and body are kept exactly as received.
//
// <public host> must forward to --port on this machine, for example a tunnel.
// Before the anchor is contacted, the script sends itself one signed callback
// through that URL and one with a changed byte. If the first does not arrive and
// verify, or the second does verify, it stops: "nothing arrived" means nothing
// unless the endpoint works.
//
// Testnet only. The customer details sent to SEP-12 are made up.

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { parseArgs } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";
import { Sep10Client } from "@corridor/adapter-kit";
import { AnchorKeyResolver, verifyReceiptSignature } from "@corridor/receipts";
import { StellarSep10Signer } from "@corridor/stellar";

const ANCHOR = "testanchor.stellar.org";
/** Backend of the anchor's SEP-24 web form, which a user would fill in by hand. */
const FORM_SERVER = "https://anchor-reference-server-testanchor.stellar.org";
const FINAL = ["completed", "refunded", "expired", "error"];

interface Received {
  readonly at: string;
  readonly path: string;
  readonly headers: readonly string[];
  readonly body: Buffer;
}

const received: Received[] = [];
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function header(r: Received, name: string): string | undefined {
  const i = r.headers.findIndex((h, n) => n % 2 === 0 && h.toLowerCase() === name);
  return i < 0 ? undefined : r.headers[i + 1];
}

/** Check the callback signature every SEP defines: `<timestamp>.<host>.<body>`. */
function checkSignature(r: Received, host: string, keys: readonly string[]): string {
  const value = header(r, "signature") ?? header(r, "x-stellar-signature");
  if (!value) return "no signature header";
  const parts = /^\s*t=(\d+),\s*s=([A-Za-z0-9+/=]+)\s*$/.exec(value);
  if (!parts) return "malformed signature header";
  const payload = Buffer.concat([Buffer.from(`${parts[1]}.${host}.`), r.body]);
  const signature = Buffer.from(parts[2]!, "base64");
  return keys.some((key) => verifyReceiptSignature(payload, signature, key).ok)
    ? "valid"
    : "does not verify";
}

async function getJson(
  url: string | URL,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${new URL(url).pathname} HTTP ${res.status}: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/** Prove the public URL reaches this process and the check can both pass and fail. */
async function selfTest(base: URL): Promise<void> {
  const key = Keypair.random();
  const body = '{"transaction":{"id":"self-test"}}';
  const t = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(`${t}.${base.host}.${body}`);
  const s = Buffer.from(key.sign(payload)).toString("base64");
  for (const [path, sent, want] of [
    ["self-test", body, "valid"],
    ["self-test-tampered", body.replace("self", "sElf"), "does not verify"],
  ] as const) {
    await fetch(new URL(path, base), {
      method: "POST",
      headers: { "content-type": "application/json", signature: `t=${t}, s=${s}` },
      body: sent,
    });
    const hit = received.find((r) => r.path.endsWith(`/${path}`));
    const got = hit ? checkSignature(hit, base.host, [key.publicKey()]) : "did not arrive";
    console.log(`  ${path.padEnd(20)} ${got}`);
    if (got !== want) throw new Error(`${path}: expected "${want}", got "${got}"`);
  }
}

async function openSep6(
  auth: Record<string, string>,
  account: string,
  callback: URL,
): Promise<string> {
  await getJson(`https://${ANCHOR}/sep12/customer`, {
    method: "PUT",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      account,
      first_name: "Test",
      last_name: "Person",
      email_address: "test@example.com",
      address: "1 Test Street",
      birth_date: "1990-01-01",
      id_type: "passport",
      id_country_code: "USA",
      id_issue_date: "2020-01-01",
      id_expiration_date: "2030-01-01",
      id_number: "000000000",
      bank_number: "123",
      bank_account_number: "456",
      bank_account_type: "checking",
    }),
  });
  const url = new URL(`https://${ANCHOR}/sep6/deposit`);
  url.search = new URLSearchParams({
    asset_code: "native",
    account,
    type: "SEPA",
    funding_method: "SEPA",
    amount: "5",
    on_change_callback: callback.href,
  }).toString();
  return String((await getJson(url, { headers: auth })).id);
}

async function openSep24(
  auth: Record<string, string>,
  account: string,
  callback: URL,
): Promise<string> {
  const opened = await getJson(`https://${ANCHOR}/sep24/transactions/deposit/interactive`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      asset_code: "native",
      account,
      amount: "5",
      on_change_callback: callback.href,
    }),
  });
  // Fill in the web form, so that the status starts to move.
  const formToken = new URL(String(opened.url)).searchParams.get("token");
  const session = await getJson(`${FORM_SERVER}/start`, {
    method: "POST",
    headers: { authorization: `Bearer ${formToken}` },
  });
  await getJson(`${FORM_SERVER}/submit`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${String(session.sessionId)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      amount: "5",
      name: "Test",
      surname: "Person",
      email: "test@example.com",
    }),
  });
  return String(opened.id);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "8787" },
      wait: { type: "string", default: "120" },
    },
  });
  if (!positionals[0]?.startsWith("https://")) {
    console.error(
      "usage: pnpm record:callbacks https://<public host> [--port 8787] [--wait 120]",
    );
    process.exit(2);
  }
  // The path cannot be guessed, so a stray request is not mistaken for a callback.
  const base = new URL(`/${randomUUID()}/`, positionals[0]);

  const server = createServer((req, res) => {
    void readBody(req).then((body) => {
      const path = req.url ?? "";
      if (path.startsWith(base.pathname)) {
        const at = new Date().toISOString();
        received.push({ at, path, headers: req.rawHeaders, body });
      }
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((ready) => server.listen(Number(values.port), ready));

  console.log(`started ${new Date().toISOString()}, endpoint ${base.origin}\n\nself-test`);
  await selfTest(base);

  const keys = await new AnchorKeyResolver().resolve(ANCHOR);
  if (!keys.ok) throw new Error(keys.error.message);

  const account = Keypair.random();
  await getJson(`https://friendbot.stellar.org?addr=${account.publicKey()}`);
  const login = await new Sep10Client(
    `https://${ANCHOR}/auth`,
    ANCHOR,
    new StellarSep10Signer(account),
  ).token();
  if (!login.ok) throw new Error(login.error.message);
  const auth = { authorization: `Bearer ${login.value}` };

  const flows = [
    { sep: "sep6", id: await openSep6(auth, account.publicKey(), new URL("sep6", base)) },
    { sep: "sep24", id: await openSep24(auth, account.publicKey(), new URL("sep24", base)) },
  ].map((flow) => ({ ...flow, status: "" }));
  console.log(`\naccount ${account.publicKey()}\nSIGNING_KEY ${keys.value.current}`);
  for (const { sep, id } of flows) console.log(`${sep} transaction ${id}`);

  console.log("\nstatus changes seen by polling");
  const deadline = Date.now() + Number(values.wait) * 1000;
  while (Date.now() < deadline) {
    for (const flow of flows) {
      const url = `https://${ANCHOR}/${flow.sep}/transaction?id=${flow.id}`;
      const tx = (await getJson(url, { headers: auth })).transaction as { status: string };
      if (tx.status !== flow.status) {
        flow.status = tx.status;
        console.log(`  ${new Date().toISOString()} ${flow.sep.padEnd(5)} ${tx.status}`);
      }
    }
    // Keep waiting after both finish: a callback can come late.
    await sleep(1000);
  }

  const callbacks = received.filter((r) => !r.path.includes("/self-test"));
  console.log(`\ncallbacks received: ${callbacks.length}`);
  for (const r of callbacks) {
    const known = keys.value.previous
      ? [keys.value.current, keys.value.previous]
      : [keys.value.current];
    console.log(`\n${r.at} ${r.path.replace(base.pathname, "/")}`);
    console.log(`signature: ${checkSignature(r, base.host, known)}`);
    console.log(`headers: ${JSON.stringify(r.headers)}`);
    console.log(`body: ${r.body.toString("utf8")}`);
    console.log(`body (base64): ${r.body.toString("base64")}`);
  }
  const unfinished = flows.filter((f) => !FINAL.includes(f.status));
  for (const f of unfinished) console.log(`note: ${f.sep} ended the wait at "${f.status}"`);
  console.log(`\nfinished ${new Date().toISOString()}`);
  server.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
