import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.js";
import { createDatabase } from "./db.js";
import type { ProjectState } from "../shared/types.js";

test("task threads: files, mentions, unread, reactions, edits, result", async () => {
  const db = await createDatabase("memory://");
  const app = await createApp(db, { demo: true });
  try {
    const login = async (email: string) =>
      String(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/login",
            payload: { email, password: "FairShare-demo-2026!" },
          })
        ).headers["set-cookie"],
      ).split(";")[0];
    const lead = String(
      (await app.inject({ method: "POST", url: "/api/auth/demo" })).headers[
        "set-cookie"
      ],
    ).split(";")[0];
    const sezim = await login("sezim@fairshare.demo");
    const call = (
      cookie: string,
      method: "GET" | "POST" | "PATCH" | "DELETE",
      url: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url,
        headers: { cookie },
        payload: payload as never,
      });
    const w = (await call(lead, "GET", "/api/workspace")).json();
    const project = w.projects.find(
      (p: { course: string }) => p.course === "ISE4133",
    );
    const state = async (c: string): Promise<ProjectState> =>
      (await call(c, "GET", `/api/projects/${project.id}/state`)).json();
    const s = await state(lead);
    const task = s.tasks.find(
      (t) =>
        t.assigneeId === s.members.find((m) => m.name.startsWith("Sezim"))!.id,
    )!;
    const base = `/api/projects/${project.id}/tasks/${task.id}`;

    // Upload a file, then send it with a message that mentions Sezim.
    const up = await app.inject({
      method: "POST",
      url: base + "/files",
      headers: {
        cookie: lead,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("план <x>.html"),
        "x-file-type": "text/html",
      },
      payload: Buffer.from("<script>alert(1)</script>"),
    });
    assert.equal(up.statusCode, 200, up.body);
    const fileId = up.json().id;
    const empty = await call(lead, "POST", base + "/messages", {});
    assert.equal(empty.statusCode, 400);
    const sent = await call(lead, "POST", base + "/messages", {
      body: "Draft attached, @Sezim please check",
      fileIds: [fileId],
    });
    assert.equal(sent.statusCode, 200, sent.body);
    const msg = sent.json().id;
    const again = await call(lead, "POST", base + "/messages", {
      body: "reuse",
      fileIds: [fileId],
    });
    assert.equal(again.statusCode, 400, "a file is attached once");

    // HTML is never served inline.
    const dl = await call(sezim, "GET", `${base}/files/${fileId}`);
    assert.equal(dl.statusCode, 200);
    assert.equal(dl.headers["content-type"], "application/octet-stream");
    assert.match(String(dl.headers["content-disposition"]), /^attachment;/);
    assert.equal(dl.body, "<script>alert(1)</script>");

    // Sezim sees it as unread and mentioned until she opens the thread.
    let t = (await state(sezim)).tasks.find((x) => x.id === task.id)!;
    assert.equal(t.messageCount, 1);
    assert.equal(t.fileCount, 1);
    assert.equal(t.unreadCount, 1);
    assert.equal(t.mentioned, true);
    const thread = (await call(sezim, "GET", base + "/discussion")).json();
    assert.equal(thread.comments[0].files[0].name, "план <x>.html");
    assert.equal(thread.comments[0].mine, false);
    t = (await state(sezim)).tasks.find((x) => x.id === task.id)!;
    assert.equal(t.unreadCount, 0);
    assert.equal(t.mentioned, false);
    const leadView = (await state(lead)).tasks.find((x) => x.id === task.id)!;
    assert.equal(leadView.unreadCount, 0, "own messages are never unread");

    // Reactions toggle.
    const react = (c: string, emoji: string) =>
      call(c, "POST", `${base}/messages/${msg}/reactions`, { emoji });
    assert.equal((await react(sezim, "💩")).statusCode, 400);
    assert.equal((await react(sezim, "👀")).json().on, true);
    assert.equal((await react(lead, "👀")).json().on, true);
    let r = (await call(sezim, "GET", base + "/discussion")).json().comments[0]
      .reactions;
    assert.deepEqual(
      r.map((x: { emoji: string; count: number; mine: boolean }) => [
        x.emoji,
        x.count,
        x.mine,
      ]),
      [["👀", 2, true]],
    );
    assert.equal((await react(sezim, "👀")).json().on, false);
    r = (await call(sezim, "GET", base + "/discussion")).json().comments[0]
      .reactions;
    assert.equal(r[0].count, 1);

    // Only the author edits; the coordinator may delete.
    assert.equal(
      (
        await call(sezim, "PATCH", `${base}/messages/${msg}`, {
          body: "hijack",
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await call(lead, "PATCH", `${base}/messages/${msg}`, {
          body: "Final draft attached",
        })
      ).statusCode,
      200,
    );

    // The assignee turns the message into the task's result.
    const res = await call(sezim, "POST", `${base}/messages/${msg}/result`);
    assert.equal(res.statusCode, 200, res.body);
    t = (await state(sezim)).tasks.find((x) => x.id === task.id)!;
    assert.match(t.evidence, /^Final draft attached\n/);
    assert.ok(t.evidence.includes(`/files/${fileId}`));
    assert.ok(t.firstEvidenceAt);

    // Sezim's own message can be deleted by the coordinator; its files go too.
    const up2 = await app.inject({
      method: "POST",
      url: base + "/files",
      headers: {
        cookie: sezim,
        "content-type": "application/octet-stream",
        "x-file-name": "a.txt",
      },
      payload: Buffer.from("hello"),
    });
    const hers = (
      await call(sezim, "POST", base + "/messages", {
        body: "",
        fileIds: [up2.json().id],
      })
    ).json().id;
    assert.equal(
      (await call(lead, "DELETE", `${base}/messages/${hers}`)).statusCode,
      200,
    );
    assert.equal(
      (await call(lead, "GET", `${base}/files/${up2.json().id}`)).statusCode,
      404,
    );
    const after = (await call(lead, "GET", base + "/discussion")).json();
    assert.ok(
      after.comments.find(
        (c: { id: string; deletedAt: string | null }) => c.id === hers,
      ).deletedAt,
    );

    // Outsiders get nothing.
    assert.equal(
      (await app.inject({ method: "GET", url: base + "/discussion" }))
        .statusCode,
      401,
    );
  } finally {
    await app.close();
    await db.close();
  }
});
