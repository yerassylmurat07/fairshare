import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "./db.js";
import { authGuard } from "./auth.js";
import { uid, param } from "./projects.js";
import { camel, HttpError } from "./security.js";
import { parseIcs, validTimeZone } from "./ical.js";
import type { CalendarItem, CalendarFeed } from "../shared/types.js";

const kind = z.enum(["class", "todo", "event"]);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const item = z
  .object({
    kind,
    title: z.string().trim().min(1).max(200),
    location: z.string().trim().max(200).default(""),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    allDay: z.boolean().default(false),
    weekly: z.boolean().default(false),
    until: day.nullable().default(null),
    done: z.boolean().default(false),
  })
  .refine((v) => new Date(v.endsAt) > new Date(v.startsAt), {
    message: "endsAt",
    path: ["endsAt"],
  });

// Only well-known calendar hosts may be fetched by the server, so a pasted
// link cannot be used to reach internal addresses.
const FEED_HOSTS = [
  "calendar.google.com",
  "outlook.office365.com",
  "outlook.live.com",
  "outlook.office.com",
];
export function allowedFeed(raw: string) {
  let url: URL;
  try {
    url = new URL(raw.replace(/^webcal:/i, "https:"));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    return null;
  const host = url.hostname.toLowerCase();
  const ok =
    FEED_HOSTS.includes(host) || /^p\d+-caldav\.icloud\.com$/.test(host);
  return ok ? url : null;
}

const OVERLAP = `((NOT c.weekly AND c.starts_at < $3 AND c.ends_at > $2)
   OR (c.weekly AND c.starts_at < $3 AND (c.until IS NULL OR c.until >= ($2::timestamptz)::date - 1)))`;

export async function calendarRoutes(app: FastifyInstance, db: Database) {
  const guard = authGuard(db);

  app.get("/api/calendar", { preHandler: guard }, async (req) => {
    const q = z
      .object({
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
      })
      .parse(req.query);
    const span = new Date(q.to).getTime() - new Date(q.from).getTime();
    if (span <= 0 || span > 45 * 86_400_000)
      throw new HttpError(400, "Ask for at most 45 days at a time.");
    const me = uid(req);
    const own = await db.query(
      `SELECT c.* FROM calendar_items c WHERE c.user_id=$1 AND ${OVERLAP} ORDER BY c.starts_at`,
      [me, q.from, q.to],
    );
    // Teammates' entries are shown only as busy time, never their titles.
    const team = await db.query(
      `SELECT c.id,c.user_id,c.starts_at,c.ends_at,c.all_day,c.weekly,c.until,u.name,u.initials,u.color
       FROM calendar_items c JOIN users u ON u.id=c.user_id
       WHERE c.user_id<>$1 AND c.kind<>'todo' AND c.user_id IN (
         SELECT m2.user_id FROM memberships m1 JOIN memberships m2 ON m2.team_id=m1.team_id WHERE m1.user_id=$1
       ) AND ${OVERLAP} ORDER BY c.starts_at LIMIT 2000`,
      [me, q.from, q.to],
    );
    const due = await db.query(
      `SELECT ms.id,ms.title,ms.due_date,p.name AS project_name,p.id AS project_id
       FROM milestones ms JOIN projects p ON p.id=ms.project_id
       JOIN memberships m ON m.team_id=p.team_id AND m.user_id=$1
       WHERE ms.due_date BETWEEN ($2::timestamptz)::date - 1 AND ($3::timestamptz)::date + 1`,
      [me, q.from, q.to],
    );
    const feed: CalendarFeed = {
      items: own.rows.map(row),
      busy: team.rows.map((r) => ({
        id: String(r.id),
        user: {
          id: String(r.user_id),
          name: String(r.name),
          initials: String(r.initials),
          color: String(r.color),
        },
        startsAt: iso(r.starts_at),
        endsAt: iso(r.ends_at),
        allDay: Boolean(r.all_day),
        weekly: Boolean(r.weekly),
        until: r.until ? dateOnly(r.until) : null,
      })),
      deadlines: due.rows.map((r) => ({
        id: String(r.id),
        title: String(r.title),
        projectId: String(r.project_id),
        projectName: String(r.project_name),
        dueDate: dateOnly(r.due_date),
      })),
    };
    return feed;
  });

  app.post("/api/calendar", { preHandler: guard }, async (req) => {
    const v = item.parse(req.body);
    const { rows } = await db.query(
      `INSERT INTO calendar_items(id,user_id,kind,title,location,starts_at,ends_at,all_day,weekly,until,done)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        randomUUID(),
        uid(req),
        v.kind,
        v.title,
        v.location,
        v.startsAt,
        v.endsAt,
        v.allDay,
        v.weekly,
        v.until,
        v.done,
      ],
    );
    return row(rows[0]);
  });

  app.patch("/api/calendar/:id", { preHandler: guard }, async (req) => {
    const id = param(req);
    const { rows } = await db.query(
      "SELECT * FROM calendar_items WHERE id=$1 AND user_id=$2",
      [id, uid(req)],
    );
    if (!rows[0]) throw new HttpError(404, "Calendar entry not found.");
    const v = item.parse({ ...row(rows[0]), ...(req.body as object) });
    const updated = await db.query(
      `UPDATE calendar_items SET kind=$3,title=$4,location=$5,starts_at=$6,ends_at=$7,all_day=$8,weekly=$9,until=$10,done=$11
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [
        id,
        uid(req),
        v.kind,
        v.title,
        v.location,
        v.startsAt,
        v.endsAt,
        v.allDay,
        v.weekly,
        v.until,
        v.done,
      ],
    );
    return row(updated.rows[0]);
  });

  app.delete("/api/calendar/:id", { preHandler: guard }, async (req) => {
    const { rows } = await db.query(
      "DELETE FROM calendar_items WHERE id=$1 AND user_id=$2 RETURNING id",
      [param(req), uid(req)],
    );
    if (!rows[0]) throw new HttpError(404, "Calendar entry not found.");
    return { ok: true };
  });

  app.post(
    "/api/calendar/import",
    { preHandler: guard, bodyLimit: 3 * 1024 * 1024 },
    async (req) => {
      const v = z
        .object({
          ics: z.string().max(3_000_000).optional(),
          url: z.string().trim().max(2000).optional(),
          timeZone: z.string().max(64),
        })
        .refine((x) => !!x.ics !== !!x.url, { message: "ics or url" })
        .parse(req.body);
      if (!validTimeZone(v.timeZone))
        throw new HttpError(400, "Unknown time zone.");
      let text = v.ics || "";
      if (v.url) {
        const url = allowedFeed(v.url);
        if (!url)
          throw new HttpError(
            400,
            "Paste the secret iCal address from Google Calendar, Outlook or iCloud.",
          );
        text = await fetchFeed(url);
      }
      if (!text.includes("BEGIN:VCALENDAR"))
        throw new HttpError(400, "This is not an iCalendar (.ics) file.");
      const events = parseIcs(text, v.timeZone);
      const recent = Date.now() - 60 * 86_400_000;
      const kept = events.filter(
        (e) =>
          e.endsAt.getTime() > recent ||
          (e.weekly && (!e.until || new Date(e.until).getTime() > recent)),
      );
      const source = v.url
        ? new URL(v.url.replace(/^webcal:/i, "https:")).hostname
        : "file";
      await db.transaction(async (tx) => {
        for (const e of kept)
          await tx.query(
            `INSERT INTO calendar_items(id,user_id,kind,title,location,starts_at,ends_at,all_day,weekly,until,source,external_id)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (user_id,external_id) WHERE external_id IS NOT NULL DO UPDATE SET
               title=EXCLUDED.title,location=EXCLUDED.location,starts_at=EXCLUDED.starts_at,ends_at=EXCLUDED.ends_at,
               all_day=EXCLUDED.all_day,weekly=EXCLUDED.weekly,until=EXCLUDED.until`,
            [
              randomUUID(),
              uid(req),
              e.weekly ? "class" : "event",
              e.title,
              e.location,
              e.startsAt.toISOString(),
              e.endsAt.toISOString(),
              e.allDay,
              e.weekly,
              e.until,
              source,
              e.externalId,
            ],
          );
      });
      return { imported: kept.length, skipped: events.length - kept.length };
    },
  );
}

async function fetchFeed(url: URL) {
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { accept: "text/calendar" },
    });
  } catch {
    throw new HttpError(502, "Could not reach that calendar link.");
  }
  if (!res.ok)
    throw new HttpError(
      400,
      "The calendar link did not work. Check that it is the secret iCal address.",
    );
  const size = Number(res.headers.get("content-length") || 0);
  if (size > 3_000_000) throw new HttpError(413, "That calendar is too large.");
  const text = await res.text();
  if (text.length > 3_000_000)
    throw new HttpError(413, "That calendar is too large.");
  return text;
}

function iso(v: unknown) {
  return v instanceof Date
    ? v.toISOString()
    : new Date(String(v)).toISOString();
}
function dateOnly(v: unknown) {
  // Same convention as milestones elsewhere: date columns arrive as UTC midnight.
  return (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
}
function row(r: Record<string, unknown>): CalendarItem {
  const c = camel<Record<string, unknown>>(r);
  return {
    id: String(c.id),
    kind: c.kind as CalendarItem["kind"],
    title: String(c.title),
    location: String(c.location || ""),
    startsAt: iso(c.startsAt),
    endsAt: iso(c.endsAt),
    allDay: Boolean(c.allDay),
    weekly: Boolean(c.weekly),
    until: c.until ? dateOnly(c.until) : null,
    done: Boolean(c.done),
    source: String(c.source),
  };
}
