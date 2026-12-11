import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  CalendarFeed,
  CalendarItem,
  CalendarKind,
} from "../../shared/types";
import { Button, ErrorBox, Modal } from "../components/ui";
import { api, message } from "../lib/api";

const HOUR = 48; // px per hour in the week grid
// Where your entry overlaps a teammate's busy time, it moves aside so the name stays visible.
const TEAM_AREA = 0.4;
const DAY_MS = 86_400_000;
const KIND_LABEL: Record<CalendarKind, string> = {
  class: "Class",
  todo: "To-do",
  event: "Event",
};

type Placed = {
  key: string;
  start: Date;
  end: Date;
  lane: number;
  lanes: number;
  item?: CalendarItem;
  busy?: CalendarFeed["busy"][number];
};

function startOfWeek(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - x.getDay());
  return x;
}
const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtTime = (d: Date) =>
  d
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    .replace(":00", "")
    .replace(" ", "")
    .toLowerCase();

/** Every occurrence of an entry that falls on the given day. */
function onDay(
  e: {
    startsAt: string;
    endsAt: string;
    weekly: boolean;
    until: string | null;
  },
  day: Date,
) {
  const s = new Date(e.startsAt),
    end = new Date(e.endsAt);
  if (!e.weekly)
    return s < addDays(day, 1) && end > day && sameDay(s, day)
      ? [{ start: s, end }]
      : [];
  if (day.getDay() !== s.getDay() || day < startOfDay(s)) return [];
  if (e.until && localDate(day) > e.until) return [];
  const start = new Date(day);
  start.setHours(s.getHours(), s.getMinutes(), 0, 0);
  return [
    { start, end: new Date(start.getTime() + (end.getTime() - s.getTime())) },
  ];
}
const startOfDay = (d: Date) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Side-by-side lanes for overlapping blocks, like a paper diary. */
function lay(blocks: Omit<Placed, "lane" | "lanes">[]): Placed[] {
  const sorted = [...blocks].sort((a, b) => +a.start - +b.start);
  const out: Placed[] = [];
  let group: Placed[] = [];
  let groupEnd = 0;
  const flush = () => {
    const lanes = Math.max(1, ...group.map((g) => g.lane + 1));
    group.forEach((g) => (g.lanes = lanes));
    out.push(...group);
    group = [];
  };
  for (const b of sorted) {
    if (group.length && +b.start >= groupEnd) flush();
    const used = new Set(
      group.filter((g) => +g.end > +b.start).map((g) => g.lane),
    );
    let lane = 0;
    while (used.has(lane)) lane++;
    group.push({ ...b, lane, lanes: 1 });
    groupEnd = Math.max(groupEnd, +b.end);
  }
  flush();
  return out;
}

export function CalendarView({
  createSignal,
  onNotice,
}: {
  createSignal: number;
  onNotice: (text: string) => void;
}) {
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [feed, setFeed] = useState<CalendarFeed | null>(null);
  const [error, setError] = useState("");
  const [team, setTeam] = useState(true);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Partial<CalendarItem> | null>(null);
  const [importing, setImporting] = useState(false);
  const [now, setNow] = useState(new Date());
  const grid = useRef<HTMLDivElement>(null);
  // A day picked from the week header, shown on its own; null shows the week.
  const [focus, setFocus] = useState<Date | null>(null);
  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(week, i)),
    [week],
  );
  const days = useMemo(() => (focus ? [focus] : weekDays), [focus, weekDays]);
  function openDay(d: Date | null) {
    setFocus(d);
    if (d) setWeek(startOfWeek(d));
  }
  function step(dir: 1 | -1) {
    if (focus) openDay(addDays(focus, dir));
    else setWeek(addDays(week, 7 * dir));
  }

  async function load() {
    try {
      const from = week.toISOString(),
        to = addDays(week, 7).toISOString();
      setFeed(await api<CalendarFeed>(`/calendar?from=${from}&to=${to}`));
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }
  useEffect(() => {
    void load();
  }, [week]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (grid.current) grid.current.scrollTop = HOUR * 7.5;
  }, [feed === null]);
  useEffect(() => {
    if (createSignal) newAt(new Date(Math.ceil(Date.now() / 1.8e6) * 1.8e6));
  }, [createSignal]);

  function newAt(start: Date, allDay = false) {
    setEditing({
      kind: "class",
      title: "",
      location: "",
      startsAt: start.toISOString(),
      endsAt: new Date(
        start.getTime() + (allDay ? DAY_MS : 3.6e6),
      ).toISOString(),
      allDay,
      weekly: false,
      until: null,
    });
  }

  async function toggleDone(item: CalendarItem) {
    try {
      await api(`/calendar/${item.id}`, {
        method: "PATCH",
        body: { done: !item.done },
      });
      await load();
    } catch (e) {
      setError(message(e));
    }
  }

  const month = (() => {
    if (focus)
      return focus.toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
      });
    const a = weekDays[0],
      b = weekDays[6];
    const f = (d: Date, y: boolean) =>
      d.toLocaleDateString("en-US", {
        month: "long",
        ...(y ? { year: "numeric" } : {}),
      });
    return a.getMonth() === b.getMonth()
      ? f(a, true)
      : `${a.toLocaleDateString("en-US", { month: "short" })} – ${b.toLocaleDateString("en-US", { month: "short", year: "numeric" })}`;
  })();

  // Teammates who have something this week, in a fixed order so each keeps its column.
  const people = useMemo(() => {
    const map = new Map<string, CalendarFeed["busy"][number]["user"]>();
    for (const b of feed?.busy || []) map.set(b.user.id, b.user);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [feed]);

  // Longest gaps (9 am–9 pm) when you and every shown teammate are free.
  const free = useMemo(() => {
    if (!team || !feed) return [];
    const slots: { start: Date; end: Date }[] = [];
    for (const d of days) {
      if (d < startOfDay(now)) continue;
      const taken = [
        ...feed.items.filter((x) => !x.allDay && x.kind !== "todo"),
        ...feed.busy.filter((x) => !x.allDay && !hidden.has(x.user.id)),
      ]
        .flatMap((x) => onDay(x, d))
        .map((o) => [minutes(o.start), minutes(o.start) + dur(o)] as const)
        .sort((a, b) => a[0] - b[0]);
      let cursor = 9 * 60;
      if (sameDay(d, now))
        cursor = Math.max(cursor, Math.ceil(minutes(now) / 30) * 30);
      const gaps: [number, number][] = [];
      for (const [a, b] of [...taken, [21 * 60, 21 * 60] as const]) {
        if (a > cursor) gaps.push([cursor, Math.min(a, 21 * 60)]);
        cursor = Math.max(cursor, b);
      }
      for (const [a, b] of gaps)
        if (b - a >= 60) {
          const start = new Date(d);
          start.setMinutes(a);
          const end = new Date(d);
          end.setMinutes(b);
          slots.push({ start, end });
        }
    }
    return slots
      .sort((a, b) => +b.end - +b.start - (+a.end - +a.start))
      .slice(0, 3)
      .sort((a, b) => +a.start - +b.start);
  }, [team, feed, hidden, days, now]);

  return (
    <div
      className={"calendar" + (focus ? " day-view" : "")}
      style={{ "--days": days.length } as React.CSSProperties}
    >
      <div className="cal-toolbar">
        <button
          className="pill-outline"
          onClick={() =>
            focus
              ? openDay(startOfDay(new Date()))
              : setWeek(startOfWeek(new Date()))
          }
        >
          Today
        </button>
        <button
          className="icon-button round"
          aria-label={focus ? "Previous day" : "Previous week"}
          onClick={() => step(-1)}
        >
          <Chevron dir={-1} />
        </button>
        <button
          className="icon-button round"
          aria-label={focus ? "Next day" : "Next week"}
          onClick={() => step(1)}
        >
          <Chevron dir={1} />
        </button>
        <h1>{month}</h1>
        {focus && (
          <button className="pill-outline" onClick={() => openDay(null)}>
            Back to week
          </button>
        )}
        <button
          className={"pill-outline" + (team ? " on" : "")}
          aria-pressed={team}
          onClick={() => setTeam(!team)}
        >
          {team ? "Hide team" : "Show when the team is busy"}
        </button>
        <button className="pill-outline" onClick={() => setImporting(true)}>
          Import
        </button>
      </div>
      <ErrorBox error={error} />
      {team && (
        <div className="cal-team">
          <span className="cal-team-label">Busy:</span>
          {people.length === 0 && (
            <span className="muted">
              Nobody on your teams has anything this week.
            </span>
          )}
          {people.map((p) => {
            const off = hidden.has(p.id);
            return (
              <button
                key={p.id}
                className={"cal-person" + (off ? " off" : "")}
                aria-pressed={!off}
                title={off ? `Show ${p.name}` : `Hide ${p.name}`}
                style={{ "--person": p.color } as React.CSSProperties}
                onClick={() =>
                  setHidden((h) => {
                    const n = new Set(h);
                    if (n.has(p.id)) n.delete(p.id);
                    else n.add(p.id);
                    return n;
                  })
                }
              >
                <span className="cal-swatch" />
                {p.name.split(" ")[0]}
              </button>
            );
          })}
          {free.length > 0 && (
            <span className="cal-free">
              <span className="cal-team-label">Everyone free:</span>
              {free.map((f) => (
                <button
                  key={+f.start}
                  className="cal-free-slot"
                  title="Plan a team meeting at this time"
                  onClick={() =>
                    setEditing({
                      kind: "event",
                      title: "Team meeting",
                      location: "",
                      startsAt: f.start.toISOString(),
                      endsAt: new Date(
                        f.start.getTime() + Math.min(3.6e6, +f.end - +f.start),
                      ).toISOString(),
                      allDay: false,
                      weekly: false,
                      until: null,
                    })
                  }
                >
                  {f.start.toLocaleDateString("en-US", { weekday: "short" })}{" "}
                  {fmtTime(f.start)}–{fmtTime(f.end)}
                </button>
              ))}
            </span>
          )}
        </div>
      )}

      <div className="cal-scroll">
        <div className="cal-head">
          <span className="cal-gutter" />
          {days.map((d) => (
            <button
              key={+d}
              className={
                "cal-day-head" +
                (sameDay(d, now) ? " today" : "") +
                (focus ? " focused" : "")
              }
              title={focus ? "Back to the week" : "Open this day"}
              onClick={() => openDay(focus ? null : d)}
            >
              <small>
                {d.toLocaleDateString("en-US", { weekday: "short" })}
              </small>
              <span>{d.getDate()}</span>
            </button>
          ))}
        </div>
        <div className="cal-allday">
          <span className="cal-gutter" />
          {days.map((d) => (
            <div
              key={+d}
              className="cal-allday-cell"
              onDoubleClick={() => newAt(d, true)}
            >
              {feed?.deadlines
                .filter((x) => x.dueDate === localDate(d))
                .map((x) => (
                  <span key={x.id} className="cal-chip deadline">
                    Due: {x.title}
                  </span>
                ))}
              {feed?.items
                .filter((x) => x.allDay && onDay(x, d).length)
                .map((x) => (
                  <button
                    key={x.id}
                    className={"cal-chip " + x.kind}
                    onClick={() => setEditing(x)}
                  >
                    {x.title}
                  </button>
                ))}
            </div>
          ))}
        </div>

        <div className="cal-body" ref={grid}>
          <div className="cal-hours">
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} style={{ top: h * HOUR }}>
                {h === 0
                  ? ""
                  : new Date(2000, 0, 1, h).toLocaleTimeString("en-US", {
                      hour: "numeric",
                    })}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const mine = lay(
              (feed?.items || [])
                .filter((x) => !x.allDay)
                .flatMap((x) =>
                  onDay(x, d).map((o) => ({
                    key: x.id + +o.start,
                    ...o,
                    item: x,
                  })),
                ),
            );
            const busy = lay(
              team
                ? (feed?.busy || [])
                    .filter((x) => !x.allDay && !hidden.has(x.user.id))
                    .flatMap((x) =>
                      onDay(x, d).map((o) => ({
                        key: x.id + +o.start,
                        ...o,
                        busy: x,
                      })),
                    )
                : [],
            );
            const crowded = (p: { start: Date; end: Date }) =>
              busy.some((b) => +b.start < +p.end && +b.end > +p.start);
            return (
              <div
                key={+d}
                className="cal-col"
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const y = e.nativeEvent.offsetY;
                  const half = Math.floor(y / (HOUR / 2));
                  const s = new Date(d);
                  s.setMinutes(half * 30);
                  newAt(s);
                }}
              >
                {busy.map((b) => {
                  const u = b.busy!.user;
                  const h = dur(b) * (HOUR / 60);
                  return (
                    <div
                      key={b.key}
                      className="cal-busy"
                      title={`${u.name} is busy ${fmtTime(b.start)}–${fmtTime(b.end)}`}
                      style={
                        {
                          "--person": u.color,
                          top: minutes(b.start) * (HOUR / 60) + 1,
                          height: Math.max(16, h - 2),
                          left: `calc(${(b.lane / b.lanes) * 100}% + 1px)`,
                          width: `calc(${(1 / b.lanes) * 100}% - 2px)`,
                        } as React.CSSProperties
                      }
                    >
                      <strong>
                        {b.lanes > 1 ? u.initials : u.name.split(" ")[0]}
                      </strong>
                      {h >= 34 && (
                        <span>
                          {fmtTime(b.start)}–{fmtTime(b.end)}
                        </span>
                      )}
                    </div>
                  );
                })}
                {mine.map((p) => {
                  const it = p.item!;
                  const h = dur(p) * (HOUR / 60);
                  const mineArea = crowded(p) ? 1 - TEAM_AREA : 1;
                  return (
                    <button
                      key={p.key}
                      className={
                        "cal-event " + it.kind + (it.done ? " done" : "")
                      }
                      style={{
                        top: minutes(p.start) * (HOUR / 60) + 1,
                        height: Math.max(20, h - 2),
                        left: `calc(${(p.lane / p.lanes) * mineArea * 100}% + 1px)`,
                        width: `calc(${(1 / p.lanes) * mineArea * 100}% - 4px)`,
                      }}
                      onClick={() => setEditing(it)}
                    >
                      {it.kind === "todo" && (
                        <span
                          className="cal-tick"
                          role="checkbox"
                          aria-checked={it.done}
                          aria-label={`Mark "${it.title}" done`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void toggleDone(it);
                          }}
                        />
                      )}
                      <strong>{it.title}</strong>
                      {h >= 34 && (
                        <span>
                          {fmtTime(p.start)} – {fmtTime(p.end)}
                          {it.location ? `, ${it.location}` : ""}
                        </span>
                      )}
                    </button>
                  );
                })}
                {sameDay(d, now) && (
                  <div
                    className="cal-now"
                    style={{ top: minutes(now) * (HOUR / 60) }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {editing && (
        <EntryDialog
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            onNotice(text);
            void load();
          }}
        />
      )}
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={(text) => {
            setImporting(false);
            onNotice(text);
            void load();
          }}
        />
      )}
    </div>
  );
}

const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();
const dur = (p: { start: Date; end: Date }) =>
  Math.min(
    (+p.end - +p.start) / 60_000,
    24 * 60 - minutes(p.start), // clip at midnight
  );

function Chevron({ dir }: { dir: 1 | -1 }) {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d={dir > 0 ? "M6 3.5l4.5 4.5L6 12.5" : "M10 3.5L5.5 8l4.5 4.5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="square"
      />
    </svg>
  );
}

function EntryDialog({
  entry,
  onClose,
  onSaved,
}: {
  entry: Partial<CalendarItem>;
  onClose: () => void;
  onSaved: (text: string) => void;
}) {
  const s = new Date(entry.startsAt!),
    e = new Date(entry.endsAt!);
  const [kind, setKind] = useState<CalendarKind>(entry.kind || "class");
  const [allDay, setAllDay] = useState(!!entry.allDay);
  const [weekly, setWeekly] = useState(
    entry.id ? !!entry.weekly : (entry.kind || "class") === "class",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.currentTarget)) as Record<
      string,
      string
    >;
    const day = f.date.split("-").map(Number);
    const at = (t: string) => {
      const [h, m] = t.split(":").map(Number);
      return new Date(day[0], day[1] - 1, day[2], h, m);
    };
    let start = allDay ? new Date(day[0], day[1] - 1, day[2]) : at(f.start);
    let end = allDay ? addDays(start, 1) : at(f.end);
    if (end <= start) end = new Date(start.getTime() + 3.6e6);
    const body = {
      kind,
      title: f.title,
      location: f.location || "",
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      allDay,
      weekly,
      until: weekly && f.until ? f.until : null,
    };
    setBusy(true);
    try {
      await api(entry.id ? `/calendar/${entry.id}` : "/calendar", {
        method: entry.id ? "PATCH" : "POST",
        body,
      });
      onSaved(entry.id ? "Saved" : `${KIND_LABEL[kind]} added`);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/calendar/${entry.id}`, { method: "DELETE" });
      onSaved("Deleted");
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={entry.id ? "Edit" : "Add to calendar"} onClose={onClose}>
      <form onSubmit={submit} className="cal-form">
        <div className="segmented" role="radiogroup" aria-label="Type">
          {(Object.keys(KIND_LABEL) as CalendarKind[]).map((k) => (
            <button
              type="button"
              key={k}
              role="radio"
              aria-checked={kind === k}
              className={kind === k ? "active" : ""}
              onClick={() => {
                setKind(k);
                if (!entry.id) setWeekly(k === "class");
              }}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <label>
          Title
          <input
            id="cal-title"
            name="title"
            required
            maxLength={200}
            defaultValue={entry.title}
            placeholder={
              kind === "class"
                ? "Operating Systems"
                : kind === "todo"
                  ? "Read chapter 4"
                  : "Meet with the team"
            }
            autoFocus
          />
        </label>
        <div className="cal-row">
          <label>
            Date
            <input
              id="cal-date"
              type="date"
              name="date"
              required
              defaultValue={localDate(s)}
            />
          </label>
          {!allDay && (
            <>
              <label>
                From
                <input
                  id="cal-start"
                  type="time"
                  name="start"
                  required
                  defaultValue={localTime(s)}
                />
              </label>
              <label>
                To
                <input
                  id="cal-end"
                  type="time"
                  name="end"
                  required
                  defaultValue={localTime(e)}
                />
              </label>
            </>
          )}
        </div>
        <div className="cal-row checks">
          <label className="check">
            <input
              type="checkbox"
              checked={allDay}
              onChange={(x) => setAllDay(x.target.checked)}
            />
            All day
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={weekly}
              onChange={(x) => setWeekly(x.target.checked)}
            />
            Every week
          </label>
          {weekly && (
            <label className="inline">
              until
              <input
                id="cal-until"
                type="date"
                name="until"
                defaultValue={entry.until || ""}
              />
            </label>
          )}
        </div>
        <label>
          Room or place
          <input
            id="cal-location"
            name="location"
            maxLength={200}
            defaultValue={entry.location}
            placeholder="Optional"
          />
        </label>
        <ErrorBox error={error} />
        <div className="modal-actions">
          {entry.id ? (
            <Button
              type="button"
              variant="ghost"
              onClick={remove}
              disabled={busy}
            >
              Delete
            </Button>
          ) : (
            <span />
          )}
          <Button type="submit" busy={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function send(body: { url?: string; ics?: string }) {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ imported: number }>("/calendar/import", {
        method: "POST",
        body: { ...body, timeZone },
      });
      onDone(
        r.imported === 1
          ? "1 entry imported"
          : `${r.imported} entries imported`,
      );
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }

  return (
    <Modal title="Import a calendar" onClose={onClose}>
      <div className="cal-form">
        <p className="muted">
          Bring in your class timetable or your Google Calendar. Your teammates
          only see that you are busy, not what the entry is.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send({ url });
          }}
        >
          <label>
            Google Calendar link
            <input
              id="cal-feed-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
            />
          </label>
          <p className="hint">
            In Google Calendar open Settings, pick your calendar, and copy
            “Secret address in iCal format”. Outlook and iCloud links work too.
          </p>
          <Button type="submit" busy={busy} disabled={!url}>
            Import from link
          </Button>
        </form>
        <label className="file-drop">
          <input
            id="cal-file"
            type="file"
            accept=".ics,text/calendar"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > 3_000_000) {
                setError("That file is larger than 3 MB.");
                return;
              }
              void send({ ics: await file.text() });
            }}
          />
          Or choose an .ics file
          <small>
            Exported from Google Calendar, Outlook or your university portal
          </small>
        </label>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
