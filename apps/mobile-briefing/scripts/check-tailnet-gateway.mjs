// Gateway identity rules for the tailnet host (no Worker needed).
import assert from "node:assert/strict";
import { forwardHeaders, roleFor } from "./tailnet-host.mjs";

const config = { owners: ["owner@example.com"], viewers: ["viewer@example.com"] };
assert.equal(roleFor(config, "owner@example.com"), "owner");
assert.equal(roleFor(config, "viewer@example.com"), "viewer");
assert.equal(roleFor(config, "someone@example.com"), null);
assert.equal(roleFor(config, null), null);

const host = "mac.tail0000.ts.net";
const forwarded = forwardHeaders({
  host,
  origin: `https://${host}`,
  "oai-authenticated-user-id": "forged",
  "oai-authenticated-user-email": "forged@example.com",
  "x-reels-bridge-key": "forged",
  "tailscale-user-login": "owner@example.com",
  connection: "keep-alive",
  range: "bytes=0-1",
}, "owner@example.com", "로지");
assert.equal(forwarded["oai-authenticated-user-id"], "tailnet:owner@example.com");
assert.equal(forwarded["oai-authenticated-user-email"], "owner@example.com");
assert.equal(decodeURIComponent(forwarded["oai-authenticated-user-full-name"]), "로지");
assert.equal(forwarded["x-reels-bridge-key"], undefined);
assert.equal(forwarded["tailscale-user-login"], undefined);
assert.equal(forwarded.connection, undefined);
assert.equal(forwarded.range, "bytes=0-1");
assert.equal(forwarded.origin, `http://${host}`, "the served origin maps to the Worker's http origin");

const foreign = forwardHeaders({ host, origin: "https://elsewhere.example" }, "owner@example.com", null);
assert.equal(foreign.origin, "https://elsewhere.example", "other origins stay as sent so the site rejects them");
assert.equal(foreign["oai-authenticated-user-full-name"], undefined);

console.log("PASS: tailnet gateway identity and header rules");
