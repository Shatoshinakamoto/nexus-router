import { NextResponse } from "next/server";
import { gatewayId, pinGatewayKey } from "@/lib/nexusNetworkWallet";
import {
  NexusP2pSelectorError,
  resolveNexusP2pBaseUrl,
} from "@omniroute/open-sse/nexus/nexusP2p.js";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  let body: { baseUrl?: unknown; publicKeyHex?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad("Invalid JSON");
  }
  if (typeof body?.baseUrl !== "string" || typeof body?.publicKeyHex !== "string") {
    return bad("Send { baseUrl, publicKeyHex }.");
  }
  try {
    const baseUrl = resolveNexusP2pBaseUrl(body.baseUrl);
    const pins = await pinGatewayKey(baseUrl, body.publicKeyHex);
    return NextResponse.json({ pinned: gatewayId(baseUrl), pins }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof NexusP2pSelectorError) return bad(err.message);
    return bad(err instanceof Error ? err.message.slice(0, 200) : "Could not pin key.");
  }
}

export async function DELETE(request: Request) {
  let body: { baseUrl?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad("Invalid JSON");
  }
  if (typeof body?.baseUrl !== "string") return bad("baseUrl is required.");
  try {
    const baseUrl = resolveNexusP2pBaseUrl(body.baseUrl);
    const pins = await pinGatewayKey(baseUrl, null);
    return NextResponse.json({ pins }, { headers: NO_STORE });
  } catch (err) {
    return bad(err instanceof Error ? err.message.slice(0, 200) : "Could not unpin key.");
  }
}
