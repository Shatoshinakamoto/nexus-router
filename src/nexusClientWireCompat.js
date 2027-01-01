/**
 * nexusClientWireCompat.js — NXR-34 live in-process HTTP/SSE wire-format compatibility
 * smoke harness covering Hermes, OpenClaw, OpenCode, Claude Code, and Cursor over both
 * OpenAI `/v1/chat/completions` and Anthropic `/v1/messages`, plus non-interrupting
 * WaitBoard `/v1/nexus/waits` & `x-nexus-wait-session` header pass-through (`CCR-1`).
 *
 * Zero external network calls or dependencies: spins up real loopback HTTP/1.1 servers
 * (`127.0.0.1:0`) with real SSE streaming framing.
 */
import http from "node:http";
import { createNexusRouterServer } from "../open-sse/nexus/nexusHttpProxy.js";

export const CLIENT_WIRE_PROFILES = Object.freeze([
  Object.freeze({
    id: "hermes",
    label: "Hermes Agent",
    protocol: "openai",
    path: "/v1/chat/completions",
    model: "nexus/auto",
    stream: false,
    authScheme: "bearer",
    extraHeaders: Object.freeze({ "x-nexus-client": "hermes/1.0" }),
  }),
  Object.freeze({
    id: "openclaw",
    label: "OpenClaw",
    protocol: "openai",
    path: "/v1/chat/completions",
    model: "nexus/auto",
    stream: true,
    authScheme: "bearer",
    extraHeaders: Object.freeze({ "x-nexus-client": "openclaw/2.1" }),
  }),
  Object.freeze({
    id: "opencode",
    label: "OpenCode",
    protocol: "openai",
    path: "/v1/chat/completions",
    model: "nexus/auto",
    stream: true,
    authScheme: "bearer",
    extraHeaders: Object.freeze({ "x-nexus-client": "opencode/2.7" }),
  }),
  Object.freeze({
    id: "claudeCode",
    label: "Claude Code",
    protocol: "anthropic",
    path: "/v1/messages",
    model: "nexus/tier/apex",
    stream: true,
    authScheme: "x-api-key",
    extraHeaders: Object.freeze({
      "anthropic-version": "2023-06-01",
      "x-nexus-client": "claude-code/1.0",
    }),
  }),
  Object.freeze({
    id: "cursor",
    label: "Cursor",
    protocol: "openai",
    path: "/v1/chat/completions",
    model: "nexus/auto",
    stream: true,
    authScheme: "bearer",
    extraHeaders: Object.freeze({
      "x-cursor-checksum": "nxr34-test-checksum",
      "x-nexus-client": "cursor/0.50",
    }),
  }),
]);

export function buildClientWireRequest(profile, { apiKey, waitSession } = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...profile.extraHeaders,
  };
  if (apiKey) {
    if (profile.authScheme === "x-api-key") headers["x-api-key"] = apiKey;
    else headers.Authorization = `Bearer ${apiKey}`;
  }
  if (waitSession) {
    headers["x-nexus-wait-session"] = waitSession;
  }
  const body =
    profile.protocol === "anthropic"
      ? {
          model: profile.model,
          max_tokens: 64,
          stream: profile.stream,
          messages: [{ role: "user", content: [{ type: "text", text: `ping from ${profile.id}` }] }],
        }
      : {
          model: profile.model,
          stream: profile.stream,
          messages: [{ role: "user", content: `ping from ${profile.id}` }],
          ...(profile.id === "openclaw"
            ? { tools: [{ type: "function", function: { name: "get_status", parameters: { type: "object" } } }] }
            : {}),
        };
  return { path: profile.path, headers, body };
}

export function parseSseEvents(rawText) {
  const events = [];
  const blocks = String(rawText || "").split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join("\n") });
    }
  }
  return events;
}

function sendHttpRequest(baseUrl, reqPath, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    const payload = body === null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null && reqHeaders["Content-Length"] === undefined) {
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(url, { method, headers: reqHeaders }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function createMockGatewayServer(captured) {
  const waits = new Map();
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      captured.push({ method: req.method, path: url.pathname, headers: req.headers, body });

      if (req.method === "POST" && url.pathname === "/v1/nexus/waits") {
        const id = body?.wait_id || "wait-001";
        const row = {
          wait_id: id,
          status: "waiting_non_interrupting",
          session: req.headers["x-nexus-wait-session"] || null,
          non_interrupting: req.headers["x-nexus-non-interrupting"] === "1",
        };
        waits.set(id, row);
        const out = JSON.stringify({ ok: true, wait: row });
        res.writeHead(201, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
        res.end(out);
        return;
      }

      if (req.method === "GET" && url.pathname === "/v1/nexus/waits") {
        const out = JSON.stringify({ ok: true, waits: [...waits.values()] });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
        res.end(out);
        return;
      }

      if (url.pathname === "/v1/chat/completions") {
        if (body?.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
          res.write(`data: ${JSON.stringify({ id: "cmpl-sse", choices: [{ index: 0, delta: { reasoning_content: "checking" } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ id: "cmpl-sse", choices: [{ index: 0, delta: { content: "ok" } }] })}\n\n`);
          res.end("data: [DONE]\n\n");
          return;
        }
        const out = JSON.stringify({
          id: "cmpl-json",
          object: "chat.completion",
          model: body?.model || "auto",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
        });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
        res.end(out);
        return;
      }

      if (url.pathname === "/v1/messages") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_nxr34", model: body?.model || "auto" } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "ok" } })}\n\n`);
        res.end(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });
}

/**
 * Runs a real live in-process HTTP/SSE compatibility smoke across all 5 clients
 * plus WaitBoard `/v1/nexus/waits` and `x-nexus-wait-session` header pass-through.
 */
export async function runClientWireCompatSmoke(options = {}) {
  const apiKey = options.apiKey || "nxr34-smoke-key";
  const waitSession = options.waitSession || "sess-nxr34-001";
  const captured = [];
  const gateway = createMockGatewayServer(captured);
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const gwPort = gateway.address().port;

  const router = createNexusRouterServer({
    host: "127.0.0.1",
    port: 0,
    apiKey,
    gatewayUrl: `http://127.0.0.1:${gwPort}`,
  });
  await new Promise((resolve) => router.listen(0, "127.0.0.1", resolve));
  const routerBase = `http://127.0.0.1:${router.address().port}`;

  try {
    const clientResults = [];
    for (const profile of CLIENT_WIRE_PROFILES) {
      const reqSpec = buildClientWireRequest(profile, { apiKey, waitSession });
      const before = captured.length;
      const res = await sendHttpRequest(routerBase, reqSpec.path, {
        method: "POST",
        headers: reqSpec.headers,
        body: reqSpec.body,
      });
      const upstream = captured[before] || null;
      const isSse = String(res.headers["content-type"] || "").includes("text/event-stream");
      const sseEvents = isSse ? parseSseEvents(res.text) : [];
      const okJson = !isSse && res.status === 200 && JSON.parse(res.text).choices?.[0]?.message?.content === "ok";
      const okSse =
        isSse &&
        res.status === 200 &&
        (profile.protocol === "anthropic"
          ? sseEvents.some((e) => e.event === "content_block_delta") && sseEvents.some((e) => e.event === "message_stop")
          : sseEvents.some((e) => e.data === "[DONE]"));

      clientResults.push({
        id: profile.id,
        protocol: profile.protocol,
        stream: profile.stream,
        status: res.status,
        pass:
          (okJson || okSse) &&
          upstream?.headers["x-nexus-wait-session"] === waitSession &&
          upstream?.headers["x-nexus-non-interrupting"] === "1" &&
          res.headers["x-nexus-wait-session"] === waitSession &&
          res.headers["x-nexus-non-interrupting"] === "1",
        forwardedClient: upstream?.headers["x-nexus-client"] || null,
        forwardedAnthropicVersion: upstream?.headers["anthropic-version"] || null,
        forwardedCursorChecksum: upstream?.headers["x-cursor-checksum"] || null,
        forwardedCluster: upstream?.headers["x-p2p-cluster"] || null,
        sseEventCount: sseEvents.length,
      });
    }

    // Non-interrupting WaitBoard POST + GET pass-through
    const waitPost = await sendHttpRequest(routerBase, "/v1/nexus/waits", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "x-nexus-wait-session": waitSession,
      },
      body: { wait_id: "wait-nxr34-1", task: "ci-build" },
    });
    const waitGet = await sendHttpRequest(routerBase, "/v1/nexus/waits", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "x-nexus-wait-session": waitSession,
      },
    });
    const badWaitHdr = await sendHttpRequest(routerBase, "/v1/nexus/waits", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "x-nexus-wait-session": "bad session with spaces!",
      },
    });

    const waitPostJson = JSON.parse(waitPost.text || "{}");
    const waitGetJson = JSON.parse(waitGet.text || "{}");
    const waitBoardPass =
      waitPost.status === 201 &&
      waitPostJson.wait?.non_interrupting === true &&
      waitPostJson.wait?.session === waitSession &&
      waitGet.status === 200 &&
      Array.isArray(waitGetJson.waits) &&
      waitGetJson.waits.length === 1 &&
      badWaitHdr.status === 400;

    return {
      ok: clientResults.every((c) => c.pass) && waitBoardPass,
      clients: clientResults,
      waitBoard: {
        pass: waitBoardPass,
        postStatus: waitPost.status,
        getStatus: waitGet.status,
        badHeaderStatus: badWaitHdr.status,
        nonInterrupting: waitPostJson.wait?.non_interrupting === true,
      },
    };
  } finally {
    await new Promise((resolve) => router.close(resolve));
    await new Promise((resolve) => gateway.close(resolve));
  }
}
