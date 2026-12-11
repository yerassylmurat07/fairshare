import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApp } from "./app.js";
import { createDatabase } from "./db.js";
import { headProbs, decide, predictSkill, CONFIDENT } from "./skill-model.js";
import type { ProjectState } from "../shared/types.js";

// Stored embeddings and scikit-learn's own predict_proba, written by
// research/ml/train_skill_model.py: no model download is needed here.
const parity = JSON.parse(
  readFileSync(new URL("../research/ml/parity.json", import.meta.url), "utf8"),
) as { title: string; v: number[]; probs: number[] }[];

test("the TypeScript classifier head reproduces scikit-learn", () => {
  assert.ok(parity.length >= 5);
  for (const row of parity) {
    const ours = Object.values(headProbs(row.v));
    const sum = ours.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, "probabilities sum to 1");
    ours.forEach((p, k) =>
      assert.ok(Math.abs(p - row.probs[k]) < 1e-4, `${row.title}: class ${k}`),
    );
  }
});

test("unsure model answers fall back to keyword rules, then to Any skill", () => {
  const sure = { Frontend: 0.9 } as Record<string, number>;
  assert.deepEqual(decide("whatever", sure as never), {
    skill: "Frontend",
    confidence: 0.9,
    source: "model",
  });
  const unsure = { Frontend: CONFIDENT - 0.1, Backend: 0.3 } as never;
  assert.equal(decide("Write unit tests", unsure).skill, "Testing");
  assert.equal(decide("Write unit tests", unsure).source, "rules");
  assert.equal(decide("Talk to the professor", unsure).skill, "Any skill");
  assert.equal(decide("Talk to the professor", null).source, "none");
});

test("without warm-up the server never loads the model and uses the rules", async () => {
  const g = await predictSkill("Write unit tests for login");
  assert.equal(g.source, "rules");
  assert.equal(g.skill, "Testing");
});

test("suggest endpoint needs a session; overriding the guess is recorded", async () => {
  const db = await createDatabase("memory://");
  const app = await createApp(db, { demo: true });
  try {
    const anon = await app.inject({
      method: "GET",
      url: "/api/skills/suggest?title=tests",
    });
    assert.equal(anon.statusCode, 401);
    const cookie = String(
      (await app.inject({ method: "POST", url: "/api/auth/demo" })).headers[
        "set-cookie"
      ],
    ).split(";")[0];
    const get = (url: string) =>
      app.inject({ method: "GET", url, headers: { cookie } });
    const s = (
      await get("/api/skills/suggest?title=Write%20unit%20tests")
    ).json();
    assert.equal(s.skill, "Testing");

    const w = (await get("/api/workspace")).json();
    const project = w.projects.find(
      (p: { course: string }) => p.course === "ISE4133",
    );
    const st: ProjectState = (
      await get(`/api/projects/${project.id}/state`)
    ).json();
    const post = (title: string, skill?: string) =>
      app.inject({
        method: "POST",
        url: `/api/projects/${project.id}/tasks`,
        headers: { cookie },
        payload: { title, skill, milestoneId: st.milestone.id },
      });
    assert.equal(
      (await post("Write unit tests for signup", "Frontend")).statusCode,
      200,
    );
    assert.equal(
      (await post("Write unit tests for logout", "Testing")).statusCode,
      200,
    );
    const rows = (
      await db.query<{ title: string; suggested: string; chosen: string }>(
        "SELECT title,suggested,chosen FROM skill_feedback",
      )
    ).rows;
    assert.deepEqual(rows, [
      {
        title: "Write unit tests for signup",
        suggested: "Testing",
        chosen: "Frontend",
      },
    ]);

    // A title-only task starts as "auto"; any teammate can confirm or change it.
    const quick = (await post("Run a bug bash before the demo")).json().id;
    const task = async () =>
      (
        (await get(`/api/projects/${project.id}/state`)).json() as ProjectState
      ).tasks.find((t) => t.id === quick)!;
    const before = await task();
    assert.equal(before.skillSource, "auto");
    assert.equal(before.skillCheckedBy, null);

    const suusar = String(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: {
            email: "suusar@fairshare.demo",
            password: "FairShare-demo-2026!",
          },
        })
      ).headers["set-cookie"],
    ).split(";")[0];
    const check = (skill: string, who = suusar) =>
      app.inject({
        method: "POST",
        url: `/api/projects/${project.id}/tasks/${quick}/skill`,
        headers: { cookie: who },
        payload: { skill },
      });
    assert.equal((await check("Nonsense")).statusCode, 400);
    const changed = await check("Documentation");
    assert.equal(changed.statusCode, 200, changed.body);
    const after = await task();
    assert.equal(after.skill, "Documentation");
    assert.equal(after.skillSource, "confirmed");
    assert.notEqual(after.skillCheckedBy, null);
    assert.equal(after.version, before.version + 1);
    const fb = (
      await db.query<{ chosen: string }>(
        "SELECT chosen FROM skill_feedback WHERE title=$1",
        ["Run a bug bash before the demo"],
      )
    ).rows;
    assert.deepEqual(fb, [{ chosen: "Documentation" }]);
    // Once a person has decided, re-checking adds no new training example.
    assert.equal((await check("Testing")).statusCode, 200);
    assert.equal(
      (
        await db.query("SELECT 1 FROM skill_feedback WHERE title=$1", [
          "Run a bug bash before the demo",
        ])
      ).rows.length,
      1,
    );
    const outsider = await app.inject({
      method: "POST",
      url: `/api/projects/${project.id}/tasks/${quick}/skill`,
      payload: { skill: "Testing" },
    });
    assert.equal(outsider.statusCode, 401);
  } finally {
    await app.close();
    await db.close();
  }
});
