import { Hono } from "hono";
import { consoleRoutes } from "./console";
import { adminRoutes } from "./http/admin";
import { apiRoutes } from "./http/api";
import { notFound, onError } from "./http/problem";
import { installRoutes } from "./install";
import { personRoutes } from "./person";

export { Ledger } from "./ledger";

const app = new Hono<{ Bindings: Env }>();

app.get("/healthz", (c) => c.json({ ok: true }));
app.route("/v1/admin", adminRoutes);
app.route("/v1", apiRoutes);
app.route("/admin", consoleRoutes);
app.route("/p", personRoutes);
app.route("/", installRoutes);
app.onError(onError);
app.notFound(notFound);

export default app;
