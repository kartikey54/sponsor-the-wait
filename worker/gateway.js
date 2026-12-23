// Payment gateway adapter. Gifts count toward a campaign only when the gateway confirms them with a signed callback.
//
// Two modes:
// - live: BILLPLZ_API_KEY, BILLPLZ_COLLECTION and BILLPLZ_XSIG_KEY are set. A gift creates a Billplz bill and the donor
//   pays on Billplz. Billplz then calls /api/webhook/billplz with an X-Signature. This mode is written to Billplz's
//   published API but is NOT connected in the public demo: no gateway account is attached.
// - test (the public demo): no gateway keys. A gift creates a pending payment and the app shows a test checkout. Its
//   "pay" button asks the server to build the same signed callback a gateway would send and run it through the same
//   webhook check. No money moves.

const enc = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Billplz X-Signature: every field except x_signature as key+value, sorted (case-insensitive), joined with "|",
// then HMAC-SHA256 with the X Signature Key, as lowercase hex.
export function xSignatureSource(fields) {
  return Object.keys(fields)
    .filter((k) => k !== "x_signature")
    .map((k) => k + String(fields[k] == null ? "" : fields[k]))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .join("|");
}

export async function xSignature(fields, key) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(xSignatureSource(fields))));
}

export async function verifyXSignature(fields, key) {
  if (!key || !fields || typeof fields.x_signature !== "string") return false;
  const want = await xSignature(fields, key);
  const got = fields.x_signature.toLowerCase();
  if (want.length !== got.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}

export function gatewayMode(env) {
  return env.BILLPLZ_API_KEY && env.BILLPLZ_COLLECTION && env.BILLPLZ_XSIG_KEY ? "live" : "test";
}

// Key that signs and checks callbacks. Test mode uses its own secret, so a test callback can never pass as live.
export function callbackKey(env) {
  return gatewayMode(env) === "live" ? env.BILLPLZ_XSIG_KEY : env.TEST_XSIG_KEY || (env.DEV ? "dev-only-xsig" : "");
}

// Live mode only: create a Billplz bill. Returns { ref, url }.
export async function createBill(env, { amountRM, description, callbackUrl, redirectUrl }) {
  const base = env.BILLPLZ_SANDBOX ? "https://www.billplz-sandbox.com" : "https://www.billplz.com";
  const body = new URLSearchParams({
    collection_id: env.BILLPLZ_COLLECTION,
    email: "donor@noreply.invalid",
    name: "Donor",
    amount: String(Math.round(amountRM * 100)), // sen
    description: description.slice(0, 200),
    callback_url: callbackUrl,
    redirect_url: redirectUrl,
  });
  const r = await fetch(base + "/api/v3/bills", {
    method: "POST",
    headers: { authorization: "Basic " + btoa(env.BILLPLZ_API_KEY + ":"), "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!r.ok) throw new Error("gateway " + r.status);
  const j = await r.json();
  return { ref: j.id, url: j.url };
}

// The callback a gateway sends when a bill is paid (or not), in Billplz's field names.
export async function simulatedCallback(env, { ref, amountSen, paid }) {
  const now = new Date().toISOString();
  const f = {
    id: ref,
    collection_id: "test-collection",
    paid: paid ? "true" : "false",
    state: paid ? "paid" : "due",
    amount: String(amountSen),
    paid_amount: paid ? String(amountSen) : "0",
    due_at: now.slice(0, 10),
    email: "donor@noreply.invalid",
    mobile: "",
    name: "TEST DONOR",
    url: "https://example.invalid/test-checkout/" + ref,
    paid_at: paid ? now : "",
  };
  f.x_signature = await xSignature(f, callbackKey(env));
  return f;
}
