import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database, Sql } from "./db.js";
import type { Task } from "../shared/types.js";
import { authGuard } from "./auth.js";
import { uid, param, skills, event } from "./projects.js";
import { lockTeam, state } from "./workspace.js";
import { camel, HttpError } from "./security.js";
import { predictSkill } from "./skill-model.js";

async function feedback(
  tx: Sql,
  user: string,
  title: string,
  suggested: string,
  chosen: string,
) {
  await tx.query(
    "INSERT INTO skill_feedback(id,user_id,title,suggested,chosen) VALUES($1,$2,$3,$4,$5)",
    [randomUUID(), user, title, suggested, chosen],
  );
}

const fields = z.object({
  title: z.string().trim().min(3).max(120),
  // Only the title is needed to start; the rest can be added later.
  goal: z.string().trim().max(800),
  firstStep: z.string().trim().max(800),
  deliverable: z.string().trim().max(800),
  estimate: z.number().positive().max(100).multipleOf(0.25),
  skill: z.enum(skills),
  dependencyId: z.string().uuid().nullable(),
});

async function dependency(tx: Sql, task: Task, dep: string | null) {
  if (!dep) return;
  const { rows } = await tx.query(
    "WITH RECURSIVE chain AS (SELECT id,dependency_id,project_id FROM tasks WHERE id=$1 UNION SELECT t.id,t.dependency_id,t.project_id FROM tasks t JOIN chain c ON t.id=c.dependency_id) SELECT * FROM chain",
    [dep],
  );
  if (!rows.length || rows[0].project_id !== task.projectId)
    throw new HttpError(400, "The dependency must be a task in this project.");
  if (rows.some((r) => r.id === task.id))
    throw new HttpError(409, "The dependency creates a cycle.");
}

export async function taskRoutes(app: FastifyInstance, db: Database) {
  const guard = authGuard(db);

  // Board order is shared by the team and is only cosmetic, so any member may
  // drag a sticky note up or down; it does not touch the task version.
  app.put(
    "/api/projects/:id/tasks/order",
    { preHandler: guard },
    async (req) => {
      const projectId = param(req);
      const { milestoneId, ids } = z
        .object({
          milestoneId: z.string().uuid(),
          ids: z.array(z.string().uuid()).min(1).max(300),
        })
        .parse(req.body);
      if (new Set(ids).size !== ids.length)
        throw new HttpError(400, "Each task may appear once.");
      return db.transaction(async (tx) => {
        await lockTeam(tx, uid(req), projectId);
        const { rows } = await tx.query(
          "SELECT id FROM tasks WHERE project_id=$1 AND milestone_id=$2 AND id = ANY($3::uuid[])",
          [projectId, milestoneId, ids],
        );
        if (rows.length !== ids.length)
          throw new HttpError(400, "Every task must belong to this milestone.");
        await tx.query(
          "UPDATE tasks t SET position=o.ord FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id,ord) WHERE t.id=o.id",
          [ids],
        );
        return { ok: true };
      });
    },
  );

  // Anyone on the team can confirm an automatic skill or replace it.
  app.post(
    "/api/projects/:id/tasks/:taskId/skill",
    { preHandler: guard },
    async (req) => {
      const projectId = param(req);
      const taskId = z
        .string()
        .uuid()
        .parse((req.params as { taskId: string }).taskId);
      const { skill } = z.object({ skill: z.enum(skills) }).parse(req.body);
      return db.transaction(async (tx) => {
        await lockTeam(tx, uid(req), projectId);
        const { rows } = await tx.query(
          "SELECT * FROM tasks WHERE id=$1 AND project_id=$2 FOR UPDATE",
          [taskId, projectId],
        );
        if (!rows[0]) throw new HttpError(404, "Task not found.");
        const old = camel<Task>(rows[0]);
        if (old.skillSource === "auto")
          await feedback(tx, uid(req), old.title, old.skill, skill);
        await tx.query(
          "UPDATE tasks SET skill=$2,skill_source='confirmed',skill_checked_by=$3,version=version+1 WHERE id=$1",
          [taskId, skill, uid(req)],
        );
        await tx.query(
          "UPDATE milestones SET revision=revision+1 WHERE id=$1",
          [old.milestoneId],
        );
        await event(
          tx,
          projectId,
          uid(req),
          skill === old.skill ? "task.skill_confirmed" : "task.skill_changed",
          { id: taskId, title: old.title, from: old.skill, to: skill },
        );
        return { ok: true };
      });
    },
  );

  // Live suggestion while the user types a title.
  app.get("/api/skills/suggest", { preHandler: guard }, async (req) => {
    const { title } = z
      .object({ title: z.string().max(200).default("") })
      .parse(req.query);
    return predictSkill(title);
  });

  app.post("/api/projects/:id/tasks", { preHandler: guard }, async (req) => {
    const projectId = param(req);
    const data = fields
      .extend({
        milestoneId: z.string().uuid(),
        goal: fields.shape.goal.default(""),
        firstStep: fields.shape.firstStep.default(""),
        deliverable: fields.shape.deliverable.default(""),
        estimate: fields.shape.estimate.default(2),
        skill: fields.shape.skill.optional(),
        dependencyId: fields.shape.dependencyId.default(null),
      })
      .parse(req.body);
    const guess = await predictSkill(data.title);
    const skill = data.skill ?? guess.skill;
    return db.transaction(async (tx) => {
      await lockTeam(tx, uid(req), projectId);
      // A person overriding the suggestion is a labelled example for retraining.
      if (data.skill && data.skill !== guess.skill)
        await feedback(tx, uid(req), data.title, guess.skill, data.skill);
      const s = await state(tx, uid(req), projectId, data.milestoneId);
      const id = randomUUID();
      await dependency(tx, { id, projectId } as Task, data.dependencyId);
      await tx.query(
        "INSERT INTO tasks(id,project_id,milestone_id,title,goal,first_step,deliverable,estimate,skill,dependency_id,skill_source,skill_confidence,skill_checked_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [
          id,
          projectId,
          s.milestone.id,
          data.title,
          data.goal,
          data.firstStep,
          data.deliverable,
          data.estimate,
          skill,
          data.dependencyId,
          data.skill ? "manual" : "auto",
          data.skill
            ? null
            : guess.source === "model"
              ? guess.confidence
              : null,
          data.skill ? uid(req) : null,
        ],
      );
      await tx.query("UPDATE milestones SET revision=revision+1 WHERE id=$1", [
        s.milestone.id,
      ]);
      await event(tx, projectId, uid(req), "task.created", {
        id,
        title: data.title,
      });
      return { id };
    });
  });

  app.patch(
    "/api/projects/:id/tasks/:taskId",
    { preHandler: guard },
    async (req) => {
      const projectId = param(req),
        taskId = param(req, "taskId");
      const data = fields
        .partial()
        .extend({
          version: z.number().int().positive(),
          assigneeId: z.string().uuid().nullable().optional(),
          status: z.enum(["planned", "in_progress", "done"]).optional(),
          helpReason: z.string().trim().min(3).max(400).nullable().optional(),
          evidence: z.string().trim().max(1200).optional(),
          override: z.boolean().default(false),
        })
        .parse(req.body);
      return db.transaction(async (tx) => {
        const project = await lockTeam(tx, uid(req), projectId);
        const { rows } = await tx.query(
          "SELECT * FROM tasks WHERE id=$1 AND project_id=$2 FOR UPDATE",
          [taskId, projectId],
        );
        if (!rows[0]) throw new HttpError(404, "Task not found.");
        const old = camel<Task>(rows[0]);
        if (old.version !== data.version)
          throw new HttpError(
            409,
            "The task has changed. Close the card and open it again.",
          );
        if (project.role !== "leader" && old.assigneeId !== uid(req))
          throw new HttpError(
            403,
            "Only the assignee or the coordinator can edit this task.",
          );
        if (
          project.role !== "leader" &&
          [
            "title",
            "goal",
            "firstStep",
            "deliverable",
            "estimate",
            "skill",
            "assigneeId",
            "dependencyId",
          ].some(
            (key) =>
              key in data &&
              (data as Record<string, unknown>)[key] !== old[key as keyof Task],
          )
        )
          throw new HttpError(
            403,
            "Only the coordinator can change the task requirements.",
          );
        const task = { ...old, ...data };
        await dependency(tx, task, task.dependencyId);
        const s = await state(tx, uid(req), projectId, task.milestoneId);
        if (task.assigneeId) {
          const member = s.members.find((m) => m.id === task.assigneeId);
          if (!member)
            throw new HttpError(400, "The assignee must be a team member.");
          const changed =
            task.assigneeId !== old.assigneeId ||
            task.estimate !== old.estimate ||
            task.skill !== old.skill ||
            (old.status === "done" && task.status !== "done");
          if (changed) {
            const load =
              member.load -
              (old.assigneeId === member.id && old.status !== "done"
                ? old.estimate
                : 0) +
              (task.status === "done" ? 0 : task.estimate);
            const hasSkillOrStretch =
              task.skill === "Any skill" ||
              member.skills.includes(task.skill) ||
              (member.learningSkills || []).includes(task.skill);
            if (
              (load > member.capacity || !hasSkillOrStretch) &&
              !(project.role === "leader" && data.override)
            )
              throw new HttpError(
                409,
                "The assignment exceeds availability or does not match the skill. Confirm a manual exception.",
              );
          }
        }
        if (task.status !== "planned" && !task.assigneeId)
          throw new HttpError(400, "Assign someone first.");
        if (task.status !== "planned" && task.dependencyId) {
          const dep = await tx.query("SELECT status FROM tasks WHERE id=$1", [
            task.dependencyId,
          ]);
          if (dep.rows[0]?.status !== "done")
            throw new HttpError(409, "Finish the dependency task first.");
        }
        if (task.status === "done" && task.evidence.length < 10)
          throw new HttpError(
            400,
            "To finish this task, write what was done in the Result box on the task page (a link or at least 10 characters), then move it to Done.",
          );
        if (task.status === "done" && task.helpReason)
          throw new HttpError(
            400,
            "Clear the help request before completing the task.",
          );
        await tx.query(
          `UPDATE tasks SET title=$2,goal=$3,first_step=$4,deliverable=$5,estimate=$6,skill=$7,assignee_id=$8,status=$9,help_reason=$10,evidence=$11,dependency_id=$12,version=version+1,
   started_at=CASE WHEN $9='in_progress' THEN COALESCE(started_at,now()) ELSE started_at END,
   first_evidence_at=CASE WHEN length($11)>=10 THEN COALESCE(first_evidence_at,now()) ELSE first_evidence_at END,
   done_at=CASE WHEN $9='done' THEN now() ELSE NULL END,
   skill_source=CASE WHEN $7<>skill THEN 'manual' ELSE skill_source END,
   skill_checked_by=CASE WHEN $7<>skill THEN $13::uuid ELSE skill_checked_by END WHERE id=$1`,
          [
            taskId,
            task.title,
            task.goal,
            task.firstStep,
            task.deliverable,
            task.estimate,
            task.skill,
            task.assigneeId,
            task.status,
            task.helpReason,
            task.evidence,
            task.dependencyId,
            uid(req),
          ],
        );
        await tx.query(
          "UPDATE milestones SET revision=revision+1 WHERE id=$1",
          [task.milestoneId],
        );
        await event(tx, projectId, uid(req), "task.updated", {
          id: taskId,
          from: old.status,
          to: task.status,
          helpRequested: !!task.helpReason,
          manualOverride: data.override,
        });
        return { ok: true };
      });
    },
  );

  app.post(
    "/api/projects/:id/tasks/:taskId/claim",
    { preHandler: guard },
    async (req) => {
      const projectId = param(req),
        taskId = param(req, "taskId");
      const { version } = z
        .object({ version: z.number().int().positive() })
        .parse(req.body);
      return db.transaction(async (tx) => {
        await lockTeam(tx, uid(req), projectId);
        const { rows } = await tx.query(
          "SELECT * FROM tasks WHERE id=$1 AND project_id=$2 FOR UPDATE",
          [taskId, projectId],
        );
        if (!rows[0]) throw new HttpError(404, "Task not found.");
        const old = camel<Task>(rows[0]);
        if (old.version !== version)
          throw new HttpError(
            409,
            "The task has changed. Close the card and open it again.",
          );
        if (old.status === "done")
          throw new HttpError(400, "A completed task cannot be taken over.");
        if (!old.helpReason && old.assigneeId !== null)
          throw new HttpError(
            400,
            "You can only take over an unassigned task or one with a help request.",
          );
        if (old.assigneeId === uid(req))
          throw new HttpError(400, "This task is already assigned to you.");
        const s = await state(tx, uid(req), projectId, old.milestoneId);
        const me = s.members.find((m) => m.id === uid(req));
        if (!me)
          throw new HttpError(
            403,
            "You are not a member of this project's team.",
          );
        if (me.load + old.estimate > me.capacity)
          throw new HttpError(
            409,
            "You do not have enough free hours this week to take over this task.",
          );
        await tx.query(
          `UPDATE tasks SET assignee_id=$2,help_reason=NULL,version=version+1 WHERE id=$1`,
          [taskId, uid(req)],
        );
        await tx.query(
          "UPDATE milestones SET revision=revision+1 WHERE id=$1",
          [old.milestoneId],
        );
        await event(tx, projectId, uid(req), "task.claimed", {
          id: taskId,
          title: old.title,
        });
        return { ok: true };
      });
    },
  );

  app.post(
    "/api/projects/:id/tasks/:taskId/estimates",
    { preHandler: guard },
    async (req) => {
      const projectId = param(req),
        taskId = param(req, "taskId");
      const { hours } = z
        .object({
          hours: z.number().positive().max(100).multipleOf(0.25),
        })
        .parse(req.body);
      return db.transaction(async (tx) => {
        await lockTeam(tx, uid(req), projectId);
        const { rows } = await tx.query(
          "SELECT id,title FROM tasks WHERE id=$1 AND project_id=$2",
          [taskId, projectId],
        );
        if (!rows[0]) throw new HttpError(404, "Task not found.");
        await tx.query(
          `INSERT INTO task_estimates(task_id,user_id,hours,updated_at)
           VALUES($1,$2,$3,now())
           ON CONFLICT(task_id,user_id) DO UPDATE SET hours=EXCLUDED.hours,updated_at=now()`,
          [taskId, uid(req), hours],
        );
        return { ok: true };
      });
    },
  );

  app.delete(
    "/api/projects/:id/tasks/:taskId",
    { preHandler: guard },
    async (req) =>
      db.transaction(async (tx) => {
        const projectId = param(req),
          taskId = param(req, "taskId");
        await lockTeam(tx, uid(req), projectId, true);
        const version = z
          .object({ version: z.coerce.number().int().positive() })
          .parse(req.query).version;
        const { rows } = await tx.query(
          "SELECT * FROM tasks WHERE id=$1 AND project_id=$2",
          [taskId, projectId],
        );
        if (!rows[0]) throw new HttpError(404, "Task not found.");
        if (rows[0].status !== "planned" || rows[0].version !== version)
          throw new HttpError(
            409,
            "Only a current planned task can be deleted.",
          );
        const dependents = await tx.query(
          "SELECT id FROM tasks WHERE dependency_id=$1",
          [taskId],
        );
        if (dependents.rows.length)
          throw new HttpError(409, "Another task depends on this task.");
        await tx.query("DELETE FROM tasks WHERE id=$1", [taskId]);
        await tx.query(
          "UPDATE milestones SET revision=revision+1 WHERE id=$1",
          [rows[0].milestone_id],
        );
        await event(tx, projectId, uid(req), "task.deleted", { id: taskId });
        return { ok: true };
      }),
  );
}
