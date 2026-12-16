// Made Moments Coaching: connects a rider's Strava or Intervals.icu (Garmin) account
// and copies their recent rides into their rider record.
// Secrets (Edge Functions > Secrets): STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, ICU_CLIENT_ID, ICU_CLIENT_SECRET.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const env = (k: string) => Deno.env.get(k) ?? "";
// Prefer the new secret key; fall back to the legacy service role key.
const secretKey = (() => {
  try { const k = JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}"); return k.default || Object.values(k)[0] || ""; } catch { return ""; }
})() || env("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(env("SUPABASE_URL"), secretKey as string, { auth: { persistSession: false } });

type Ride = { id: string; date: string; name: string; min: number; km: number; w: number; np: number; hr: number; best: Record<string, number>; src: string };
type Conn = { user_id: string; provider: string; access_token: string; refresh_token: string | null; expires_at: number | null; athlete_id: string | null; last_sync: string | null };

const day = (d: Date) => d.toISOString().slice(0, 10);
const isRide = (t: string) => /ride/i.test(t || "") && !/e-?bike/i.test(t || "");

async function form(url: string, body: Record<string, string>) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`token request failed (${r.status}): ${j.message || j.error || "unknown"}`);
  return j;
}

/* ---------- Strava ---------- */
async function stravaExchange(code: string) {
  const j = await form("https://www.strava.com/oauth/token", {
    client_id: env("STRAVA_CLIENT_ID"), client_secret: env("STRAVA_CLIENT_SECRET"), code, grant_type: "authorization_code",
  });
  if (!String(j.scope ?? "").includes("activity:read")) throw new Error("Please allow access to your activities on the Strava screen.");
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at, athlete_id: String(j.athlete?.id ?? "") };
}
async function stravaToken(c: Conn) {
  if (c.expires_at && c.expires_at > Date.now() / 1000 + 300) return c.access_token;
  const j = await form("https://www.strava.com/oauth/token", {
    client_id: env("STRAVA_CLIENT_ID"), client_secret: env("STRAVA_CLIENT_SECRET"), grant_type: "refresh_token", refresh_token: c.refresh_token ?? "",
  });
  await admin.from("connections").update({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at })
    .eq("user_id", c.user_id).eq("provider", "strava");
  return j.access_token as string;
}
async function stravaRides(c: Conn, since: Date): Promise<Ride[]> {
  const token = await stravaToken(c);
  const r = await fetch(`https://www.strava.com/api/v3/athlete/activities?per_page=100&after=${Math.floor(since.getTime() / 1000)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(`Strava returned ${r.status}`);
  const list = await r.json();
  return list.filter((a: any) => isRide(a.sport_type || a.type)).map((a: any) => ({
    id: "s" + a.id, date: String(a.start_date_local).slice(0, 10), name: String(a.name || "Ride").slice(0, 80),
    min: Math.round((a.moving_time || 0) / 60), km: Math.round((a.distance || 0) / 100) / 10,
    w: Math.round(a.average_watts || 0), np: Math.round(a.weighted_average_watts || 0), hr: Math.round(a.average_heartrate || 0),
    best: {}, src: "strava",
  }));
}

/* ---------- Intervals.icu (Garmin, Wahoo, Zwift and others synced there) ---------- */
async function icuExchange(code: string) {
  const j = await form("https://intervals.icu/api/oauth/token", {
    client_id: env("ICU_CLIENT_ID"), client_secret: env("ICU_CLIENT_SECRET"), code,
  });
  return { access_token: j.access_token, refresh_token: null, expires_at: null, athlete_id: String(j.athlete?.id ?? "") };
}
async function icuRides(c: Conn, since: Date): Promise<Ride[]> {
  const r = await fetch(`https://intervals.icu/api/v1/athlete/0/activities?oldest=${day(since)}&newest=${day(new Date(Date.now() + 86400000))}`, {
    headers: { Authorization: `Bearer ${c.access_token}` },
  });
  if (!r.ok) throw new Error(`Intervals.icu returned ${r.status}`);
  const list = await r.json();
  return list
    .filter((a: any) => isRide(a.type) && String(a.source || "").toUpperCase() !== "STRAVA" && a.moving_time)
    .map((a: any) => ({
      id: "i" + a.id, date: String(a.start_date_local).slice(0, 10), name: String(a.name || "Ride").slice(0, 80),
      min: Math.round((a.moving_time || 0) / 60), km: Math.round((a.distance || 0) / 100) / 10,
      w: Math.round(a.icu_average_watts || a.average_watts || 0), np: Math.round(a.icu_weighted_avg_watts || 0),
      hr: Math.round(a.average_heartrate || 0), best: {}, src: "icu",
    }));
}

const P = {
  strava: { exchange: stravaExchange, rides: stravaRides },
  icu: { exchange: icuExchange, rides: icuRides },
} as const;
type Prov = keyof typeof P;

/* Save rides into the rider record. A ride already there from another source on the same day
   with about the same length is treated as the same ride and skipped. */
async function saveRides(uid: string, found: Ride[], connPatch: Record<string, unknown>) {
  const { data: row } = await admin.from("riders").select("data").eq("id", uid).maybeSingle();
  const data = row?.data ?? {};
  const map = new Map<string, Ride>((data.rides ?? []).map((x: Ride) => [x.id, x]));
  let added = 0;
  for (const x of found) {
    if (map.has(x.id)) { map.set(x.id, { ...map.get(x.id)!, ...x }); continue; }
    const dup = [...map.values()].some((y) => y.date === x.date && y.src !== x.src && Math.abs((y.min || 0) - x.min) <= 3);
    if (dup) continue;
    map.set(x.id, x); added++;
  }
  const rides = [...map.values()].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 120);
  const conn = { ...(data.conn ?? {}), ...connPatch };
  const { error } = await admin.from("riders").upsert({ id: uid, data: { ...data, rides, conn }, updated_at: new Date().toISOString() });
  if (error) throw error;
  return { added, rides, conn };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u, error: ue } = await admin.auth.getUser(jwt);
    if (ue || !u?.user) return json({ error: "Please sign in again." }, 401);
    const uid = u.user.id;
    const { action, provider, code } = await req.json();
    if (provider && !(provider in P)) return json({ error: "Unknown service." }, 400);

    if (action === "connect") {
      const p = provider as Prov;
      const t = await P[p].exchange(String(code || ""));
      const row = { user_id: uid, provider: p, ...t, last_sync: null };
      const { error } = await admin.from("connections").upsert(row);
      if (error) throw error;
      const since = new Date(Date.now() - 60 * 86400000);
      const found = await P[p].rides(row as Conn, since);
      await admin.from("connections").update({ last_sync: new Date().toISOString() }).eq("user_id", uid).eq("provider", p);
      return json(await saveRides(uid, found, { [p]: { on: true, at: new Date().toISOString() } }));
    }

    if (action === "disconnect") {
      await admin.from("connections").delete().eq("user_id", uid).eq("provider", provider);
      return json(await saveRides(uid, [], { [provider]: { on: false } }));
    }

    if (action === "sync") {
      const { data: conns } = await admin.from("connections").select("*").eq("user_id", uid);
      const found: Ride[] = [];
      const patch: Record<string, unknown> = {};
      const errors: string[] = [];
      for (const c of (conns ?? []) as Conn[]) {
        const since = c.last_sync ? new Date(new Date(c.last_sync).getTime() - 3 * 86400000) : new Date(Date.now() - 60 * 86400000);
        try {
          found.push(...await P[c.provider as Prov].rides(c, since));
          const at = new Date().toISOString();
          await admin.from("connections").update({ last_sync: at }).eq("user_id", uid).eq("provider", c.provider);
          patch[c.provider] = { on: true, at };
        } catch (e) {
          errors.push(`${c.provider}: ${(e as Error).message}`);
          patch[c.provider] = { on: true, err: (e as Error).message };
        }
      }
      return json({ ...(await saveRides(uid, found, patch)), errors });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
