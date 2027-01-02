// =============================================================================
// File: src/app/api/nexus/physics-advisor/route.ts
// Purpose: Live Next.js API route for NXH-W12-03 (Kai's 4-question AirLLM-trap
//          pre-download physics calculator) & NXH-W11-02 (opt-in front-door
//          research auto-offload planner, `default_enabled: false`).
// Security: CWE-20 (strict bounds -> 400), CWE-400 (16 KiB body cap -> 413),
//           CCR-1 (`interrupts_foreground: false`), no-store headers.
// =============================================================================

import {
  PHYSICS_ADVISOR_SCHEMA,
  PhysicsValidationError,
  evaluatePreDownloadPhysics,
  getPhysicsAdvisorDefaults,
  planResearchAutoOffload,
} from "../../../../lib/nexus/preDownloadPhysicsAdvisor.mjs";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const MAX_BODY_BYTES = 16 * 1024;
const UTF8_ENCODER = new TextEncoder();

export async function GET(): Promise<Response> {
  return Response.json(
    {
      ok: true,
      ...getPhysicsAdvisorDefaults(),
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function POST(request: Request): Promise<Response> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return Response.json(
      { ok: false, error: "Could not read request body.", code: "invalid_body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (UTF8_ENCODER.encode(rawText).length > MAX_BODY_BYTES) {
    return Response.json(
      { ok: false, error: "Request payload exceeds 16 KiB limit.", code: "payload_too_large" },
      { status: 413, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = rawText.trim() ? JSON.parse(rawText) : null;
  } catch {
    return Response.json(
      { ok: false, error: "Invalid JSON body.", code: "invalid_json" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { ok: false, error: "Request body must be a JSON object.", code: "invalid_body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const record = body as Record<string, unknown>;
  const hasPhysics = "physics" in record && record.physics !== undefined;
  const hasOffload = "offload" in record && record.offload !== undefined;

  try {
    const physics = hasPhysics
      ? evaluatePreDownloadPhysics(record.physics)
      : hasOffload
        ? null
        : evaluatePreDownloadPhysics(record);
    const offload = hasOffload ? planResearchAutoOffload(record.offload) : null;

    return Response.json(
      {
        ok: true,
        schema: PHYSICS_ADVISOR_SCHEMA,
        physics,
        offload,
        interrupts_foreground: false,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof PhysicsValidationError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code, field: err.field },
        { status: err.status || 400, headers: NO_STORE_HEADERS }
      );
    }
    return Response.json(
      { ok: false, error: "Could not evaluate physics advisor request.", code: "internal_error" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
