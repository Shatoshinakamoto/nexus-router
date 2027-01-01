// =============================================================================
// File: src/lib/nexus/sseUpstreamGuards.mjs
// Purpose: Opt-in runtime orchestration (Wave N7 / NXH-W7-04) wiring Wave N6
//          helpers `createThinkTagStreamSplitter` and
//          `evaluateChatErrorFinishForClaude` into `nexusHttpProxy.js`.
//          Lives under `src/lib/nexus/` to keep the NXR-26 headless core budget
//          (`open-sse/nexus` + `packages/nexus-router-core`) strictly < 255,000 B.
// Default: OFF unless `opts.enableUpstreamF9a33dfGuards === true` or env
//          `NEXUS_ROUTER_ENABLE_F9A33DF_GUARDS === "1"` (explicit boolean wins).
// Bounds:  CWE-20, CWE-400 (line + choice caps), CWE-532 (fixed error message),
//          CWE-1321 (safe-key cloning). Zero external dependencies.
// =============================================================================

import {
  MAX_SYNTH_CHOICES,
  createThinkTagStreamSplitter,
  evaluateChatErrorFinishForClaude,
} from "./upstreamSyncF9a33df.mjs";

export const F9A33DF_GUARD_ENV = "NEXUS_ROUTER_ENABLE_F9A33DF_GUARDS";
export const F9A33DF_GUARD_HEADER = "X-Nexus-Upstream-Guard";
export const MAX_SSE_LINE_BYTES = 1024 * 1024;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isRecord = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && !ArrayBuffer.isView(v);

function cloneSafe(obj) {
  const out = {};
  for (const k of Object.keys(obj)) {
    if (!UNSAFE_KEYS.has(k)) out[k] = obj[k];
  }
  return out;
}

function buildTemplate(obj) {
  const tpl = {};
  for (const k of ["id", "object", "created", "model"]) {
    if (typeof obj[k] === "string" || (typeof obj[k] === "number" && Number.isFinite(obj[k]))) {
      tpl[k] = obj[k];
    }
  }
  if (!tpl.object) tpl.object = "chat.completion.chunk";
  return tpl;
}

function getHeaderCaseInsensitive(headers, targetLower) {
  if (!headers || typeof headers !== "object") return "";
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === targetLower) {
      const val = headers[k];
      return typeof val === "string" ? val : "";
    }
  }
  return "";
}

/**
 * Resolves whether Wave N7 upstream f9a33df guards are active.
 * Explicit boolean `opts.enableUpstreamF9a33dfGuards` takes precedence over env.
 * Defaults OFF unless explicitly enabled.
 */
export function isUpstreamF9a33dfGuardsEnabled(opts, env = process.env) {
  if (typeof opts?.enableUpstreamF9a33dfGuards === "boolean") {
    return opts.enableUpstreamF9a33dfGuards;
  }
  return env?.[F9A33DF_GUARD_ENV] === "1";
}

/**
 * Infers client wire format (`"claude"` vs `"openai"`) from request path & headers.
 */
export function resolveClientFormat(pathname, reqHeaders) {
  if (pathname === "/v1/messages") return "claude";
  if (getHeaderCaseInsensitive(reqHeaders, "anthropic-version").trim().length > 0) {
    return "claude";
  }
  const client = getHeaderCaseInsensitive(reqHeaders, "x-nexus-client").trim();
  if (/^claude\b/i.test(client)) return "claude";
  return "openai";
}

function buildClaudeErrorBody(verdict) {
  return JSON.stringify({
    error: {
      type: verdict.type,
      code: verdict.code,
      message: verdict.message,
      cooldown_connection: verdict.cooldownConnection,
    },
  });
}

function sendClaudeErrorJson(res, verdict, baseHeaders) {
  if (res.writableEnded || res.destroyed) return;
  const body = buildClaudeErrorBody(verdict);
  const headers = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    [F9A33DF_GUARD_HEADER]: "f9a33df",
    "X-Nexus-Cooldown-Connection": verdict.cooldownConnection ? "1" : "0",
  };
  if (baseHeaders["X-Nexus-Wait-Session"]) {
    headers["X-Nexus-Wait-Session"] = baseHeaders["X-Nexus-Wait-Session"];
    headers["X-Nexus-Non-Interrupting"] = "1";
  }
  res.writeHead(verdict.status, headers);
  res.end(body);
}

/**
 * Transforms an OpenAI-shaped SSE byte stream using `createThinkTagStreamSplitter`
 * and `evaluateChatErrorFinishForClaude`. Returns `true` when the response has been
 * fully handled.
 */
async function proxyGuardedSseStream(res, upstream, respHeaders, clientFormat) {
  const sseHeaders = {
    ...respHeaders,
    "Cache-Control": "no-cache",
    [F9A33DF_GUARD_HEADER]: "f9a33df",
  };
  const splitters = new Map();
  const decoder = new TextDecoder("utf-8");
  const reader = upstream.body.getReader();

  let headersWritten = false;
  let aborted = false;
  let pending = "";
  let bypassingLine = false;
  let suppressNextBlank = false;
  let lastTemplate = { object: "chat.completion.chunk" };

  const ensureHeaders = () => {
    if (!headersWritten && !res.writableEnded && !res.destroyed) {
      res.writeHead(upstream.status, sseHeaders);
      headersWritten = true;
    }
  };

  const writeRaw = (text) => {
    if (!text || aborted || res.writableEnded || res.destroyed) return;
    ensureHeaders();
    res.write(text);
  };

  const getSplitter = (idx) => {
    if (splitters.has(idx)) return splitters.get(idx);
    if (splitters.size >= MAX_SYNTH_CHOICES) return null;
    const s = createThinkTagStreamSplitter();
    splitters.set(idx, s);
    return s;
  };

  const emitFlushChunks = () => {
    for (const [idx, splitter] of splitters.entries()) {
      const tail = splitter.flush();
      if (tail.text || tail.reasoning) {
        const delta = {};
        if (tail.text) delta.content = tail.text;
        if (tail.reasoning) delta.reasoning_content = tail.reasoning;
        writeRaw(
          `data: ${JSON.stringify({ ...lastTemplate, choices: [{ index: idx, delta, finish_reason: null }] })}\n\n`,
        );
      }
    }
    splitters.clear();
  };

  const handleClaudeError = async (verdict) => {
    aborted = true;
    await reader.cancel().catch(() => {});
    if (!headersWritten) {
      sendClaudeErrorJson(res, verdict, respHeaders);
      headersWritten = true;
      return;
    }
    if (!res.writableEnded && !res.destroyed) {
      res.write(`event: error\ndata: ${buildClaudeErrorBody(verdict)}\n\n`);
      res.end();
    }
  };

  const processLine = async (rawLine, hasEol) => {
    const cr = rawLine.endsWith("\r");
    const line = cr ? rawLine.slice(0, -1) : rawLine;
    const eol = hasEol ? (cr ? "\r\n" : "\n") : "";

    if (line === "") {
      if (suppressNextBlank) {
        suppressNextBlank = false;
        return;
      }
      writeRaw(eol);
      return;
    }

    if (!line.startsWith("data:")) {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }

    const afterColon = line.slice(5);
    const payload = afterColon.startsWith(" ") ? afterColon.slice(1) : afterColon;
    const trimmed = payload.trim();

    if (trimmed === "") {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }

    if (trimmed === "[DONE]") {
      suppressNextBlank = false;
      emitFlushChunks();
      writeRaw(line + eol);
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }
    if (!isRecord(parsed)) {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }

    const errVerdict = evaluateChatErrorFinishForClaude(parsed, clientFormat);
    if (errVerdict.failed) {
      await handleClaudeError(errVerdict);
      return;
    }

    if (!Array.isArray(parsed.choices)) {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }

    lastTemplate = buildTemplate(parsed);
    const safeObj = cloneSafe(parsed);
    const preFinishChoices = [];
    const nextChoices = [];
    let touched = false;

    for (let i = 0; i < parsed.choices.length; i += 1) {
      const choice = parsed.choices[i];
      if (!isRecord(choice)) {
        nextChoices.push(choice);
        continue;
      }
      const choiceIdx =
        typeof choice.index === "number" && Number.isInteger(choice.index) && choice.index >= 0
          ? choice.index
          : i;
      const isFinishing = choice.finish_reason !== null && choice.finish_reason !== undefined;

      if (!isRecord(choice.delta)) {
        nextChoices.push(cloneSafe(choice));
        continue;
      }

      const nextDelta = cloneSafe(choice.delta);
      const hasContent = typeof choice.delta.content === "string";

      if (hasContent) {
        const splitter = getSplitter(choiceIdx);
        if (splitter) {
          const part = splitter.push(choice.delta.content);
          let text = part.text;
          let reasoning = part.reasoning;
          if (isFinishing) {
            const tail = splitter.flush();
            text += tail.text;
            reasoning += tail.reasoning;
            splitters.delete(choiceIdx);
          }
          const changed =
            text !== choice.delta.content || reasoning.length > 0 || part.held || part.opened;
          if (changed) {
            touched = true;
            if (text.length > 0) {
              nextDelta.content = text;
            } else {
              delete nextDelta.content;
            }
            if (reasoning.length > 0) {
              nextDelta.reasoning_content =
                typeof nextDelta.reasoning_content === "string"
                  ? nextDelta.reasoning_content + reasoning
                  : reasoning;
            }
            if (Object.keys(nextDelta).length === 0 && !isFinishing) {
              continue;
            }
          }
        }
      } else if (isFinishing && splitters.has(choiceIdx)) {
        const tail = splitters.get(choiceIdx).flush();
        splitters.delete(choiceIdx);
        if (tail.text || tail.reasoning) {
          touched = true;
          const flushDelta = {};
          if (tail.text) flushDelta.content = tail.text;
          if (tail.reasoning) flushDelta.reasoning_content = tail.reasoning;
          preFinishChoices.push({ index: choiceIdx, delta: flushDelta, finish_reason: null });
        }
      }

      const nextChoice = cloneSafe(choice);
      nextChoice.delta = nextDelta;
      nextChoices.push(nextChoice);
    }

    if (!touched && preFinishChoices.length === 0) {
      suppressNextBlank = false;
      writeRaw(line + eol);
      return;
    }

    if (preFinishChoices.length > 0) {
      suppressNextBlank = false;
      writeRaw(
        `data: ${JSON.stringify({ ...lastTemplate, choices: preFinishChoices })}\n\n`,
      );
    }

    if (nextChoices.length === 0) {
      suppressNextBlank = true;
      return;
    }

    suppressNextBlank = false;
    safeObj.choices = nextChoices;
    writeRaw(`data: ${JSON.stringify(safeObj)}${eol}`);
  };

  const feedText = async (chunkText) => {
    let cursor = 0;
    while (cursor < chunkText.length && !aborted) {
      const nl = chunkText.indexOf("\n", cursor);
      if (bypassingLine) {
        if (nl < 0) {
          writeRaw(chunkText.slice(cursor));
          return;
        }
        writeRaw(chunkText.slice(cursor, nl + 1));
        bypassingLine = false;
        cursor = nl + 1;
        continue;
      }
      if (nl < 0) {
        const rest = chunkText.slice(cursor);
        if (Buffer.byteLength(pending, "utf8") + Buffer.byteLength(rest, "utf8") > MAX_SSE_LINE_BYTES) {
          writeRaw(pending + rest);
          pending = "";
          bypassingLine = true;
        } else {
          pending += rest;
        }
        return;
      }
      const line = pending + chunkText.slice(cursor, nl);
      pending = "";
      cursor = nl + 1;
      await processLine(line, true);
    }
  };

  const onClose = () => {
    if (!res.writableEnded) {
      aborted = true;
      reader.cancel().catch(() => {});
    }
  };
  res.once("close", onClose);

  try {
    while (!aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        await feedText(decoder.decode(value, { stream: true }));
      }
    }
    if (!aborted) {
      const tailText = decoder.decode();
      if (tailText) await feedText(tailText);
      if (pending.length > 0 && !aborted) {
        if (bypassingLine) {
          writeRaw(pending);
        } else {
          await processLine(pending, false);
        }
        pending = "";
      }
      if (!aborted) {
        emitFlushChunks();
        ensureHeaders();
        if (!res.writableEnded && !res.destroyed) res.end();
      }
    }
  } catch {
    if (!headersWritten && !res.writableEnded && !res.destroyed) {
      const body = JSON.stringify({
        error: { message: "upstream gateway error", code: "bad_gateway" },
      });
      res.writeHead(502, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    res.removeListener("close", onClose);
  }
  return true;
}

/**
 * Optional Wave N7 hook invoked by `nexusHttpProxy.js` after `doFetch()`.
 * Returns `false` synchronously when the opt-in flag is OFF so existing proxy
 * behavior remains completely unchanged.
 */
export function handleF9a33dfUpstream(
  opts,
  res,
  upstream,
  contentType,
  respHeaders,
  pathname,
  reqHeaders,
) {
  if (!isUpstreamF9a33dfGuardsEnabled(opts)) {
    return false;
  }
  const clientFormat = resolveClientFormat(pathname, reqHeaders);
  const ctLower = String(contentType || "").toLowerCase();
  if (ctLower.includes("text/event-stream") && upstream?.body) {
    return proxyGuardedSseStream(res, upstream, respHeaders, clientFormat);
  }
  return (async () => {
    const respText = await upstream.text();
    if (ctLower.includes("application/json")) {
      let parsed = null;
      try {
        parsed = JSON.parse(respText);
      } catch {
        parsed = null;
      }
      if (parsed) {
        const verdict = evaluateChatErrorFinishForClaude(parsed, clientFormat);
        if (verdict.failed) {
          sendClaudeErrorJson(res, verdict, respHeaders);
          return true;
        }
      }
    }
    res.writeHead(upstream.status, { ...respHeaders, [F9A33DF_GUARD_HEADER]: "f9a33df" });
    res.end(respText);
    return true;
  })();
}
