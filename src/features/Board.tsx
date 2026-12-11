import { More } from "../components/icons";
import { useEffect, useState } from "react";
import type {
  Task,
  TaskStatus,
  Member,
  User,
  MilestoneTemplate,
} from "../../shared/types";
import { Avatar, Button, hours } from "../components/ui";
import { api, message } from "../lib/api";
import { useSkillGuess, guessLabel } from "../lib/useSkillGuess";
import { SKILLS } from "../../shared/skills";
import { Plus } from "../components/icons";

const columns = [
  ["planned", "Planned"],
  ["in_progress", "In progress"],
  ["done", "Done"],
] as const;

export function Board({
  projectId,
  milestoneId,
  role,
  user,
  tasks,
  members,
  onTask,
  onCreate,
  onChanged,
  onError,
}: {
  projectId: string;
  milestoneId: string;
  role: "leader" | "member";
  user: User;
  tasks: Task[];
  members: Member[];
  onTask: (t: Task) => void;
  onCreate: () => void;
  onChanged: (noticeText?: string) => void;
  onError: (errText: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<MilestoneTemplate[]>([]);
  const me = members.find((m) => m.id === user.id);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{
    status: TaskStatus;
    index: number;
  } | null>(null);
  // While the server catches up, show the order the person just made.
  const [pending, setPending] = useState<Task[] | null>(null);
  useEffect(() => setPending(null), [tasks]);
  const shown = pending ?? tasks;

  function dropIndex(e: React.DragEvent<HTMLDivElement>) {
    const notes = [
      ...e.currentTarget.querySelectorAll<HTMLElement>(
        ".task-card-wrapper:not(.dragging)",
      ),
    ];
    const i = notes.findIndex((n) => {
      const r = n.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    return i < 0 ? notes.length : i;
  }

  async function moveTask(id: string, status: TaskStatus, index: number) {
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    const rest = tasks.filter((x) => x.id !== id);
    const target = rest.filter((x) => x.status === status);
    target.splice(index, 0, { ...t, status });
    const next = columns.flatMap(([s]) =>
      s === status ? target : rest.filter((x) => x.status === s),
    );
    if (
      next.map((x) => x.id + x.status).join() ===
      tasks.map((x) => x.id + x.status).join()
    )
      return;
    setPending(next);
    try {
      if (t.status !== status)
        await api(`/projects/${projectId}/tasks/${t.id}`, {
          method: "PATCH",
          body: { version: t.version, status },
        });
      await api(`/projects/${projectId}/tasks/order`, {
        method: "PUT",
        body: { milestoneId, ids: next.map((x) => x.id) },
      });
      onChanged(t.status !== status ? "Task moved" : "Order saved");
    } catch (e) {
      setPending(null);
      onError(message(e));
      // Finishing needs a result link; open the task so it can be added.
      if (status === "done") onTask(t);
    }
  }

  useEffect(() => {
    if (tasks.length === 0 && role === "leader") {
      api<{ templates: MilestoneTemplate[] }>("/templates")
        .then((res) => setTemplates(res.templates))
        .catch(() => {});
    }
  }, [tasks.length, role]);

  async function claimTask(t: Task) {
    setBusyId(t.id);
    try {
      await api(`/projects/${projectId}/tasks/${t.id}/claim`, {
        method: "POST",
        body: { version: t.version },
      });
      onChanged("You took over the task");
    } catch (e) {
      onError(message(e));
    } finally {
      setBusyId(null);
    }
  }

  async function applyTemplate(tpl: MilestoneTemplate) {
    setBusyId(tpl.id);
    try {
      const res = await api<{ count: number }>(
        `/projects/${projectId}/milestones/${milestoneId}/template`,
        {
          method: "POST",
          body: { templateId: tpl.id },
        },
      );
      onChanged(`Tasks added from the template: ${res.count}`);
    } catch (e) {
      onError(message(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="board-wrap">
      {tasks.length === 0 && role === "leader" && templates.length > 0 && (
        <div className="starter-pack-banner">
          <div className="starter-pack-header">
            <div>
              <strong>Quick start from a template</strong>
              <p>
                Fill the milestone with ready-made tasks that have first steps
                and checklists in one click.
              </p>
            </div>
          </div>
          <div className="starter-pack-grid">
            {templates.map((tpl) => (
              <div key={tpl.id} className="starter-pack-card">
                <div>
                  <strong>{tpl.name}</strong>
                  <p>{tpl.description}</p>
                  <small>{tpl.tasks.length} tasks with checklists</small>
                </div>
                <Button
                  variant="secondary"
                  busy={busyId === tpl.id}
                  onClick={() => void applyTemplate(tpl)}
                >
                  Fill milestone
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="board">
        {columns.map(([status, title]) => (
          <section
            key={status}
            className={"board-column " + status}
            aria-label={title}
          >
            <h3>
              {title}
              <span>{shown.filter((t) => t.status === status).length}</span>
            </h3>
            <div
              className={
                "column-tasks" + (drop?.status === status ? " drop-target" : "")
              }
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const index = dropIndex(e);
                if (drop?.status !== status || drop.index !== index)
                  setDrop({ status, index });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node))
                  setDrop(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = dragId;
                const index = dropIndex(e);
                setDrop(null);
                setDragId(null);
                if (id) void moveTask(id, status, index);
              }}
            >
              {shown
                .filter((t) => t.status === status)
                .map((t) => {
                  const member = members.find((m) => m.id === t.assigneeId);
                  const canClaim =
                    t.status !== "done" &&
                    t.assigneeId !== user.id &&
                    (!!t.helpReason || t.assigneeId === null) &&
                    !!me &&
                    me.load + t.estimate <= me.capacity;

                  return (
                    <div
                      key={t.id}
                      className={
                        "task-card-wrapper" +
                        (dragId === t.id ? " dragging" : "") +
                        (drop?.status === status &&
                        t.id !== dragId &&
                        drop.index ===
                          shown
                            .filter(
                              (x) => x.status === status && x.id !== dragId,
                            )
                            .findIndex((x) => x.id === t.id)
                          ? " drop-before"
                          : "")
                      }
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", t.id);
                        setDragId(t.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setDrop(null);
                      }}
                    >
                      <button
                        className={
                          "task-card" + (t.staleStart ? " stale-card" : "")
                        }
                        onClick={() => onTask(t)}
                      >
                        <div className="card-title">
                          <strong>{t.title}</strong>
                          <More size={17} />
                        </div>
                        {t.goal && <p>{t.goal}</p>}
                        <div className="card-badges">
                          <span
                            className={
                              "skill-tag" +
                              (t.skillSource === "auto" ? " auto" : "")
                            }
                            title={
                              t.skillSource === "auto"
                                ? `Suggested automatically${t.skillConfidence ? ` (${Math.round(t.skillConfidence * 100)}%)` : ""}. Open the task to confirm or change it.`
                                : undefined
                            }
                          >
                            {t.skill}
                            {t.skillSource === "auto" && " · auto"}
                          </span>
                          {t.estimateSummary &&
                            t.estimateSummary.count > 0 &&
                            t.status === "planned" && (
                              <span
                                className={
                                  "estimate-badge" +
                                  (t.estimateSummary.spreadWarning
                                    ? " spread-warn"
                                    : "")
                                }
                                title={
                                  t.estimateSummary.spreadWarning
                                    ? `Estimate spread: ${hours(t.estimateSummary.min!)} to ${hours(t.estimateSummary.max!)} h`
                                    : `Team median estimate: ${hours(t.estimateSummary.median!)} h`
                                }
                              >
                                {t.estimateSummary.spreadWarning
                                  ? `Disputed estimate (${hours(t.estimateSummary.min!)}–${hours(t.estimateSummary.max!)} h)`
                                  : `Team estimate: ${hours(t.estimateSummary.median!)} h`}
                              </span>
                            )}
                        </div>
                        {t.helpReason && (
                          <span className="help-tag">Need help</span>
                        )}
                        {t.staleStart && (
                          <span className="stale-tag">
                            In progress &gt;24 h with no steps done
                          </span>
                        )}
                        <div className="card-footer">
                          <span className="card-meta">
                            {hours(t.estimate)} h
                            {!!t.messageCount && (
                              <span
                                className={
                                  "card-talk" + (t.unreadCount ? " unread" : "")
                                }
                                title={
                                  t.unreadCount
                                    ? `${t.unreadCount} new ${t.unreadCount === 1 ? "message" : "messages"}`
                                    : "Messages in this task"
                                }
                              >
                                {t.messageCount}{" "}
                                {t.messageCount === 1 ? "message" : "messages"}
                              </span>
                            )}
                            {!!t.fileCount && (
                              <span className="card-talk">
                                {t.fileCount}{" "}
                                {t.fileCount === 1 ? "file" : "files"}
                              </span>
                            )}
                            {t.mentioned && (
                              <span
                                className="card-mention"
                                title="You were mentioned"
                              >
                                @you
                              </span>
                            )}
                          </span>
                          {member ? (
                            <Avatar user={member} small />
                          ) : (
                            <span className="unassigned">Unassigned</span>
                          )}
                        </div>
                      </button>
                      {canClaim && (
                        <button
                          type="button"
                          className="claim-inline-btn"
                          disabled={busyId === t.id}
                          onClick={() => void claimTask(t)}
                        >
                          {t.helpReason
                            ? "Take over and help"
                            : "Take this task"}
                        </button>
                      )}
                    </div>
                  );
                })}
              {drop?.status === status &&
                drop.index >=
                  shown.filter((t) => t.status === status && t.id !== dragId)
                    .length && <div className="drop-line" />}
              {status === "planned" && (
                <QuickAdd
                  projectId={projectId}
                  milestoneId={milestoneId}
                  onAdded={(title) => onChanged(`Added “${title}”`)}
                  onMore={onCreate}
                  onError={onError}
                />
              )}
              {status !== "planned" &&
                !shown.some((t) => t.status === status) && (
                  <div className="column-empty">
                    {status === "in_progress"
                      ? "Started tasks will appear here"
                      : "Shared results will appear here"}
                  </div>
                )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

const HOURS = [1, 2, 4, 8];

/** Type a title, pick rough hours, press Enter. Skill is guessed from the
 * words; who does it is decided later by "Allocate tasks". */
function QuickAdd({
  projectId,
  milestoneId,
  onAdded,
  onMore,
  onError,
}: {
  projectId: string;
  milestoneId: string;
  onAdded: (title: string) => void;
  onMore: () => void;
  onError: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [estimate, setEstimate] = useState(2);
  const [busy, setBusy] = useState(false);
  const guess = useSkillGuess(title);
  const [skill, setSkill] = useState("");

  async function add() {
    const t = title.trim();
    if (t.length < 3 || busy) return;
    setBusy(true);
    try {
      await api(`/projects/${projectId}/tasks`, {
        method: "POST",
        body: { title: t, estimate, milestoneId, skill: skill || undefined },
      });
      setTitle("");
      setSkill("");
      onAdded(t);
    } catch (e) {
      onError(message(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <button className="quick-add-open" onClick={() => setOpen(true)}>
        <Plus size={16} /> Add a task
      </button>
    );
  return (
    <form
      className="quick-add"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <textarea
        id="quick-add-title"
        aria-label="Task title"
        autoFocus
        rows={2}
        maxLength={120}
        value={title}
        placeholder="What needs doing?"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void add();
          }
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <div className="quick-hours" role="radiogroup" aria-label="Rough hours">
        {HOURS.map((h) => (
          <button
            key={h}
            type="button"
            role="radio"
            aria-checked={estimate === h}
            className={estimate === h ? "active" : ""}
            onClick={() => setEstimate(h)}
          >
            {h} h
          </button>
        ))}
        <select
          className={"quick-skill" + (skill ? " chosen" : "")}
          aria-label="Skill"
          value={skill}
          onChange={(e) => setSkill(e.target.value)}
          title={
            skill
              ? "You picked the skill"
              : guess.source === "model"
                ? "Suggested by the skill classifier; pick another to change it"
                : "Picked automatically; choose another to change it"
          }
        >
          <option value="">
            {guessLabel(guess) ? `Auto: ${guessLabel(guess)}` : "Auto skill"}
          </option>
          {SKILLS.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="quick-actions">
        <Button type="submit" busy={busy} disabled={title.trim().length < 3}>
          Add
        </Button>
        <button type="button" className="link-button" onClick={onMore}>
          More details
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => setOpen(false)}
        >
          Done
        </button>
      </div>
    </form>
  );
}
