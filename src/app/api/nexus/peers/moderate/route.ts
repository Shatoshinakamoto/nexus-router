import { NextResponse } from "next/server";
import { PeerModerationError } from "@omniroute/open-sse/nexus/nexusPeerModeration.js";
import {
  NO_STORE_HEADERS,
  deriveTenantId,
  getModerationStore,
} from "@/lib/nexusPeerRuntime";

export const dynamic = "force-dynamic";

const ALLOWED_ACTIONS = new Set(["block", "unblock", "pin", "deprioritize"]);

export async function POST(request: Request) {
  let body: { action?: unknown; peer_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const action = typeof body?.action === "string" ? body.action.trim() : "";
  if (!ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json(
      { error: 'action must be "block", "unblock", "pin", or "deprioritize".' },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  try {
    const tenant = deriveTenantId(request);
    const store = getModerationStore();
    const moderation =
      action === "block"
        ? store.block(tenant, body.peer_id)
        : action === "unblock"
          ? store.unblock(tenant, body.peer_id)
          : action === "pin"
            ? store.pin(tenant, body.peer_id)
            : store.deprioritize(tenant, body.peer_id);
    return NextResponse.json(
      {
        ok: true,
        moderation,
        exclude_header: store.buildExcludePeersHeader(tenant),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    if (err instanceof PeerModerationError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.status || 400, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { error: "Could not update peer moderation." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
