import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

const EMPTY_WINDOW = {
  requests: 0,
  compressed: 0,
  bypassed: 0,
  tokensBeforeEst: 0,
  tokensAfterEst: 0,
  tokensSavedEst: 0,
  savedPct: 0,
  imagesGenerated: 0,
  avgCompressionMs: 0,
  errors: 0,
};

export async function GET() {
  return NextResponse.json(
    {
      windows: {
        today: EMPTY_WINDOW,
        yesterday: EMPTY_WINDOW,
        last7d: EMPTY_WINDOW,
        last30d: EMPTY_WINDOW,
        all: EMPTY_WINDOW,
      },
      timeline: [],
      recent: [],
    },
    { headers: NO_STORE }
  );
}
