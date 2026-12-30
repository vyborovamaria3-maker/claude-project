import { describe, expect, it } from "vitest";
import { StringSession } from "teleproto/sessions";
import { clearClient, createClient, getClient } from "./tginvite-mtproto";

describe("Tginvite client migration", () => {
  it("reopens a GramJS v1 session and preserves owner scoping without connecting", async () => {
    const host = Buffer.from("149.154.167.51");
    const length = Buffer.alloc(2);
    length.writeInt16BE(host.length);
    const port = Buffer.alloc(2);
    port.writeInt16BE(443);
    const encoded = "1" + Buffer.concat([
      Buffer.from([2]), length, host, port, Buffer.alloc(256, 17),
    ]).toString("base64");
    const owner = "fixture-owner";
    try {
      const client = await createClient({
        apiId: 1, apiHash: "fixture-only", sessionString: encoded,
      }, owner);
      expect(getClient(owner)).toBe(client);
      expect(getClient("different-owner")).toBeNull();
      const session = client.session as StringSession;
      await session.load();
      expect(session.save()).toBe(encoded);
      expect(session.dcId).toBe(2);
      expect(session.serverAddress).toBe("149.154.167.51");
    } finally {
      await clearClient(owner);
    }
    expect(getClient(owner)).toBeNull();
  });
});
