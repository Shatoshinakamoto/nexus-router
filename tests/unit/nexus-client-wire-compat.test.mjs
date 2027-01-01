import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CLIENT_WIRE_PROFILES,
  parseSseEvents,
  runClientWireCompatSmoke,
} from "../../src/nexusClientWireCompat.js";

describe("NXR-34: live HTTP/SSE client wire compatibility & WaitBoard pass-through", () => {
  it("parses OpenAI and Anthropic SSE event blocks", () => {
    const events = parseSseEvents(
      'event: content_block_delta\ndata: {"text":"ok"}\n\ndata: [DONE]\n\n'
    );
    assert.equal(events.length, 2);
    assert.equal(events[0].event, "content_block_delta");
    assert.equal(events[1].data, "[DONE]");
  });

  it("passes live in-process HTTP/SSE smoke for Hermes, OpenClaw, OpenCode, Claude Code, Cursor & WaitBoard", async () => {
    assert.equal(CLIENT_WIRE_PROFILES.length, 5);
    const result = await runClientWireCompatSmoke();
    assert.equal(result.ok, true, JSON.stringify(result, null, 2));

    const byId = Object.fromEntries(result.clients.map((c) => [c.id, c]));
    assert.equal(byId.hermes.status, 200);
    assert.equal(byId.openclaw.status, 200);
    assert.ok(byId.openclaw.sseEventCount >= 3);
    assert.equal(byId.opencode.status, 200);
    assert.ok(byId.opencode.sseEventCount >= 3);
    assert.equal(byId.claudeCode.status, 200);
    assert.equal(byId.claudeCode.forwardedAnthropicVersion, "2023-06-01");
    assert.equal(byId.claudeCode.forwardedCluster, "apex");
    assert.equal(byId.cursor.status, 200);
    assert.equal(byId.cursor.forwardedCursorChecksum, "nxr34-test-checksum");

    assert.equal(result.waitBoard.pass, true);
    assert.equal(result.waitBoard.postStatus, 201);
    assert.equal(result.waitBoard.getStatus, 200);
    assert.equal(result.waitBoard.badHeaderStatus, 400);
    assert.equal(result.waitBoard.nonInterrupting, true);
  });
});
