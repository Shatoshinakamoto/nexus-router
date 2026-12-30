import { NextResponse } from "next/server";
import { buildClientPresets } from "@omniroute/open-sse/nexus/nexusClientPresets.js";
import { NO_STORE_HEADERS } from "@/lib/nexusPeerRuntime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let baseUrl = "http://127.0.0.1:20128";
  try {
    const u = new URL(request.url);
    baseUrl = `${u.protocol}//${u.host}`;
  } catch {
    // Keep loopback default.
  }
  return NextResponse.json(
    { ok: true, presets: buildClientPresets(baseUrl) },
    { headers: NO_STORE_HEADERS }
  );
}
