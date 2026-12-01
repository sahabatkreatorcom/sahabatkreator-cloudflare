// One Durable Object per tenant: a WebSocket fan-out hub for the inbox.
// The Worker authenticates the request before forwarding it here, so the DO
// itself trusts its caller.

export class InboxRoom {
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, _env: unknown) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server as WebSocket);

      server.send(
        JSON.stringify({ type: "connected", payload: { at: Date.now() }, at: Date.now() }),
      );

      return new Response(null, { status: 101, webSocket: client } as ResponseInit);
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { type?: string; payload?: unknown };
      const message = JSON.stringify({
        type: body.type ?? "event",
        payload: body.payload ?? null,
        at: Date.now(),
      });

      let delivered = 0;
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(message);
          delivered++;
        } catch {
          // Dead socket: the runtime cleans it up.
        }
      }
      return Response.json({ ok: true, delivered });
    }

    if (url.pathname === "/status") {
      return Response.json({ sockets: this.ctx.getWebSockets().length });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
      return;
    }
    if (message === "count") {
      ws.send(JSON.stringify({ type: "presence", payload: { sockets: this.ctx.getWebSockets().length } }));
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }
}
