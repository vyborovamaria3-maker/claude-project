import assert from "node:assert/strict";
import { test } from "node:test";
import { StringSession } from "teleproto/sessions";
import { telegramTransport } from "../src/accounts/transport.js";

test("disabled proxy leaves the normal TCP route available", () => {
  assert.equal(telegramTransport(undefined), undefined);
});

// GramJS 2.26.22 StringSession v1 layout, with synthetic auth bytes only.
// The old session format is encoded independently of the new client's writer.
for (const address of ["149.154.167.51", "2001:db8::1"]) {
  test(`loads and preserves a legacy GramJS session for ${address}`, async () => {
    const host = Buffer.from(address);
    const length = Buffer.alloc(2);
    length.writeInt16BE(host.length);
    const port = Buffer.alloc(2);
    port.writeInt16BE(443);
    const key = Buffer.alloc(256, 17);
    const encoded = "1" + Buffer.concat([Buffer.from([2]), length, host, port, key]).toString("base64");
    const session = new StringSession(encoded);
    await session.load();
    assert.equal(session.dcId, 2);
    assert.equal(session.serverAddress, address);
    assert.equal(session.port, 443);
    assert.deepEqual(session.authKey?.getKey(), key);
    assert.equal(session.save(), encoded);
    // Reopening never needs a login or writes the original session file.
    const reopened = new StringSession(session.save());
    await reopened.load();
    assert.equal(reopened.save(), encoded);
  });
}

test("rejects an unsupported session version without opening a connection", () => {
  assert.throws(() => new StringSession("9invalid"), /Not a valid string/);
});
