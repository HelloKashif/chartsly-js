import type { operations } from "./schema.js";

export type { components, operations, paths } from "./schema.js";

type Json<T> = T extends { content: { "application/json": infer B } } ? B : never;
/** The JSON body an operation takes. */
export type Body<Op extends keyof operations> = operations[Op] extends { requestBody?: infer R } ? Json<NonNullable<R>> : never;
/** The JSON an operation answers. */
export type Result<Op extends keyof operations> = operations[Op] extends { responses: infer R }
  ? R extends { 200: infer A } ? Json<A> : R extends { 201: infer C } ? Json<C> : never
  : never;
type Query<Op extends keyof operations> = operations[Op] extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;

export type Render = Result<"get_v1_render">;
export type RenderRequest = Body<"post_v1_renders">;
export type Chart = Result<"get_v1_chart">;
export type ChartInput = Body<"post_v1_charts">;
export type Template = Result<"get_v1_template">;
export type Account = Result<"get_v1_account">;
export type Batch = Result<"get_v1_batch">;
export type BatchRequest = Body<"post_v1_batches">;
export type Page<T> = { data: T[]; next?: string | null };

export interface ClientOptions {
  /** An API key (`cs_…`). Defaults to `CHARTSLY_API_KEY` in the environment. Keyless calls (`chartUrl`) need none. */
  apiKey?: string;
  /** Defaults to `https://chartsly.com/api`. */
  baseUrl?: string;
  /** Another `fetch`, for tests or a proxy. */
  fetch?: typeof fetch;
  /** Milliseconds between two asks while waiting for a render or a batch. Default 1000. */
  pollMs?: number;
  /** Retries on 429 and 503, which wait for `Retry-After`. Default 2. */
  maxRetries?: number;
  /** Milliseconds before a call is given up. Default 120000, since a render waits for its picture. */
  timeoutMs?: number;
}

/** What the API refused, with its code, the field it names and the page that explains it. */
export class ChartslyError extends Error {
  readonly status: number;
  readonly code: string;
  readonly param?: string;
  readonly layer?: string;
  readonly docUrl?: string;
  readonly details?: unknown[];
  /** The failed render, when a render is what failed (HTTP 422). */
  readonly render?: Render;
  constructor(status: number, body: any) {
    const e = body?.error ?? body ?? {};
    super(e.message ?? `Chartsly answered ${status}`);
    this.name = "ChartslyError";
    this.status = status;
    this.code = e.code ?? "unknown";
    this.param = e.param;
    this.layer = e.layer;
    this.docUrl = e.doc_url;
    this.details = e.details;
    if (body && body.status === "failed") this.render = body;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = (k: string): string | undefined => (typeof process !== "undefined" ? process.env?.[k] : undefined);

export class Chartsly {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly doFetch: typeof fetch;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly pollMs: number;

  constructor(options: ClientOptions = {}) {
    this.apiKey = options.apiKey ?? env("CHARTSLY_API_KEY") ?? env("CHARTSLY_KEY");
    this.baseUrl = (options.baseUrl ?? env("CHARTSLY_API_URL") ?? "https://chartsly.com/api").replace(/\/+$/, "");
    this.doFetch = options.fetch ?? ((...a) => fetch(...a));
    this.maxRetries = options.maxRetries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.pollMs = options.pollMs ?? 1000;
  }

  /** One call to the API. The resources below are this with the paths filled in. */
  async request<T = unknown>(method: string, path: string, options: { query?: Record<string, unknown>; body?: unknown; form?: FormData } = {}): Promise<T> {
    if (!this.apiKey) throw new ChartslyError(401, { error: { code: "unauthenticated", message: "Set CHARTSLY_API_KEY or pass apiKey. Make a key at https://chartsly.com/app/keys." } });
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(options.query ?? {})) if (v != null) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { authorization: `Bearer ${this.apiKey}`, accept: "application/json", "user-agent": "chartsly-node/0.1" };
    let body: BodyInit | undefined;
    if (options.form) body = options.form;
    else if (options.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(options.body); }
    for (let attempt = 0; ; attempt++) {
      const res = await this.doFetch(url, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs) });
      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        const header = res.headers.get("retry-after");
        const wait = header == null ? NaN : Number(header);
        await sleep((Number.isFinite(wait) && wait >= 0 ? Math.min(wait, 30) : 2 ** attempt) * 1000);
        continue;
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      let json: any;
      try { json = text ? JSON.parse(text) : undefined; } catch { json = { error: { code: "invalid_response", message: text.slice(0, 200) } }; }
      if (!res.ok) throw new ChartslyError(res.status, json);
      return json as T;
    }
  }

  readonly account = { get: () => this.request<Account>("GET", "/v1/account") };

  readonly renders = {
    /** Draw a template with modifications, or an inline chart. Returns once the picture is ready, unless `wait: false`. */
    create: async (req: RenderRequest): Promise<Render> => {
      const render = await this.request<Render>("POST", "/v1/renders", { body: req });
      return req.wait === false || render.status === "done" || render.status === "failed" ? render : this.renders.wait(render.id as string);
    },
    get: (id: string) => this.request<Render>("GET", `/v1/renders/${enc(id)}`),
    /** Ask for a render until it is done. A failed render throws `ChartslyError` with the render on `error.render`. */
    wait: async (id: string): Promise<Render> => {
      for (;;) {
        const render = await this.renders.get(id);
        if (render.status === "done") return render;
        if (render.status === "failed") throw new ChartslyError(422, render);
        await sleep(this.pollMs);
      }
    },
    list: (q: Query<"get_v1_renders"> = {}) => this.request<Page<Render>>("GET", "/v1/renders", { query: q as any }),
    /** Every render, page after page. */
    all: (q: Query<"get_v1_renders"> = {}) => paged<Render>((cursor) => this.renders.list({ ...q, cursor } as any)),
    /** Draw and download the picture's bytes. */
    download: async (req: RenderRequest): Promise<{ render: Render; bytes: Uint8Array }> => {
      const render = await this.renders.create(req);
      const res = await this.doFetch(render.url as string);
      if (!res.ok) throw new ChartslyError(res.status, { error: { code: "download_failed", message: `The picture could not be read (${res.status}).` } });
      return { render, bytes: new Uint8Array(await res.arrayBuffer()) };
    },
  };

  readonly batches = {
    /** Render one template many times (up to 1,000 items) in the background. Answers at once: `wait` for it, or give a `webhook_url`. */
    create: (req: BatchRequest) => this.request<Batch>("POST", "/v1/batches", { body: req }),
    /** The batch's progress, and the page of its renders after `cursor`. */
    get: (id: string, cursor?: string) => this.request<Batch>("GET", `/v1/batches/${enc(id)}`, { query: { cursor } }),
    /** Ask for a batch until its last render is done or failed. */
    wait: async (id: string): Promise<Batch> => {
      for (;;) {
        const batch = await this.batches.get(id);
        if (batch.status === "done") return batch;
        await sleep(this.pollMs);
      }
    },
    /** Every render of a batch, in the order its items were given. */
    renders: (id: string) => paged<Render>(async (cursor) => {
      const batch = await this.batches.get(id, cursor);
      return { data: (batch.renders ?? []) as Render[], next: batch.next };
    }),
  };

  readonly charts = {
    list: (q: Query<"get_v1_charts"> = {}) => this.request<Page<Chart>>("GET", "/v1/charts", { query: q as any }),
    all: (q: Query<"get_v1_charts"> = {}) => paged<Chart>((cursor) => this.charts.list({ ...q, cursor } as any)),
    create: (input: ChartInput) => this.request<Chart>("POST", "/v1/charts", { body: input }),
    get: (id: string) => this.request<Chart>("GET", `/v1/charts/${enc(id)}`),
    update: (id: string, patch: Body<"patch_v1_chart">) => this.request<Chart>("PATCH", `/v1/charts/${enc(id)}`, { body: patch }),
    delete: (id: string) => this.request<void>("DELETE", `/v1/charts/${enc(id)}`),
    /** Replace a chart's data with CSV text (`data`) or `columns` and `rows`. */
    setData: (id: string, data: Body<"put_v1_chart_data">) => this.request<Chart>("PUT", `/v1/charts/${enc(id)}/data`, { body: data }),
    duplicate: (id: string) => this.request<Chart>("POST", `/v1/charts/${enc(id)}/duplicate`),
    publish: (id: string, options: { slug?: string } = {}) => this.request<Chart>("POST", `/v1/charts/${enc(id)}/publish`, { body: options }),
    unpublish: (id: string) => this.request<Chart>("DELETE", `/v1/charts/${enc(id)}/publish`),
  };

  readonly templates = {
    list: (q: Query<"get_v1_templates"> = {}) => this.request<Page<Template>>("GET", "/v1/templates", { query: q as any }),
    all: (q: Query<"get_v1_templates"> = {}) => paged<Template>((cursor) => this.templates.list({ ...q, cursor } as any)),
    create: (input: Body<"post_v1_templates">) => this.request<Template>("POST", "/v1/templates", { body: input }),
    get: (id: string) => this.request<Template>("GET", `/v1/templates/${enc(id)}`),
    update: (id: string, patch: Body<"patch_v1_template">) => this.request<Template>("PATCH", `/v1/templates/${enc(id)}`, { body: patch }),
    delete: (id: string) => this.request<void>("DELETE", `/v1/templates/${enc(id)}`),
    duplicate: (id: string) => this.request<Template>("POST", `/v1/templates/${enc(id)}/duplicate`),
    /** A link that opens the template's editor for someone without an account. */
    editorLink: (id: string, options: { expires_in?: number } = {}) => this.request<{ url: string }>("POST", `/v1/templates/${enc(id)}/editor-links`, { body: options }),
    layers: {
      list: (template: string) => this.request<{ data: Layer[] }>("GET", `/v1/templates/${enc(template)}/layers`),
      get: (template: string, layer: string) => this.request<Layer>("GET", `/v1/templates/${enc(template)}/layers/${enc(layer)}`),
      create: (template: string, layer: Body<"post_v1_template_layers">) => this.request<Layer>("POST", `/v1/templates/${enc(template)}/layers`, { body: layer }),
      update: (template: string, layer: string, patch: Body<"patch_v1_template_layer">) => this.request<Layer>("PATCH", `/v1/templates/${enc(template)}/layers/${enc(layer)}`, { body: patch }),
      delete: (template: string, layer: string) => this.request<void>("DELETE", `/v1/templates/${enc(template)}/layers/${enc(layer)}`),
      duplicate: (template: string, layer: string) => this.request<Layer>("POST", `/v1/templates/${enc(template)}/layers/${enc(layer)}/duplicate`),
      move: (template: string, layer: string, to: { parent?: string; index?: number }) => this.request<Layer>("POST", `/v1/templates/${enc(template)}/layers/${enc(layer)}/move`, { body: to }),
    },
  };

  readonly collections = {
    list: (q: Query<"get_v1_collections"> = {}) => this.request<Page<any>>("GET", "/v1/collections", { query: q as any }),
    create: (input: Body<"post_v1_collections">) => this.request<any>("POST", "/v1/collections", { body: input }),
    get: (id: string) => this.request<any>("GET", `/v1/collections/${enc(id)}`),
    update: (id: string, patch: Body<"patch_v1_collection">) => this.request<any>("PATCH", `/v1/collections/${enc(id)}`, { body: patch }),
    delete: (id: string) => this.request<void>("DELETE", `/v1/collections/${enc(id)}`),
  };

  readonly fonts = {
    list: () => this.request<{ data: any[] }>("GET", "/v1/fonts"),
    get: (id: string) => this.request<any>("GET", `/v1/fonts/${enc(id)}`),
    /** Upload one face. `licensed: true` states that you hold a licence to use it in your images. */
    upload: (file: Blob, options: { licensed: boolean; family?: string; filename?: string }) => {
      const form = new FormData();
      form.set("file", file, options.filename ?? "font.ttf");
      form.set("licensed", String(options.licensed));
      if (options.family) form.set("family", options.family);
      return this.request<any>("POST", "/v1/fonts", { form });
    },
    delete: (id: string) => this.request<void>("DELETE", `/v1/fonts/${enc(id)}`),
  };

  readonly webhooks = {
    list: () => this.request<{ data: any[] }>("GET", "/v1/webhooks"),
    create: (input: Body<"post_v1_webhooks">) => this.request<any>("POST", "/v1/webhooks", { body: input }),
    get: (id: string) => this.request<any>("GET", `/v1/webhooks/${enc(id)}`),
    delete: (id: string) => this.request<void>("DELETE", `/v1/webhooks/${enc(id)}`),
  };
}

export type Layer = Record<string, unknown> & { id?: string; name?: string; type?: string };

const enc = encodeURIComponent;

async function* paged<T>(fetchPage: (cursor?: string) => Promise<Page<T>>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor);
    yield* page.data;
    cursor = page.next ?? undefined;
  } while (cursor);
}

export interface KeylessChart {
  type?: "line" | "bar" | "area" | "scatter" | "pie" | "donut" | "combo" | "table" | "map";
  labels: Array<string | number>;
  /** Series, each a list of numbers. Up to 20. */
  series: Array<Array<number | null>>;
  seriesLabels?: string[];
  title?: string;
  source?: string;
  format?: "png" | "jpeg" | "webp" | "pdf" | "svg";
  width?: number;
  height?: number;
  scale?: number;
  stacked?: boolean;
  horizontal?: boolean;
  theme?: string;
  colors?: string[];
  prefix?: string;
  suffix?: string;
  decimals?: number;
  baseUrl?: string;
}

/** The address of a chart made from the data in it: no account and no key, for a try-out or a README. */
export function chartUrl(chart: KeylessChart): string {
  const q = new URLSearchParams();
  q.set("type", chart.type ?? "bar");
  q.set("labels", chart.labels.join(","));
  chart.series.forEach((s, i) => q.set(`data${i + 1}`, s.map((v) => v ?? "").join(",")));
  chart.seriesLabels?.forEach((l, i) => q.set(`label${i + 1}`, l));
  for (const k of ["title", "source", "format", "width", "height", "scale", "theme", "prefix", "suffix", "decimals"] as const) if (chart[k] != null) q.set(k, String(chart[k]));
  if (chart.stacked) q.set("stacked", "true");
  if (chart.horizontal) q.set("horizontal", "true");
  if (chart.colors?.length) q.set("colors", chart.colors.join(","));
  return `${(chart.baseUrl ?? "https://chartsly.com/api").replace(/\/+$/, "")}/chart?${q}`;
}

/** The address of a template drawn by URL (the template's URLs must be on in its Use it tab). Layers: `{ title: "Hi", "title.color": "#fff" }`. */
export function imageUrl(template: string, layers: Record<string, string | number | boolean> = {}, options: { format?: "png" | "jpeg" | "webp" | "pdf" | "gif" | "mp4"; baseUrl?: string; signature?: string } = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(layers)) q.set(k, String(v));
  if (options.signature) q.set("s", options.signature);
  const qs = q.toString();
  return `${(options.baseUrl ?? "https://chartsly.com/api").replace(/\/+$/, "")}/image/${enc(template)}.${options.format ?? "png"}${qs ? `?${qs}` : ""}`;
}

/** The one-line tag's address: any page's own title, description and icon on a template. */
export function ogUrl(template: string, pageUrl: string, options: { baseUrl?: string; signature?: string } = {}): string {
  const q = new URLSearchParams({ template, url: pageUrl });
  if (options.signature) q.set("s", options.signature);
  return `${(options.baseUrl ?? "https://chartsly.com/api").replace(/\/+$/, "")}/og?${q}`;
}
