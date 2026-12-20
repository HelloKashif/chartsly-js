# chartsly

Charts and on-brand images from your data, in one call. The official [Chartsly](https://chartsly.com) client for Node 20+, Bun, Deno and the browser. Typed from the API's own OpenAPI file; free, with 10,000 renders a month.

```sh
npm install chartsly
```

## Make an image

```ts
import { Chartsly } from "chartsly";

const chartsly = new Chartsly(); // reads CHARTSLY_API_KEY

const render = await chartsly.renders.create({
  template: "open-graph-image", // a starter, or one of your templates
  modifications: { title: { text: "Launch week", color: "#fde047" }, author: "The Chartsly team" },
});
console.log(render.url); // the finished PNG
```

`renders.create` returns once the picture is ready. With `wait: false` it answers at once with the render queued; `renders.wait(id)` waits for it later.

Get a key at [chartsly.com/app/keys](https://chartsly.com/app/keys). `renders.download()` gives the bytes too.

## Make a chart

```ts
const { render } = await chartsly.renders.download({
  chart: { type: "bar", columns: ["Month", "Signups"], rows: [["Jan", 120], ["Feb", 180], ["Mar", 260]], title: "Signups" },
  format: "png",
});
```

Save a chart and publish it as a live embed whose numbers you replace with one call:

```ts
const chart = await chartsly.charts.create({ name: "Signups", type: "line", columns: ["Month", "Signups"], rows: [["Jan", 120]] });
await chartsly.charts.publish(chart.id!);
await chartsly.charts.setData(chart.id!, { data: "Month,Signups\nJan,120\nFeb,180" });
```

## Addresses, no key

```ts
import { chartUrl, imageUrl, ogUrl } from "chartsly";

chartUrl({ labels: ["Q1", "Q2", "Q3"], series: [[4, 6, 5]], title: "Revenue" }); // a chart in an <img>
imageUrl("rec_01…", { title: "Hello" }, { format: "webp" });                      // a template by URL
ogUrl("rec_01…", "https://example.com/blog/post");                                // that page's own OG image
```

Signed URLs need the template's secret, which belongs on your server: `import { signedImageUrl } from "chartsly/server"`.

## What it covers

`account`, `renders` (with `wait`), `batches`, `charts`, `templates` (with `layers`), `collections`, `fonts` and `webhooks`. For a call without a helper, `chartsly.request("GET", "/v1/…")`. Types for every body and answer come from `schema.d.ts`, made by `npm run generate`.

Failures throw `ChartslyError` with `status`, `code`, `param`, `layer` and `docUrl`; a failed render is on `error.render`. A 429 or 503 is retried after its `Retry-After`.

## Many images at once

```ts
const batch = await chartsly.batches.create({ template: "tpl_…", items: [{ modifications: { title: "Welcome, Ada" } }, { modifications: { title: "Welcome, Grace" } }] });
await chartsly.batches.wait(batch.id!);
for await (const render of chartsly.batches.renders(batch.id!)) console.log(render.url);
```

Docs: [chartsly.com/docs/sdks](https://chartsly.com/docs/sdks) · Command line: [`@chartsly/cli`](https://github.com/HelloKashif/chartsly-cli) · Python: [chartsly-python](https://github.com/HelloKashif/chartsly-python) · Go: [chartsly-go](https://github.com/HelloKashif/chartsly-go)

MIT licensed.
