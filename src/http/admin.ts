import { Hono } from "hono";
import { adminSession } from "../auth";
import { jsonBody, stringField } from "./json";

export const adminRoutes = new Hono<{ Bindings: Env }>();

/** The person's page. Its path is the secret, so it is only shown once. */
export const personLink = (requestUrl: string, key: string): string =>
  `${new URL(requestUrl).origin}/p/${key}`;

adminRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
adminRoutes.get("/people", async (c) =>
  c.json({ people: await (await adminSession(c)).listPeople() }),
);
adminRoutes.post("/people", async (c) => {
  const session = await adminSession(c);
  const body = await jsonBody(c.req.raw);
  const { person, key } = await session.createPerson(
    stringField(body, "label"),
    stringField(body, "github_login"),
  );
  return c.json({ person, key, link: personLink(c.req.url, key) }, 201);
});
adminRoutes.delete("/people/:id", async (c) => {
  await (await adminSession(c)).revokePerson(c.req.param("id"));
  return c.body(null, 204);
});
adminRoutes.get("/requests", async (c) =>
  c.json({ requests: await (await adminSession(c)).listRequests() }),
);
adminRoutes.get("/requests/:id", async (c) =>
  c.json(await (await adminSession(c)).getRequest(c.req.param("id"))),
);
