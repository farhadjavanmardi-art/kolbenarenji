import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk@0.131.0";

/* 5 Pollar (kolbenarenji.com/5p): writes all Claude texts with the site's own
   Anthropic key, for every visitor; nobody enters a key. The key is read from
   app_config (anthropic_api_key) with the service role and never leaves the server.
   Protection against abuse, since the endpoint is public:
   - only requests from the site's own pages (Origin check),
   - a per-visitor limit (requests per hour, by IP),
   - a daily budget for all visitors together (sum of cost_usd in ai_usage_log
     for purpose '5p' today; app_config fivep_daily_budget_usd, default 10 USD).
   Every call is logged in ai_usage_log.
   Deploy with verify_jwt = false (the page sends only the publishable key). */

const SB_URL = Deno.env.get("SUPABASE_URL") || "";
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const MODEL = "claude-opus-5-5";
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6; // USD per token
const MAX_PROMPT = 200_000;
const PER_IP_PER_HOUR = 40;      // one full analysis is about 15 requests
const DEFAULT_DAILY_BUDGET = 10; // USD, all visitors together
const ALLOWED_ORIGIN = /^(https:\/\/(www\.)?kolbenarenji\.com|https:\/\/kolbenarenji[-a-z0-9]*\.vercel\.app|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Per-visitor limit, kept in this function instance (a fresh instance starts from zero;
// the daily budget below is the hard limit).
const hits = new Map<string, number[]>();
function overIpLimit(ip: string): boolean {
  const now = Date.now(), hour = 3600_000;
  const list = (hits.get(ip) || []).filter((t) => now - t < hour);
  if (list.length >= PER_IP_PER_HOUR) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < hour)) hits.delete(k);
  return false;
}

const svc = { apikey: SB_SERVICE, Authorization: "Bearer " + SB_SERVICE };
async function configValue(key: string): Promise<string> {
  const res = await fetch(`${SB_URL}/rest/v1/app_config?select=value&key=eq.${key}`, { headers: svc });
  if (!res.ok) return "";
  const rows = await res.json().catch(() => []);
  return rows?.[0]?.value || "";
}
async function spentToday(): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  const res = await fetch(`${SB_URL}/rest/v1/ai_usage_log?select=cost_usd&purpose=eq.5p&date=eq.${day}`, { headers: svc });
  if (!res.ok) return Infinity; // fail closed
  const rows = await res.json().catch(() => null);
  if (!Array.isArray(rows)) return Infinity;
  return rows.reduce((s: number, r: { cost_usd: number }) => s + (Number(r.cost_usd) || 0), 0);
}

const anthropicKey = () => configValue("anthropic_api_key");

async function logUsage(tokensIn: number, tokensOut: number) {
  await fetch(`${SB_URL}/rest/v1/ai_usage_log`, {
    method: "POST",
    headers: { apikey: SB_SERVICE, Authorization: "Bearer " + SB_SERVICE, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({
      date: new Date().toISOString().slice(0, 10),
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_usd: Math.round((tokensIn * PRICE_IN + tokensOut * PRICE_OUT) * 10000) / 10000,
      purpose: "5p",
    }),
  }).catch(() => {});
}

// The page asks for JSON in the prompt; take the outermost object from the answer.
function extractJson(text: string): unknown {
  const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json(405, { code: "method", message: "POST only" });

  const origin = req.headers.get("Origin") || "";
  if (!ALLOWED_ORIGIN.test(origin)) return json(403, { code: "forbidden", message: "این سرویس فقط از صفحه‌ی 5P در دسترس است." });
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (overIpLimit(ip)) return json(429, { code: "rate_limited", message: "درخواست‌های شما در این ساعت زیاد شد. کمی بعد دوباره امتحان کنید." });
  const budget = Number(await configValue("fivep_daily_budget_usd")) || DEFAULT_DAILY_BUDGET;
  if ((await spentToday()) >= budget) return json(429, { code: "budget", message: "سقف استفاده‌ی امروز پر شده است. فردا دوباره امتحان کنید." });

  const body = await req.json().catch(() => ({}));
  const prompt = typeof body?.prompt === "string" ? body.prompt : "";
  if (!prompt.trim()) return json(400, { code: "bad_request", message: "متن درخواست خالی است." });
  if (prompt.length > MAX_PROMPT) return json(413, { code: "prompt_too_large", message: "درخواست خیلی بزرگ است." });

  const apiKey = await anthropicKey();
  if (!apiKey) return json(500, { code: "no_key", message: "کلید API در app_config ثبت نشده است." });

  const client = new Anthropic({ apiKey });
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: prompt }],
    });
    const msg = await stream.finalMessage();
    await logUsage(msg.usage.input_tokens ?? 0, msg.usage.output_tokens ?? 0);
    if (msg.stop_reason === "refusal") return json(422, { code: "refused", message: "Claude به این درخواست پاسخ نداد." });
    if (msg.stop_reason === "max_tokens") return json(502, { code: "invalid_json", message: "پاسخ ناقص ماند. دوباره امتحان کنید." });
    const text = msg.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    const data = extractJson(text);
    if (data === null) return json(502, { code: "invalid_json", message: "پاسخ Claude قابل خواندن نبود." });
    return json(200, { data });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json(502, { code: "auth", message: "کلید API سایت معتبر نیست." });
    if (e instanceof Anthropic.RateLimitError) return json(429, { code: "rate_limited", message: "درخواست‌ها زیاد شد." });
    if (e instanceof Anthropic.APIError) return json(502, { code: "api_error", message: `خطای Claude API (${e.status ?? "شبکه"})` });
    console.error("fivep-generate:", String(e));
    return json(500, { code: "server_error", message: "خطای سرور." });
  }
});
