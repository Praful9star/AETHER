import { v4 as uuidv4 } from "uuid";
import { whispersDb } from "@/lib/supabase";
import { callerFrom } from "@/lib/user";
import { ipOf, limiter, tooMany } from "@/lib/ratelimit";

// This route accepts anonymous writes on purpose, so the throttle is the only
// thing standing between a script and an unbounded number of rows. Twenty a
// minute is far above what a person can produce — a thought takes longer than
// three seconds to have — and far below what makes filling the database worth
// anybody's time.
const isLimited = limiter({ max: 20, windowMs: 60_000 });

// Same 34-form taxonomy as app/api/whisper/route.ts. Duplicated rather than
// imported (matching that file's own convention) since this route needs it
// only as a validation whitelist, not for any generation logic.
const FORMS = [
  "spiral", "barred", "elliptical", "ring", "merger",
  "quasar", "supernova", "filament", "hourglass", "tidal",
  "irregular", "lenticular", "sphere", "nebula", "vortex",
  "polar_ring", "cartwheel", "starburst", "jellyfish", "shell",
  "accretion", "pulsar", "void", "magnetar", "einstein",
  "relic", "lorenz", "cymatics", "plasma", "protostar",
  "phyllotaxis", "mobius", "trefoil", "dendrite",
];
const HEX = /^#[0-9a-fA-F]{3,8}$/;
const DEFAULT_PALETTE = ["#050318", "#2d1b69", "#b892ff"];

export async function POST(req: Request) {
  if (isLimited(ipOf(req))) return tooMany();

  const db = whispersDb();
  if (!db) {
    return Response.json({ ok: false, reason: "no-supabase" });
  }

  try {
    const body = await req.json();
    // `user_id` is deliberately NOT read from the body. It used to be, which
    // was harmless only for as long as there were no accounts: with real
    // identities a caller could write rows into somebody else's sky by
    // posting their uuid. Identity comes from the signed token or not at all.
    const { thought, whisper, palette, form, energy, pos } = body;

    const caller = await callerFrom(req);

    const supabase = db.client;

    // This is an unauthenticated public endpoint — the normal caller is our
    // own UI sending well-formed AI-generated data, but nothing stops a
    // direct POST with arbitrary content. Everything that ends up rendered
    // elsewhere (the /w/[id] share page, the OG image generator) needs a
    // bound here, not trust in the caller.
    const validPalette = Array.isArray(palette) && palette.length === 3 && palette.every((c: unknown) => typeof c === "string" && HEX.test(c))
      ? palette
      : DEFAULT_PALETTE;
    const validForm = FORMS.includes(String(form)) ? String(form) : "spiral";
    const validEnergy = Number.isFinite(Number(energy)) ? Math.max(0, Math.min(1, Number(energy))) : 0.5;

    const { data, error } = await supabase
      .from("whispers")
      .insert({
        id: uuidv4(),
        // 'anon' keeps the pre-accounts behaviour for anyone not signed in:
        // the thought is still stored, and /api/stars will not serve it back
        // to anybody, since isRealUserId rejects the placeholder.
        user_id: caller?.userId ?? "anon",
        thought: String(thought ?? "").slice(0, 500),
        whisper: String(whisper ?? "").slice(0, 300),
        palette: validPalette,
        form: validForm,
        energy: validEnergy,
        pos: pos ?? null,
        // Private by default — a whisper is only reachable by its own
        // unguessable id (the /w/[id] share link), never via a public feed.
        public: false,
      })
      .select("id")
      .single();

    if (error) throw error;
    return Response.json({ ok: true, id: data.id });
  } catch (err) {
    return Response.json({ ok: false, reason: String(err) });
  }
}
