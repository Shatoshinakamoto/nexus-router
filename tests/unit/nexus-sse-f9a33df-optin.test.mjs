import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createNexusRouterServer } from "../../open-sse/nexus/index.js";
import {
  F9A33DF_GUARD_ENV,
  F9A33DF_GUARD_HEADER,
  MAX_SSE_LINE_BYTES,
  isUpstreamF9a33dfGuardsEnabled,
  resolveClientFormat,
} from "../../src/lib/nexus/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const routerRoot = path.resolve(here, "../..");

function sseStreamResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        if (chunk instanceof Uint8Array) {
          controller.enqueue(chunk);
        } else {
          controller.enqueue(encoder.encode(chunk));
        }
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function parseSseDataEvents(raw) {
  const events = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let eventName = null;
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) {
        const after = line.slice(5);
        dataLines.push(after.startsWith(" ") ? after.slice(1) : after);
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join("\n") });
    }
  }
  return events;
}

async function withProxyServer(opts, fn) {
  const server = createNexusRouterServer({
    host: "127.0.0.1",
    port: 0,
    gatewayUrl: "http://127.0.0.1:19997",
    ...opts,
  });
  const addr = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function postRaw(baseUrl, pathname, body, headers = {}) {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${baseUrl}${pathname}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...headers,
        },
      },
      (res) => {
        const parts = [];
        res.on("data", (c) => parts.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(parts).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

function measureDirBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += measureDirBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

describe("NXH-W7-04: opt-in f9a33df SSE & Claude error-finish guards", () => {
  it("defaults OFF and honors explicit boolean precedence over NEXUS_ROUTER_ENABLE_F9A33DF_GUARDS", () => {
    assert.equal(isUpstreamF9a33dfGuardsEnabled(undefined, {}), false);
    assert.equal(isUpstreamF9a33dfGuardsEnabled({}, {}), false);
    assert.equal(isUpstreamF9a33dfGuardsEnabled({}, { [F9A33DF_GUARD_ENV]: "0" }), false);
    assert.equal(isUpstreamF9a33dfGuardsEnabled({}, { [F9A33DF_GUARD_ENV]: "true" }), false);
    assert.equal(isUpstreamF9a33dfGuardsEnabled({}, { [F9A33DF_GUARD_ENV]: "1" }), true);
    assert.equal(
      isUpstreamF9a33dfGuardsEnabled(
        { enableUpstreamF9a33dfGuards: false },
        { [F9A33DF_GUARD_ENV]: "1" },
      ),
      false,
    );
    assert.equal(isUpstreamF9a33dfGuardsEnabled({ enableUpstreamF9a33dfGuards: true }, {}), true);

    assert.equal(resolveClientFormat("/v1/messages", {}), "claude");
    assert.equal(
      resolveClientFormat("/v1/chat/completions", { "anthropic-version": "2023-06-01" }),
      "claude",
    );
    assert.equal(
      resolveClientFormat("/v1/chat/completions", { "x-nexus-client": "claude-code" }),
      "claude",
    );
    assert.equal(resolveClientFormat("/v1/chat/completions", {}), "openai");
  });

  it("default OFF leaves SSE <think> passthrough and Claude finish_reason error untouched", async () => {
    const rawSse = [
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi <thi"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"nk>secret</think>Done"},"finish_reason":null}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const fetchImpl = async (url) => {
      if (url.endsWith("/v1/messages")) {
        return new Response(
          JSON.stringify({ id: "m1", choices: [{ index: 0, finish_reason: "error" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return sseStreamResponse(rawSse);
    };

    await withProxyServer({ fetchImpl }, async (baseUrl) => {
      const sseRes = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
      assert.equal(sseRes.status, 200);
      assert.equal(sseRes.headers[F9A33DF_GUARD_HEADER.toLowerCase()], undefined);
      assert.equal(sseRes.text, rawSse.join(""));

      const claudeRes = await postRaw(baseUrl, "/v1/messages", { model: "auto" });
      assert.equal(claudeRes.status, 200);
      assert.equal(claudeRes.headers[F9A33DF_GUARD_HEADER.toLowerCase()], undefined);
      assert.equal(JSON.parse(claudeRes.text).choices[0].finish_reason, "error");
    });

    // Explicit opt-out overrides env=1.
    const prev = process.env[F9A33DF_GUARD_ENV];
    process.env[F9A33DF_GUARD_ENV] = "1";
    try {
      await withProxyServer({ fetchImpl, enableUpstreamF9a33dfGuards: false }, async (baseUrl) => {
        const sseRes = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
        assert.equal(sseRes.status, 200);
        assert.equal(sseRes.headers[F9A33DF_GUARD_HEADER.toLowerCase()], undefined);
        assert.equal(sseRes.text, rawSse.join(""));
      });
    } finally {
      if (prev === undefined) delete process.env[F9A33DF_GUARD_ENV];
      else process.env[F9A33DF_GUARD_ENV] = prev;
    }
  });

  it("opt-in ON splits split-delta <think>...</think>, QwQ close tags, held tail on [DONE], and preserves UTF-8", async () => {
    const emoji = Buffer.from("🚀", "utf8");
    const sseChunks = [
      ": keepalive\n\n",
      'data: {"id":"c1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi <thi"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"<th"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"nk>step 1</th"},"finish_reason":null}]}\n\n',
      Buffer.concat([
        Buffer.from('data: {"id":"c1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"ink>Done '),
        emoji.subarray(0, 2),
      ]),
      Buffer.concat([
        emoji.subarray(2),
        Buffer.from('"},"finish_reason":null}]}\n\n'),
      ]),
      "data: not-json-payload\n\n",
      'data: {"id":"c1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"tail <th"},"finish_reason":null}]}\n\n',
      "data: [DONE]\n\n",
    ];
    // Fix chunk 2 so it completes `<thi` + `nk>` cleanly without injecting a literal `<th` into the think tag.
    const cleanChunks = sseChunks.filter((_, idx) => idx !== 2);
    const heldOnlyChunks = [
      'data: {"id":"c2","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"<thi"},"finish_reason":null}]}\n\n',
      'data: {"id":"c2","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"nk>plan</think>ok"},"finish_reason":null}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const qwqChunks = [
      'data: {"id":"q1","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"implicit thought</think>final"},"finish_reason":null}]}\n\n',
      "data: [DONE]\n\n",
    ];
    let mode = "split";
    const fetchImpl = async () => {
      if (mode === "held") return sseStreamResponse(heldOnlyChunks);
      if (mode === "qwq") return sseStreamResponse(qwqChunks);
      return sseStreamResponse(cleanChunks);
    };

    await withProxyServer({ fetchImpl, enableUpstreamF9a33dfGuards: true }, async (baseUrl) => {
      const r1 = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
      assert.equal(r1.status, 200);
      assert.equal(r1.headers[F9A33DF_GUARD_HEADER.toLowerCase()], "f9a33df");
      assert.ok(r1.text.includes(": keepalive"));
      assert.ok(r1.text.includes("data: not-json-payload"));

      const ev1 = parseSseDataEvents(r1.text);
      const json1 = ev1.filter((e) => e.data.startsWith("{")).map((e) => JSON.parse(e.data));
      const textOut = json1.map((x) => x.choices[0]?.delta?.content || "").join("");
      const reasoningOut = json1.map((x) => x.choices[0]?.delta?.reasoning_content || "").join("");
      assert.equal(reasoningOut, "step 1");
      assert.equal(textOut, "Hi Done 🚀tail <th");
      assert.equal(ev1[ev1.length - 1].data, "[DONE]");

      // Held-only first chunk is suppressed cleanly (no dangling empty event before answer).
      mode = "held";
      const r2 = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
      assert.equal(r2.status, 200);
      const ev2 = parseSseDataEvents(r2.text);
      assert.equal(ev2.length, 2);
      const d2 = JSON.parse(ev2[0].data).choices[0].delta;
      assert.equal(d2.reasoning_content, "plan");
      assert.equal(d2.content, "ok");
      assert.equal(ev2[1].data, "[DONE]");

      // QwQ-style unopened closing tag.
      mode = "qwq";
      const r3 = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
      const ev3 = parseSseDataEvents(r3.text);
      const d3 = JSON.parse(ev3[0].data).choices[0].delta;
      assert.equal(d3.reasoning_content, "implicit thought");
      assert.equal(d3.content, "final");
    });
  });

  it("opt-in ON fails Claude error finish reasons (JSON, first SSE, mid-stream SSE) without cooldown and ignores OpenAI", async () => {
    let scenario = "json_error";
    const fetchImpl = async () => {
      if (scenario === "json_error") {
        return new Response(
          JSON.stringify({
            id: "err-1",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "internal-provider-detail-canary" },
                finish_reason: "error",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (scenario === "sse_first_error") {
        return sseStreamResponse([
          'data: {"id":"e1","choices":[{"index":0,"delta":{},"finish_reason":"error"}]}\n\n',
        ]);
      }
      return sseStreamResponse([
        'data: {"id":"e2","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
        'data: {"id":"e2","choices":[{"index":0,"delta":{},"finish_reason":"error"}]}\n\n',
        'data: {"id":"e2","choices":[{"index":0,"delta":{"content":"never"},"finish_reason":"stop"}]}\n\n',
      ]);
    };

    await withProxyServer({ fetchImpl, enableUpstreamF9a33dfGuards: true }, async (baseUrl) => {
      // JSON error on /v1/messages -> 502, cooldown_connection=false, fixed error message (CWE-532).
      const rJson = await postRaw(baseUrl, "/v1/messages", { model: "auto" });
      assert.equal(rJson.status, 502);
      assert.equal(rJson.headers["x-nexus-cooldown-connection"], "0");
      assert.equal(rJson.headers[F9A33DF_GUARD_HEADER.toLowerCase()], "f9a33df");
      const jErr = JSON.parse(rJson.text);
      assert.equal(jErr.error.code, "upstream_response_failed");
      assert.equal(jErr.error.cooldown_connection, false);
      assert.equal(rJson.text.includes("internal-provider-detail-canary"), false);

      // Claude via /v1/chat/completions + anthropic-version header -> 502.
      const rHdr = await postRaw(
        baseUrl,
        "/v1/chat/completions",
        { model: "auto" },
        { "anthropic-version": "2023-06-01" },
      );
      assert.equal(rHdr.status, 502);

      // OpenAI client on /v1/chat/completions -> untouched HTTP 200.
      const rOpenAi = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto" });
      assert.equal(rOpenAi.status, 200);
      assert.equal(rOpenAi.headers[F9A33DF_GUARD_HEADER.toLowerCase()], "f9a33df");
      assert.equal(JSON.parse(rOpenAi.text).choices[0].finish_reason, "error");

      // SSE error on first chunk -> HTTP 502 JSON.
      scenario = "sse_first_error";
      const rFirst = await postRaw(
        baseUrl,
        "/v1/chat/completions",
        { model: "auto", stream: true },
        { "x-nexus-client": "claude-code" },
      );
      assert.equal(rFirst.status, 502);
      assert.equal(rFirst.headers["x-nexus-cooldown-connection"], "0");
      assert.equal(JSON.parse(rFirst.text).error.code, "upstream_response_failed");

      // SSE error mid-stream -> event: error frame and stream terminated before trailing "never".
      scenario = "sse_mid_error";
      const rMid = await postRaw(baseUrl, "/v1/messages", { model: "auto", stream: true });
      assert.equal(rMid.status, 200);
      const events = parseSseDataEvents(rMid.text);
      assert.equal(events.length, 2);
      assert.equal(JSON.parse(events[0].data).choices[0].delta.content, "partial");
      assert.equal(events[1].event, "error");
      assert.equal(JSON.parse(events[1].data).error.code, "upstream_response_failed");
      assert.equal(JSON.parse(events[1].data).error.cooldown_connection, false);
      assert.equal(rMid.text.includes("never"), false);
    });
  });

  it("activates via NEXUS_ROUTER_ENABLE_F9A33DF_GUARDS=1 and bypasses oversized SSE lines cleanly (CWE-400)", async () => {
    const oversizedLine = `data: {"pad":"${"x".repeat(MAX_SSE_LINE_BYTES + 128)}"}\n\n`;
    const fetchImpl = async () => sseStreamResponse([oversizedLine, "data: [DONE]\n\n"]);
    const prev = process.env[F9A33DF_GUARD_ENV];
    process.env[F9A33DF_GUARD_ENV] = "1";
    try {
      await withProxyServer({ fetchImpl }, async (baseUrl) => {
        const res = await postRaw(baseUrl, "/v1/chat/completions", { model: "auto", stream: true });
        assert.equal(res.status, 200);
        assert.equal(res.headers[F9A33DF_GUARD_HEADER.toLowerCase()], "f9a33df");
        assert.ok(res.text.length > MAX_SSE_LINE_BYTES);
        assert.ok(res.text.endsWith("data: [DONE]\n\n"));
      });
    } finally {
      if (prev === undefined) delete process.env[F9A33DF_GUARD_ENV];
      else process.env[F9A33DF_GUARD_ENV] = prev;
    }
  });

  it("keeps NXR-26 core byte budget strictly below 255,000 B", () => {
    const openSseNexusBytes = measureDirBytes(path.join(routerRoot, "open-sse/nexus"));
    const corePkgBytes = measureDirBytes(path.join(routerRoot, "packages/nexus-router-core"));
    const total = openSseNexusBytes + corePkgBytes;
    assert.ok(total < 255_000, `expected < 255,000 B, got ${total} B`);
  });
});
