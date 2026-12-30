import { NextResponse } from "next/server";
import { getWalletStatus, updatePassport } from "@/lib/nexusNetworkWallet";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
const PASSPORT_KEYS = new Set([
  "enabled",
  "maxPerRequestMicroUsd",
  "maxPerDayMicroUsd",
  "expiresAt",
  "chains",
  "sessionDepositMicroUsd",
]);

export async function GET() {
  try {
    return NextResponse.json(getWalletStatus(), { headers: NO_STORE });
  } catch {
    return NextResponse.json(
      { error: "Could not read the network wallet." },
      { status: 500, headers: NO_STORE }
    );
  }
}

export async function PATCH(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Object.keys(body).every((k) => PASSPORT_KEYS.has(k))
  ) {
    return NextResponse.json({ error: "Unknown field" }, { status: 400, headers: NO_STORE });
  }
  try {
    const passport = await updatePassport(body);
    return NextResponse.json({ passport }, { headers: NO_STORE });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not save.";
    return NextResponse.json({ error: msg.slice(0, 200) }, { status: 400, headers: NO_STORE });
  }
}
