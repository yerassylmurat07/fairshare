// A Slack-like thread inside every task: messages, files, reactions,
// @mentions, edits, the task's own history, and unread markers.
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database, Sql } from "./db.js";
import { authGuard } from "./auth.js";
import { uid, param, event } from "./projects.js";
import { access, lockTeam } from "./workspace.js";
import { HttpError, camel } from "./security.js";
import type { Task } from "../shared/types.js";

export const REACTIONS = ["👍", "✅", "👀", "🙏", "🎉"] as const;
export const MAX_FILE = 10 * 1024 * 1024;
const MAX_FILES_PER_TASK = 50;
// Only these are shown inline; everything else is a download, so an uploaded
// HTML or SVG file can never run as a page on our origin.
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

async function taskOf(tx: Sql, user: string, project: string, task: string) {
  const p = await access(tx, user, project);
  const { rows } = await tx.query(
    "SELECT * FROM tasks WHERE id=$1 AND project_id=$2",
    [task, project],
  );
  if (!rows[0]) throw new HttpError(404, "Task not found.");
  return { project: p, task: camel<Task>(rows[0]) };
}

/** Teammates named as @First or @Full Name in the message. */
async function mentioned(
  tx: Sql,
  teamId: string,
  author: string,
  body: string,
) {
  const { rows } = await tx.query<{ id: string; name: string }>(
    "SELECT u.id,u.name FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.team_id=$1 AND u.id<>$2",
    [teamId, author],
  );
  const text = body.toLowerCase();
  return rows
    .filter((u) => {
      const full = u.name.toLowerCase();
      const first = full.split(/\s+/)[0];
      return (
        text.includes("@" + full) ||
        new RegExp(
          `@${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`,
          "u",
        ).test(text)
      );
    })
    .map((u) => u.id);
}

async function setMentions(tx: Sql, comment: string, users: string[]) {
  await tx.query("DELETE FROM comment_mentions WHERE comment_id=$1", [comment]);
  for (const u of users)
    await tx.query(
      "INSERT INTO comment_mentions(comment_id,user_id) VALUES($1,$2)",
      [comment, u],
    );
}

function fileName(raw: unknown) {
  let name = "file";
  try {
    name = decodeURIComponent(String(raw || "file"));
  } catch {
    /* keep default */
  }
  name = name
    .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
    .trim()
    .slice(0, 200);
  return name || "file";
}

export async function discussionRoutes(app: FastifyInstance, db: Database) {
  const guard = authGuard(db);
  const ids = (req: { params: unknown }) => ({
    project: param(req as never),
    task: param(req as never, "taskId"),
  });

  app.get(
    "/api/projects/:id/tasks/:taskId/discussion",
    { preHandler: guard },
    async (req) => {
      const { project, task } = ids(req);
      const me = uid(req);
      const { project: p } = await taskOf(db, me, project, task);
      const comments = (
        await db.query(
          `SELECT c.id,c.author_id,c.body,c.created_at,c.edited_at,c.deleted_at,u.name,u.initials,u.color
           FROM comments c JOIN users u ON u.id=c.author_id WHERE c.task_id=$1 ORDER BY c.created_at,c.id`,
          [task],
        )
      ).rows.map((r) => camel<Record<string, unknown>>(r));
      const files = (
        await db.query(
          "SELECT id,comment_id,uploader_id,name,mime,size,created_at FROM attachments WHERE task_id=$1 ORDER BY created_at,id",
          [task],
        )
      ).rows.map((r) => camel<Record<string, unknown>>(r));
      const reactions = (
        await db.query<{ comment_id: string; emoji: string; user_id: string }>(
          "SELECT r.comment_id,r.emoji,r.user_id FROM comment_reactions r JOIN comments c ON c.id=r.comment_id WHERE c.task_id=$1",
          [task],
        )
      ).rows;
      const read = (
        await db.query<{ read_at: string }>(
          "SELECT read_at FROM task_reads WHERE task_id=$1 AND user_id=$2",
          [task, me],
        )
      ).rows[0]?.read_at;
      const history = (
        await db.query(
          `SELECT e.id,e.kind,e.details,e.created_at,u.name FROM events e JOIN users u ON u.id=e.actor_id
           WHERE e.project_id=$1 AND (e.details->>'id'=$2 OR e.details->>'taskId'=$2) AND e.kind<>'comment.added'
           ORDER BY e.created_at`,
          [project, task],
        )
      ).rows.map((r) => camel<Record<string, unknown>>(r));
      const members = (
        await db.query(
          "SELECT u.id,u.name,u.initials,u.color FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.team_id=$1 ORDER BY u.name",
          [p.teamId],
        )
      ).rows;
      await db.query(
        `INSERT INTO task_reads(task_id,user_id,read_at) VALUES($1,$2,now())
         ON CONFLICT (task_id,user_id) DO UPDATE SET read_at=now()`,
        [task, me],
      );
      const url = (f: Record<string, unknown>) =>
        `/api/projects/${project}/tasks/${task}/files/${f.id}`;
      return {
        comments: comments.map((c) => {
          const deleted = !!c.deletedAt;
          const mine = reactions.filter((r) => r.comment_id === c.id);
          return {
            ...c,
            body: deleted ? "" : c.body,
            mine: c.authorId === me,
            files: deleted
              ? []
              : files
                  .filter((f) => f.commentId === c.id)
                  .map((f) => ({
                    ...f,
                    url: url(f),
                    inline: INLINE.has(String(f.mime)),
                  })),
            reactions: REACTIONS.map((emoji) => {
              const by = mine
                .filter((r) => r.emoji === emoji)
                .map((r) => r.user_id);
              return { emoji, count: by.length, mine: by.includes(me), by };
            }).filter((r) => r.count > 0),
          };
        }),
        checklist: (
          await db.query(
            "SELECT * FROM checklist WHERE task_id=$1 ORDER BY created_at,id",
            [task],
          )
        ).rows.map(camel),
        history,
        members,
        lastReadAt: read || null,
        reactions: REACTIONS,
      };
    },
  );

  // Upload first, then attach to the message being sent (Slack does the same).
  await app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer", bodyLimit: MAX_FILE },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      "/api/projects/:id/tasks/:taskId/files",
      {
        preHandler: guard,
        bodyLimit: MAX_FILE,
        config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      },
      async (req) => {
        const { project, task } = ids(req);
        const data = req.body;
        if (!Buffer.isBuffer(data) || data.length === 0)
          throw new HttpError(
            400,
            "Send the file as application/octet-stream.",
          );
        const mime = z
          .string()
          .regex(/^[\w.+-]+\/[\w.+-]+$/)
          .catch("application/octet-stream")
          .parse(req.headers["x-file-type"]);
        return db.transaction(async (tx) => {
          await taskOf(tx, uid(req), project, task);
          const { rows } = await tx.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM attachments WHERE task_id=$1",
            [task],
          );
          if (rows[0].n >= MAX_FILES_PER_TASK)
            throw new HttpError(400, "This task already has 50 files.");
          const id = randomUUID();
          await tx.query(
            "INSERT INTO attachments(id,task_id,uploader_id,name,mime,size,data) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              id,
              task,
              uid(req),
              fileName(req.headers["x-file-name"]),
              mime,
              data.length,
              data,
            ],
          );
          return { id };
        });
      },
    );
  });

  app.get(
    "/api/projects/:id/tasks/:taskId/files/:fileId",
    { preHandler: guard },
    async (req, reply) => {
      const { project, task } = ids(req);
      const fileId = param(req, "fileId");
      await taskOf(db, uid(req), project, task);
      const { rows } = await db.query<{
        name: string;
        mime: string;
        data: Uint8Array;
      }>("SELECT name,mime,data FROM attachments WHERE id=$1 AND task_id=$2", [
        fileId,
        task,
      ]);
      if (!rows[0]) throw new HttpError(404, "File not found.");
      const f = rows[0];
      const inline = INLINE.has(f.mime);
      const ascii = f.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
      reply
        .header("Content-Type", inline ? f.mime : "application/octet-stream")
        .header(
          "Content-Disposition",
          `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        )
        .header("Cache-Control", "private, max-age=3600")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
      return reply.send(Buffer.from(f.data));
    },
  );

  const messageBody = z.string().trim().max(4000);
  app.post(
    "/api/projects/:id/tasks/:taskId/messages",
    { preHandler: guard },
    async (req) => {
      const { project, task } = ids(req);
      const data = z
        .object({
          body: messageBody.default(""),
          fileIds: z.array(z.string().uuid()).max(10).default([]),
        })
        .parse(req.body);
      if (!data.body && !data.fileIds.length)
        throw new HttpError(400, "Write a message or attach a file.");
      return db.transaction(async (tx) => {
        const me = uid(req);
        const p = await lockTeam(tx, me, project);
        await taskOf(tx, me, project, task);
        const id = randomUUID();
        await tx.query(
          "INSERT INTO comments(id,task_id,author_id,body) VALUES($1,$2,$3,$4)",
          [id, task, me, data.body],
        );
        if (data.fileIds.length) {
          const { rows } = await tx.query(
            "UPDATE attachments SET comment_id=$1 WHERE id = ANY($2::uuid[]) AND task_id=$3 AND uploader_id=$4 AND comment_id IS NULL RETURNING id",
            [id, data.fileIds, task, me],
          );
          if (rows.length !== new Set(data.fileIds).size)
            throw new HttpError(400, "A file is missing or already sent.");
        }
        await setMentions(tx, id, await mentioned(tx, p.teamId, me, data.body));
        await tx.query(
          `INSERT INTO task_reads(task_id,user_id,read_at) VALUES($1,$2,now())
           ON CONFLICT (task_id,user_id) DO UPDATE SET read_at=now()`,
          [task, me],
        );
        await event(tx, project, me, "comment.added", { taskId: task });
        return { id };
      });
    },
  );

  async function ownComment(tx: Sql, req: { params: unknown }, me: string) {
    const { project, task } = ids(req);
    const comment = param(req as never, "commentId");
    const ctx = await taskOf(tx, me, project, task);
    const { rows } = await tx.query(
      "SELECT * FROM comments WHERE id=$1 AND task_id=$2 FOR UPDATE",
      [comment, task],
    );
    if (!rows[0] || rows[0].deleted_at)
      throw new HttpError(404, "Message not found.");
    return {
      ...ctx,
      comment: camel<{ id: string; authorId: string; body: string }>(rows[0]),
    };
  }

  app.patch(
    "/api/projects/:id/tasks/:taskId/messages/:commentId",
    { preHandler: guard },
    async (req) => {
      const { body } = z.object({ body: messageBody.min(1) }).parse(req.body);
      return db.transaction(async (tx) => {
        const me = uid(req);
        const { project, comment } = await ownComment(tx, req, me);
        if (comment.authorId !== me)
          throw new HttpError(403, "Only the author can edit a message.");
        await tx.query(
          "UPDATE comments SET body=$2,edited_at=now() WHERE id=$1",
          [comment.id, body],
        );
        await setMentions(
          tx,
          comment.id,
          await mentioned(tx, project.teamId, me, body),
        );
        return { ok: true };
      });
    },
  );

  app.delete(
    "/api/projects/:id/tasks/:taskId/messages/:commentId",
    { preHandler: guard },
    async (req) => {
      return db.transaction(async (tx) => {
        const me = uid(req);
        const { project, comment } = await ownComment(tx, req, me);
        if (comment.authorId !== me && project.role !== "leader")
          throw new HttpError(
            403,
            "Only the author or the coordinator can delete a message.",
          );
        // Files go too: deleting a message must really remove what was shared.
        await tx.query("DELETE FROM attachments WHERE comment_id=$1", [
          comment.id,
        ]);
        await tx.query("DELETE FROM comment_mentions WHERE comment_id=$1", [
          comment.id,
        ]);
        await tx.query("DELETE FROM comment_reactions WHERE comment_id=$1", [
          comment.id,
        ]);
        await tx.query(
          "UPDATE comments SET body='',deleted_at=now() WHERE id=$1",
          [comment.id],
        );
        return { ok: true };
      });
    },
  );

  app.post(
    "/api/projects/:id/tasks/:taskId/messages/:commentId/reactions",
    { preHandler: guard },
    async (req) => {
      const { emoji } = z.object({ emoji: z.enum(REACTIONS) }).parse(req.body);
      return db.transaction(async (tx) => {
        const me = uid(req);
        const { comment } = await ownComment(tx, req, me);
        const removed = await tx.query(
          "DELETE FROM comment_reactions WHERE comment_id=$1 AND user_id=$2 AND emoji=$3 RETURNING emoji",
          [comment.id, me, emoji],
        );
        if (!removed.rows.length)
          await tx.query(
            "INSERT INTO comment_reactions(comment_id,user_id,emoji) VALUES($1,$2,$3)",
            [comment.id, me, emoji],
          );
        return { on: !removed.rows.length };
      });
    },
  );

  // Turn a message or its files into the task's result in one click.
  app.post(
    "/api/projects/:id/tasks/:taskId/messages/:commentId/result",
    { preHandler: guard },
    async (req) => {
      return db.transaction(async (tx) => {
        const me = uid(req);
        const { project, task, comment } = await ownComment(tx, req, me);
        if (project.role !== "leader" && task.assigneeId !== me)
          throw new HttpError(
            403,
            "Only the assignee or the coordinator can set the result.",
          );
        const files = (
          await tx.query<{ id: string; name: string }>(
            "SELECT id,name FROM attachments WHERE comment_id=$1 ORDER BY created_at",
            [comment.id],
          )
        ).rows;
        const evidence = [
          comment.body,
          ...files.map(
            (f) =>
              `${f.name}: /api/projects/${project.id}/tasks/${task.id}/files/${f.id}`,
          ),
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, 1200);
        await tx.query(
          `UPDATE tasks SET evidence=$2,version=version+1,
           first_evidence_at=CASE WHEN length($2)>=10 THEN COALESCE(first_evidence_at,now()) ELSE first_evidence_at END WHERE id=$1`,
          [task.id, evidence],
        );
        await tx.query(
          "UPDATE milestones SET revision=revision+1 WHERE id=$1",
          [task.milestoneId],
        );
        await event(tx, project.id, me, "task.result_set", {
          id: task.id,
          title: task.title,
        });
        return { evidence };
      });
    },
  );
}
