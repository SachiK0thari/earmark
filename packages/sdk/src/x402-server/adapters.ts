/** Thin adapters. Typed structurally, so the SDK depends on neither framework. */
import type { EarmarkServer, PaidRoute, Payment } from "./server.ts";

interface HonoLikeContext {
  req: { raw: Request };
  res: Response;
  set(key: "payment", value: Payment): void;
}

/** Hono middleware: `app.get("/api/fx", honoPaid(server, { price: 10_000n }), handler)`. */
export function honoPaid(server: EarmarkServer, route: PaidRoute) {
  // `any` context: Hono's Context is invariant in its Env, so no structural type fits every app.
  return async (context: any, next: () => Promise<void>): Promise<Response | void> => {
    const c = context as HonoLikeContext;
    const result = await server.process(c.req.raw, route);
    if (result.kind === "respond") return result.response;
    c.set("payment", result.payment);
    await next();
    if (c.res.ok) await result.delivered();
    for (const [k, v] of Object.entries(result.headers)) c.res.headers.set(k, v);
  };
}

interface ExpressLikeRequest {
  method: string;
  originalUrl: string;
  headers: Record<string, string | string[] | undefined>;
}
interface ExpressLikeResponse {
  locals: Record<string, unknown>;
  statusCode: number;
  status(code: number): ExpressLikeResponse;
  setHeader(name: string, value: string): unknown;
  send(body: any): unknown; // `any` keeps Express from narrowing the handler's body type
  once(event: "finish", listener: () => void): unknown;
}

/** Express middleware. The settled payment is in `res.locals.payment`. */
export function expressPaid(server: EarmarkServer, route: PaidRoute) {
  return async (req: ExpressLikeRequest, res: ExpressLikeResponse, next: (error?: unknown) => void): Promise<void> => {
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      // Only the path is used: the server puts its own public origin in front.
      const result = await server.process(new Request(new URL(req.originalUrl, "http://localhost"), { method: req.method, headers }), route);
      if (result.kind === "respond") {
        res.status(result.response.status);
        result.response.headers.forEach((v, k) => res.setHeader(k, v));
        res.send(await result.response.text());
        return;
      }
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
      res.locals.payment = result.payment;
      res.once("finish", () => {
        if (res.statusCode < 400) void result.delivered();
      });
    } catch (error) {
      next(error);
      return;
    }
    next();
  };
}
