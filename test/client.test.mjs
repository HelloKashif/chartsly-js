import { test } from "node:test";
import assert from "node:assert/strict";
import { Chartsly, ChartslyError, chartUrl, imageUrl, ogUrl } from "../dist/index.js";
import { sign, signedImageUrl } from "../dist/server.js";

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("sends the key and a render's body, and reads the render", async () => {
  let seen;
  const api = new Chartsly({ apiKey: "cs_test", fetch: async (url, init) => { seen = { url: String(url), init }; return json(201, { id: "rnd_1", status: "done", url: "https://x/y.png" }); } });
  const render = await api.renders.create({ template: "open-graph-image", modifications: { title: "Hi" } });
  assert.equal(render.id, "rnd_1");
  assert.equal(seen.url, "https://chartsly.com/api/v1/renders");
  assert.equal(seen.init.headers.authorization, "Bearer cs_test");
  assert.deepEqual(JSON.parse(seen.init.body), { template: "open-graph-image", modifications: { title: "Hi" } });
});

test("a refusal carries its code, field and doc page; a failed render rides along", async () => {
  const api = new Chartsly({ apiKey: "cs_test", fetch: async () => json(422, { id: "rnd_2", status: "failed", error: { code: "invalid_spec", message: "no", layer: "title", doc_url: "https://chartsly.com/docs/errors#invalid_spec" } }) });
  await assert.rejects(api.renders.create({ template: "t" }), (e) => e instanceof ChartslyError && e.code === "invalid_spec" && e.layer === "title" && e.render?.id === "rnd_2");
});

test("waits for Retry-After on 503 and tries again", async () => {
  let n = 0;
  const api = new Chartsly({ apiKey: "k", fetch: async () => (++n === 1 ? json(503, { error: { code: "busy", message: "busy" } }, { "retry-after": "0" }) : json(200, { id: "a", name: "A" })) });
  assert.equal((await api.account.get()).name, "A");
  assert.equal(n, 2);
});

test("lists page after page", async () => {
  const pages = { "": { data: [{ id: "1" }, { id: "2" }], next: "c2" }, c2: { data: [{ id: "3" }] } };
  const api = new Chartsly({ apiKey: "k", fetch: async (url) => json(200, pages[new URL(url).searchParams.get("cursor") ?? ""]) });
  const ids = [];
  for await (const r of api.renders.all()) ids.push(r.id);
  assert.deepEqual(ids, ["1", "2", "3"]);
});

test("a call without a key says where to get one", async () => {
  const had = process.env.CHARTSLY_API_KEY; delete process.env.CHARTSLY_API_KEY;
  await assert.rejects(new Chartsly().account.get(), /app\/keys/);
  if (had) process.env.CHARTSLY_API_KEY = had;
});

test("URL builders", () => {
  assert.equal(chartUrl({ labels: ["Q1", "Q2"], series: [[1, 2]], title: "T" }), "https://chartsly.com/api/chart?type=bar&labels=Q1%2CQ2&data1=1%2C2&title=T");
  assert.equal(imageUrl("rec_1", { title: "Hi there" }, { format: "webp" }), "https://chartsly.com/api/image/rec_1.webp?title=Hi+there");
  assert.equal(ogUrl("rec_1", "https://a.dev/x"), "https://chartsly.com/api/og?template=rec_1&url=https%3A%2F%2Fa.dev%2Fx");
});

test("signs the query as sent, without s", () => {
  const url = new URL(signedImageUrl("rec_1", { title: "Hi" }, "secret"));
  assert.equal(url.searchParams.get("s"), sign("title=Hi", "secret"));
  assert.equal(url.search, `?title=Hi&s=${sign("title=Hi", "secret")}`);
});

// Against production, no key: a chart by URL.
test("a keyless chart URL draws a PNG", async () => {
  const res = await fetch(chartUrl({ labels: ["Jan", "Feb", "Mar"], series: [[3, 5, 4]], title: "SDK smoke" }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /image\/png/);
});

// Against production with CHARTSLY_API_KEY: render a starter.
test("renders a starter with a key", { skip: !process.env.CHARTSLY_API_KEY }, async () => {
  const api = new Chartsly();
  const { render, bytes } = await api.renders.download({ template: "open-graph-image", modifications: { title: "From the SDK" } });
  assert.equal(render.status, "done");
  assert.ok(bytes.length > 1000);
});

test("a render answered before it is done is waited for", async () => {
  let gets = 0;
  const api = new Chartsly({ apiKey: "k", pollMs: 1, fetch: async (url, init) => {
    if (init.method === "POST") return json(202, { id: "rnd_q", status: "queued" });
    return json(200, ++gets < 3 ? { id: "rnd_q", status: "rendering" } : { id: "rnd_q", status: "done", url: "https://x/q.png" });
  } });
  assert.equal((await api.renders.create({ template: "t" })).url, "https://x/q.png");
  assert.equal(gets, 3);
  const queued = await api.renders.create({ template: "t", wait: false });
  assert.equal(queued.status, "queued", "wait: false answers at once");
});

test("a batch is waited for and its renders walked page by page", async () => {
  let polls = 0;
  const api = new Chartsly({ apiKey: "k", pollMs: 1, fetch: async (url, init) => {
    const u = new URL(url);
    if (init.method === "POST") { assert.equal(JSON.parse(init.body).items.length, 2); return json(202, { id: "bat_1", status: "running", count: 2 }); }
    if (u.searchParams.get("cursor") === "p2") return json(200, { id: "bat_1", status: "done", renders: [{ id: "r2" }] });
    return json(200, { id: "bat_1", status: ++polls > 1 ? "done" : "running", done: 2, renders: [{ id: "r1" }], next: "p2" });
  } });
  const batch = await api.batches.create({ template: "tpl_1", items: [{ modifications: { title: "A" } }, { modifications: { title: "B" } }] });
  assert.equal((await api.batches.wait(batch.id)).done, 2);
  const ids = [];
  for await (const r of api.batches.renders("bat_1")) ids.push(r.id);
  assert.deepEqual(ids, ["r1", "r2"]);
});
