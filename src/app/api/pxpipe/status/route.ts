import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Honest status for the optional 9Router PXPIPE image-compression companion.
 * Returns installed: false unless an external pxpipe-proxy integration is wired.
 */
export async function GET() {
  return NextResponse.json(
    {
      installed: false,
      enabled: false,
      running: false,
      version: null,
      uptimeMs: 0,
      optionalCompanion: true,
      note: "PXPIPE is an optional external companion from 9Router. Use /dashboard/compression/studio for built-in OmniRoute compression.",
    },
    { headers: NO_STORE }
  );
}
