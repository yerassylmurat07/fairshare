// A small iCalendar (RFC 5545) reader: enough for Google Calendar, Outlook
// and university timetable exports. It understands single events, all-day
// events and weekly repeats; anything fancier is imported as its first
// occurrence.

export interface ImportedEvent {
  externalId: string;
  title: string;
  location: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
  weekly: boolean;
  until: string | null;
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function offsetMs(utcMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(
    n("year"),
    n("month") - 1,
    n("day"),
    n("hour"),
    n("minute"),
    n("second"),
  );
  return asUtc - utcMs;
}

/** Wall-clock time in a zone -> the real instant. */
export function zonedTime(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  timeZone: string,
) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let utc = guess - offsetMs(guess, timeZone);
  utc = guess - offsetMs(utc, timeZone);
  return new Date(utc);
}

function unescape(v: string) {
  return v
    .replace(/\\n/gi, " ")
    .replace(/\\([,;\\])/g, "$1")
    .trim();
}

interface Prop {
  params: Record<string, string>;
  value: string;
}

function parseDate(p: Prop, fallbackZone: string) {
  const v = p.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!m[4] || p.params.VALUE === "DATE")
    return { date: new Date(Date.UTC(y, mo - 1, d)), allDay: true };
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (m[7])
    return { date: new Date(Date.UTC(y, mo - 1, d, h, mi, s)), allDay: false };
  const zone =
    p.params.TZID && validTimeZone(p.params.TZID)
      ? p.params.TZID
      : fallbackZone;
  return { date: zonedTime(y, mo, d, h, mi, s, zone), allDay: false };
}

function durationMs(v: string) {
  const m =
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      v.trim(),
    );
  if (!m) return null;
  const [w, d, h, mi, s] = m.slice(1).map((x) => Number(x || 0));
  return (((w * 7 + d) * 24 + h) * 60 + mi) * 60_000 + s * 1000;
}

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

export function parseIcs(text: string, timeZone: string, limit = 2000) {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  const zone =
    lines
      .find((l) => l.startsWith("X-WR-TIMEZONE:"))
      ?.slice(14)
      .trim() || timeZone;
  const fallback = validTimeZone(zone) ? zone : timeZone;
  const out: ImportedEvent[] = [];
  let current: Record<string, Prop> | null = null;
  let depth = 0;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      depth = 0;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("BEGIN:")) depth++;
    else if (line.startsWith("END:") && line !== "END:VEVENT") depth--;
    else if (line === "END:VEVENT") {
      const ev = toEvent(current, fallback);
      if (ev) out.push(...ev);
      current = null;
      if (out.length >= limit) break;
      continue;
    }
    if (depth > 0) continue; // skip VALARM and friends
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const [name, ...rawParams] = line.slice(0, colon).split(";");
    const params: Record<string, string> = {};
    for (const p of rawParams) {
      const [k, v = ""] = p.split("=");
      params[k.toUpperCase()] = v.replace(/^"|"$/g, "");
    }
    const key = name.toUpperCase();
    if (!(key in current))
      current[key] = { params, value: line.slice(colon + 1) };
  }
  return out.slice(0, limit);
}

function toEvent(
  p: Record<string, Prop>,
  zone: string,
): ImportedEvent[] | null {
  if (!p.DTSTART || p["RECURRENCE-ID"]) return null;
  if (p.STATUS?.value.toUpperCase() === "CANCELLED") return null;
  const start = parseDate(p.DTSTART, zone);
  if (!start) return null;
  let end = p.DTEND ? parseDate(p.DTEND, zone)?.date : undefined;
  if (!end && p.DURATION) {
    const d = durationMs(p.DURATION.value);
    if (d) end = new Date(start.date.getTime() + d);
  }
  if (!end || end <= start.date)
    end = new Date(start.date.getTime() + (start.allDay ? DAY_MS : 3_600_000));
  const base = {
    externalId: (p.UID?.value || "").trim().slice(0, 300),
    title: unescape(p.SUMMARY?.value || "Busy").slice(0, 200) || "Busy",
    location: unescape(p.LOCATION?.value || "").slice(0, 200),
    allDay: start.allDay,
  };
  if (!base.externalId)
    base.externalId = `${base.title}@${start.date.toISOString()}`;

  const rule = Object.fromEntries(
    (p.RRULE?.value || "")
      .split(";")
      .filter(Boolean)
      .map((kv) => kv.split("=") as [string, string]),
  );
  const weekly =
    rule.FREQ === "WEEKLY" && (!rule.INTERVAL || rule.INTERVAL === "1");
  if (!weekly)
    return [
      {
        ...base,
        startsAt: start.date,
        endsAt: end,
        weekly: false,
        until: null,
      },
    ];

  let until: string | null = null;
  if (rule.UNTIL) {
    const u = /^(\d{4})(\d{2})(\d{2})/.exec(rule.UNTIL);
    if (u) until = `${u[1]}-${u[2]}-${u[3]}`;
  } else if (rule.COUNT) {
    const n = Math.max(1, Number(rule.COUNT) || 1);
    until = isoDate(new Date(start.date.getTime() + (n - 1) * 7 * DAY_MS));
  }
  const length = end.getTime() - start.date.getTime();
  const days = (rule.BYDAY || "")
    .split(",")
    .map((d) => d.replace(/^[+-]?\d+/, ""))
    .filter((d) => WEEKDAYS.includes(d));
  const tzid = p.DTSTART.params.TZID;
  const dayZone = p.DTSTART.value.endsWith("Z")
    ? "UTC"
    : tzid && validTimeZone(tzid)
      ? tzid
      : zone;
  const startDay = WEEKDAYS.indexOf(
    new Intl.DateTimeFormat("en-US", { timeZone: dayZone, weekday: "short" })
      .format(start.date)
      .slice(0, 2)
      .toUpperCase(),
  );
  if (days.length <= 1)
    return [
      { ...base, startsAt: start.date, endsAt: end, weekly: true, until },
    ];
  // "Mon and Wed" becomes one weekly item per weekday.
  return days.map((d) => {
    const shift = (WEEKDAYS.indexOf(d) - startDay + 7) % 7;
    const s = new Date(start.date.getTime() + shift * DAY_MS);
    return {
      ...base,
      externalId: `${base.externalId}#${d}`,
      startsAt: s,
      endsAt: new Date(s.getTime() + length),
      weekly: true,
      until,
    };
  });
}
