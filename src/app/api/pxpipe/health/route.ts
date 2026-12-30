import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST() {
  return NextResponse.json({ healthy: false, installed: false }, { headers: NO_STORE });
}
