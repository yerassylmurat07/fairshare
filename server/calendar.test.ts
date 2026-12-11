import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { createDatabase } from "./db.js";
import { parseIcs } from "./ical.js";
import { allowedFeed } from "./calendar.js";
import type { CalendarFeed, ProjectState } from "../shared/types.js";

const ICS = `BEGIN:VCALENDAR
VERSION:2.0
X-WR-TIMEZONE:Asia/Seoul
BEGIN:VEVENT
UID:algo-1
SUMMARY:Algorithms\\, lecture
LOCATION:Hi-Tech 301
DTSTART;TZID=Asia/Seoul:20261207T090000
DTEND;TZID=Asia/Seoul:20261207T103000
RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261220T000000Z
BEGIN:VALARM
SUMMARY:ignore me
END:VALARM
END:VEVENT
BEGIN:VEVENT
UID:holiday
SUMMARY:Holiday
DTSTART;VALUE=DATE:20261225
END:VEVENT
BEGIN:VEVENT
UID:call
SUMMARY:Team call
DTSTART:20261209T050000Z
DURATION:PT45M
END:VEVENT
BEGIN:VEVENT
UID:gone
SUMMARY:Cancelled
STATUS:CANCELLED
DTSTART:20261209T050000Z
END:VEVENT
END:VCALENDAR`;

test("iCalendar import reads zones, weekly days, all-day and durations", () => {
  const ev = parseIcs(ICS, "UTC");
  assert.equal(ev.length, 4);
  const mon = ev.find((e) => e.externalId === "algo-1#MO")!;
  const wed = ev.find((e) => e.externalId === "algo-1#WE")!;
  assert.equal(mon.title, "Algorithms, lecture");
  assert.equal(mon.startsAt.toISOString(), "2026-12-07T00:00:00.000Z");
  assert.equal(mon.endsAt.toISOString(), "2026-12-07T01:30:00.000Z");
  assert.equal(wed.startsAt.toISOString(), "2026-12-09T00:00:00.000Z");
  assert.equal(mon.until, "2026-12-20");
  const holiday = ev.find((e) => e.externalId === "holiday")!;
  assert.equal(holiday.allDay, true);
  const call = ev.find((e) => e.externalId === "call")!;
  assert.equal(call.endsAt.getTime() - call.startsAt.getTime(), 45 * 60_000);
});

test("only known calendar hosts may be fetched", () => {
  assert.ok(
    allowedFeed("https://calendar.google.com/calendar/ical/x/basic.ics"),
  );
  assert.ok(allowedFeed("webcal://p42-caldav.icloud.com/published/2/abc"));
  for (const bad of [
    "http://calendar.google.com/x.ics",
    "https://localhost/x.ics",
    "https://169.254.169.254/latest",
    "https://calendar.google.com.evil.test/x",
    "https://user:pw@calendar.google.com/x",
    "https://calendar.google.com:8443/x",
    "file:///etc/passwd",
  ])
    assert.equal(allowedFeed(bad), null, bad);
});

test("calendar entries are private, teammates see busy time only, board order is shared", async () => {
  const db = await createDatabase("memory://");
  const app = await createApp(db, { demo: true });
  const req = (
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    cookie?: string,
    payload?: Record<string, unknown>,
  ) => app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const login = async (email: string) => {
    const r = await req("POST", "/api/auth/login", undefined, {
      email,
      password: "FairShare-demo-2026!",
    });
    assert.equal(r.statusCode, 200, r.body);
    return String(r.headers["set-cookie"]).split(";")[0];
  };
  try {
    const a = String(
      (await req("POST", "/api/auth/demo")).headers["set-cookie"],
    ).split(";")[0];
    const w = (await req("GET", "/api/workspace", a)).json();
    const project = w.projects.find(
      (p: { course: string }) => p.course === "ISE4133",
    );
    const s: ProjectState = (
      await req("GET", `/api/projects/${project.id}/state`, a)
    ).json();
    const mate = s.members.find((m) => m.id !== w.user.id)!;
    const b = await login(
      (
        await db.query<{ email: string }>(
          "SELECT email FROM users WHERE id=$1",
          [mate.id],
        )
      ).rows[0].email,
    );

    const created = await req("POST", "/api/calendar", a, {
      kind: "class",
      title: "Secret seminar",
      startsAt: "2026-12-07T00:00:00.000Z",
      endsAt: "2026-12-07T01:30:00.000Z",
      weekly: true,
    });
    assert.equal(created.statusCode, 200, created.body);
    const id = created.json().id;
    const bad = await req("POST", "/api/calendar", a, {
      kind: "todo",
      title: "Backwards",
      startsAt: "2026-12-07T02:00:00.000Z",
      endsAt: "2026-12-07T01:00:00.000Z",
    });
    assert.equal(bad.statusCode, 400);

    const range = "from=2026-12-14T00:00:00.000Z&to=2026-12-21T00:00:00.000Z";
    const mine: CalendarFeed = (
      await req("GET", `/api/calendar?${range}`, a)
    ).json();
    assert.equal(
      mine.items.filter((x) => x.id === id).length,
      1,
      "weekly class repeats into a later week",
    );
    const theirs: CalendarFeed = (
      await req("GET", `/api/calendar?${range}`, b)
    ).json();
    assert.equal(
      theirs.items.some((x) => x.id === id),
      false,
    );
    assert.equal(theirs.busy.filter((x) => x.id === id).length, 1);
    assert.equal(
      theirs.busy.some((x) => x.user.id === mate.id),
      false,
      "your own entries are not listed as someone else's busy time",
    );
    assert.equal(JSON.stringify(theirs.busy).includes("Secret"), false);

    assert.equal(
      (await req("PATCH", `/api/calendar/${id}`, b, { title: "x" })).statusCode,
      404,
    );
    assert.equal(
      (await req("DELETE", `/api/calendar/${id}`, b)).statusCode,
      404,
    );
    const done = await req("PATCH", `/api/calendar/${id}`, a, { done: true });
    assert.equal(done.json().done, true);

    const imp = await req("POST", "/api/calendar/import", a, {
      ics: ICS,
      timeZone: "Asia/Seoul",
    });
    assert.equal(imp.statusCode, 200, imp.body);
    const again = await req("POST", "/api/calendar/import", a, {
      ics: ICS,
      timeZone: "Asia/Seoul",
    });
    assert.equal(again.json().imported, imp.json().imported);
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM calendar_items WHERE source='file'",
    );
    assert.equal(
      count.rows[0].n,
      imp.json().imported,
      "re-import updates, never duplicates",
    );
    const notCal = await req("POST", "/api/calendar/import", a, {
      ics: "hello",
      timeZone: "UTC",
    });
    assert.equal(notCal.statusCode, 400);
    const ssrf = await req("POST", "/api/calendar/import", a, {
      url: "https://127.0.0.1/x.ics",
      timeZone: "UTC",
    });
    assert.equal(ssrf.statusCode, 400);

    const ids = s.tasks.map((t) => t.id).reverse();
    const order = await req(
      "PUT",
      `/api/projects/${project.id}/tasks/order`,
      b,
      {
        milestoneId: s.milestone.id,
        ids,
      },
    );
    assert.equal(order.statusCode, 200, order.body);
    const after: ProjectState = (
      await req("GET", `/api/projects/${project.id}/state`, a)
    ).json();
    assert.deepEqual(
      after.tasks.map((t) => t.id),
      ids,
    );
    assert.deepEqual(
      after.tasks.map((t) => t.version),
      [...s.tasks].reverse().map((t) => t.version),
      "reordering does not bump versions",
    );
    const foreign = await req(
      "PUT",
      `/api/projects/${project.id}/tasks/order`,
      a,
      {
        milestoneId: s.milestone.id,
        ids: [crypto.randomUUID()],
      },
    );
    assert.equal(foreign.statusCode, 400);
  } finally {
    await app.close();
    await db.close();
  }
});

test("a task can be created from its title alone and still gets split fairly", async () => {
  const db = await createDatabase("memory://");
  const app = await createApp(db, { demo: true });
  try {
    const cookie = String(
      (await app.inject({ method: "POST", url: "/api/auth/demo" })).headers[
        "set-cookie"
      ],
    ).split(";")[0];
    const get = (url: string) =>
      app.inject({ method: "GET", url, headers: { cookie } });
    const w = (await get("/api/workspace")).json();
    const project = w.projects.find(
      (p: { course: string }) => p.course === "ISE4133",
    );
    const s: ProjectState = (
      await get(`/api/projects/${project.id}/state`)
    ).json();
    const created = await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/tasks`,
      headers: { cookie },
      payload: {
        title: "Write unit tests for login",
        milestoneId: s.milestone.id,
      },
    });
    assert.equal(created.statusCode, 200, created.body);
    const after: ProjectState = (
      await get(`/api/projects/${project.id}/state`)
    ).json();
    const t = after.tasks.find((x) => x.id === created.json().id)!;
    assert.equal(t.skill, "Testing", "skill guessed from the title");
    assert.equal(t.estimate, 2, "default rough estimate");
    assert.equal(t.goal, "");
    const plan = await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/allocations`,
      headers: { cookie },
      payload: { milestoneId: s.milestone.id },
    });
    assert.equal(plan.statusCode, 200, plan.body);
    assert.ok(
      JSON.stringify(plan.json()).includes(t.id),
      "the quick task is part of the suggested split",
    );
  } finally {
    await app.close();
    await db.close();
  }
});
