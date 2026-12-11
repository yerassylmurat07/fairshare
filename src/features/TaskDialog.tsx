import { useEffect, useState, type FormEvent } from "react";
import { Plus, Settings as SettingsIcon } from "../components/icons";
import type { Task, ProjectState, User } from "../../shared/types";
import { api, message } from "../lib/api";
import { Modal, Button, ErrorBox, Avatar, hours } from "../components/ui";
import { SKILLS as SHARED_SKILLS } from "../../shared/skills";
import { useSkillGuess, guessLabel } from "../lib/useSkillGuess";
import { TaskThread } from "./TaskThread";
export const SKILLS: string[] = [...SHARED_SKILLS];
const QUICK_ESTIMATES = [1, 2, 3, 4, 6, 8];
export function TaskDialog({
  task,
  state,
  user,
  onClose,
  onSaved,
  onRefresh,
  page = false,
}: {
  task: Task | null;
  state: ProjectState;
  user: User;
  onClose: () => void;
  onSaved: () => void;
  /** Reload the board without closing the dialog. */
  onRefresh?: () => void;
  /** Show the task as its own page: thread on the left, details on the right. */
  page?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"task" | "discussion">(
    task && (task.unreadCount || task.mentioned) ? "discussion" : "task",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsHelp, setNeedsHelp] = useState(!!task?.helpReason);
  const [status, setStatus] = useState(task?.status || "planned");
  const [titleInput, setTitleInput] = useState(task?.title || "");
  const guess = useSkillGuess(task ? "" : titleInput);
  const [estimateInput, setEstimateInput] = useState(
    String(task?.estimate || 2),
  );
  const [myVote, setMyVote] = useState<number | null>(
    task?.estimateSummary?.myEstimate ?? null,
  );
  const writable = state.role === "leader" || task?.assigneeId === user.id;
  const [settings, setSettings] = useState(false);
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const [result, setResult] = useState(task?.evidence || "");
  const [savedResult, setSavedResult] = useState(task?.evidence || "");
  // Follow changes made elsewhere unless the user is typing a new result.
  useEffect(() => {
    if (result === savedResult) setResult(task?.evidence || "");
    setSavedResult(task?.evidence || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.evidence]);
  function finish() {
    setSettings(false);
    onSaved();
  }
  async function patch(body: Record<string, unknown>) {
    if (!task) return false;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${state.project.id}/tasks/${task.id}`, {
        method: "PATCH",
        body: { version: task.version, ...body },
      });
      onSaved();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const leader = state.role === "leader";
  const me = state.members.find((m) => m.id === user.id);
  const canClaim =
    !!task &&
    task.status !== "done" &&
    task.assigneeId !== user.id &&
    (!!task.helpReason || task.assigneeId === null) &&
    !!me &&
    me.load + task.estimate <= me.capacity;

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    const common = {
      status,
      helpReason: needsHelp
        ? String(f.get("helpReason") || "Need help with the first step.")
        : null,
      evidence: String(f.get("evidence") || ""),
    };
    const conditions = {
      title: String(f.get("title")),
      goal: String(f.get("goal")),
      firstStep: String(f.get("firstStep")),
      deliverable: String(f.get("deliverable")),
      estimate: Number(estimateInput || f.get("estimate")),
      skill: String(f.get("skill")) || undefined,
      dependencyId: f.get("dependencyId") || null,
    };
    try {
      if (task)
        await api(`/projects/${state.project.id}/tasks/${task.id}`, {
          method: "PATCH",
          body: {
            version: task.version,
            ...common,
            ...(leader
              ? {
                  ...conditions,
                  assigneeId: f.get("assigneeId") || null,
                  override: f.get("override") === "on",
                }
              : {}),
          },
        });
      else
        await api(`/projects/${state.project.id}/tasks`, {
          method: "POST",
          body: { ...conditions, milestoneId: state.milestone.id },
        });
      finish();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function quickHelp() {
    if (!task) return;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${state.project.id}/tasks/${task.id}`, {
        method: "PATCH",
        body: {
          version: task.version,
          helpReason: task.helpReason ? null : "Need help with the first step.",
        },
      });
      finish();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function checkSkill(skill: string) {
    if (!task) return;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${state.project.id}/tasks/${task.id}/skill`, {
        method: "POST",
        body: { skill },
      });
      finish();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function claim() {
    if (!task) return;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${state.project.id}/tasks/${task.id}/claim`, {
        method: "POST",
        body: { version: task.version },
      });
      finish();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function voteEstimate(val: number) {
    if (!task) return;
    setBusy(true);
    setError("");
    try {
      await api(`/projects/${state.project.id}/tasks/${task.id}/estimates`, {
        method: "POST",
        body: { hours: val },
      });
      setMyVote(val);
      finish();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!task || !confirm("Delete this planned task?")) return;
    setBusy(true);
    setError("");
    try {
      await api(
        `/projects/${state.project.id}/tasks/${task.id}?version=${task.version}`,
        { method: "DELETE" },
      );
      finish();
      if (page) onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const threadNode = task && (
    <TaskThread
      projectId={state.project.id}
      taskId={task.id}
      userId={user.id}
      leader={leader}
      canSetResult={leader || task.assigneeId === user.id}
      onChanged={onRefresh ?? (() => {})}
    />
  );
  const formNode = (
    <form onSubmit={save}>
      {task?.staleStart && (
        <div className="stale-nudge-box">
          <div>
            <strong>
              This task has been in progress for over 24 hours with no steps
              done
            </strong>
            <p>
              Tick a finished step in “Discussion”, attach a draft of the result
              or press “Need help” so the team can step in early.
            </p>
          </div>
        </div>
      )}
      <div className="task-form">
        <label className="full">
          Title
          <input
            name="title"
            defaultValue={task?.title}
            onChange={(e) => setTitleInput(e.target.value)}
            required
            minLength={3}
            maxLength={120}
            disabled={!!task && !leader}
            placeholder="For example, build the task screen"
          />
        </label>
        <details
          className="full more-details"
          open={!!(task?.goal || task?.firstStep || task?.deliverable)}
        >
          <summary>More details (optional)</summary>
          <div className="task-form">
            <label className="full">
              Why it is needed
              <textarea
                name="goal"
                defaultValue={task?.goal}
                maxLength={800}
                rows={2}
                disabled={!!task && !leader}
                placeholder="Which part of the shared result does this task deliver?"
              />
            </label>
            <label>
              First concrete step
              <textarea
                name="firstStep"
                defaultValue={task?.firstStep}
                maxLength={800}
                rows={2}
                disabled={!!task && !leader}
                placeholder="What should you open, create or check first?"
              />
            </label>
            <label>
              Expected result
              <textarea
                name="deliverable"
                defaultValue={task?.deliverable}
                maxLength={800}
                rows={2}
                disabled={!!task && !leader}
                placeholder="What do you need to show the team for the task to count as done?"
              />
            </label>
          </div>
        </details>
        <label>
          Estimate, hours
          <input
            name="estimate"
            type="number"
            min="0.25"
            max="100"
            step="0.25"
            value={estimateInput}
            onChange={(e) => setEstimateInput(e.target.value)}
            required
            disabled={!!task && !leader}
          />
          {!task && (
            <span className="quick-hours">
              {[1, 2, 4, 8].map((h) => (
                <button
                  key={h}
                  type="button"
                  className={Number(estimateInput) === h ? "active" : ""}
                  onClick={() => setEstimateInput(String(h))}
                >
                  {h} h
                </button>
              ))}
            </span>
          )}
        </label>
        <label>
          Required skill
          <select
            name="skill"
            defaultValue={task?.skill || ""}
            disabled={!!task && !leader}
          >
            {!task && (
              <option value="">
                {guessLabel(guess)
                  ? `Automatic: ${guessLabel(guess)}`
                  : "Pick automatically"}
              </option>
            )}
            {SKILLS.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          {task && task.skillSource !== "auto" && task.skillCheckedBy && (
            <span className="skill-checked">
              Checked by{" "}
              {state.members.find((m) => m.id === task.skillCheckedBy)?.name ||
                "a teammate"}
            </span>
          )}
        </label>
        {task && task.skillSource === "auto" && (
          <div
            className="skill-check full"
            role="group"
            aria-label="Check the skill"
          >
            <span>
              Skill picked automatically: <strong>{task.skill}</strong>
              {task.skillConfidence
                ? ` (${Math.round(task.skillConfidence * 100)}% sure)`
                : ""}
              . Is it right?
            </span>
            <Button
              type="button"
              busy={busy}
              onClick={() => void checkSkill(task.skill)}
            >
              Confirm
            </Button>
            <select
              aria-label="Change skill to"
              value=""
              disabled={busy}
              onChange={(e) =>
                e.target.value && void checkSkill(e.target.value)
              }
            >
              <option value="">Change to…</option>
              {SKILLS.filter((s) => s !== task.skill).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
        )}
        {task && task.status === "planned" && (
          <div className="estimation-poker-box full">
            <div className="estimation-poker-header">
              <div>
                <strong>Quick team estimate check</strong>
                <span>
                  {task.estimateSummary?.count
                    ? `Votes: ${task.estimateSummary.count} · median ${hours(task.estimateSummary.median!)} h (range ${hours(task.estimateSummary.min!)}–${hours(task.estimateSummary.max!)} h)`
                    : "Estimate the task to spot disagreements before starting"}
                </span>
              </div>
              {leader &&
                task.estimateSummary?.median &&
                task.estimateSummary.median !== Number(estimateInput) && (
                  <button
                    type="button"
                    className="apply-median-btn"
                    onClick={() =>
                      setEstimateInput(String(task.estimateSummary!.median))
                    }
                  >
                    Use the median ({hours(task.estimateSummary.median)} h)
                  </button>
                )}
            </div>
            <div className="estimation-chips">
              {QUICK_ESTIMATES.map((h) => (
                <button
                  key={h}
                  type="button"
                  disabled={busy}
                  className={"estimate-chip" + (myVote === h ? " active" : "")}
                  onClick={() => void voteEstimate(h)}
                >
                  {h} h
                </button>
              ))}
            </div>
          </div>
        )}
        <label>
          Dependency
          <select
            name="dependencyId"
            defaultValue={task?.dependencyId || ""}
            disabled={!!task && !leader}
          >
            <option value="">Can start independently</option>
            {state.tasks
              .filter((t) => t.id !== task?.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
          </select>
        </label>
        {task && (
          <label>
            Assignee
            <select
              name="assigneeId"
              defaultValue={task.assigneeId || ""}
              disabled={!leader}
            >
              <option value="">Unassigned</option>
              {state.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {task && (
          <>
            <label>
              Status
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as Task["status"])}
                disabled={!writable}
              >
                <option value="planned">Planned</option>
                <option value="in_progress">In progress</option>
                <option value="done">Done</option>
              </select>
            </label>
            <div className="quick-help">
              <Button
                type="button"
                variant="secondary"
                onClick={quickHelp}
                disabled={!writable || task.status === "done"}
                busy={busy}
              >
                {task.helpReason ? "Help received" : "Need help"}
              </Button>
              {canClaim && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={claim}
                  busy={busy}
                >
                  Take over task
                </Button>
              )}
            </div>
            <label className="full">
              Result link or description
              <textarea
                name="evidence"
                defaultValue={task.evidence}
                rows={2}
                maxLength={1200}
                minLength={status === "done" ? 10 : undefined}
                required={status === "done"}
                disabled={!writable}
                placeholder="Link to a commit or document, or a description of the result"
              />
            </label>
            <label className="checkbox-label full">
              <input
                type="checkbox"
                checked={needsHelp}
                onChange={(e) => setNeedsHelp(e.target.checked)}
                disabled={!writable}
              />
              Blocked, need help
            </label>
            {needsHelp && (
              <label className="full">
                What would help you continue?
                <textarea
                  name="helpReason"
                  defaultValue={task.helpReason || ""}
                  required
                  minLength={3}
                  maxLength={400}
                  rows={2}
                  disabled={!writable}
                />
              </label>
            )}
            {leader && (
              <label className="checkbox-label full">
                <input name="override" type="checkbox" />I confirm a manual
                exception if the assignment exceeds availability or does not
                match the skill
              </label>
            )}
          </>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="modal-actions">
        {task && leader && task.status === "planned" ? (
          <Button type="button" variant="ghost" onClick={remove} busy={busy}>
            Delete
          </Button>
        ) : (
          <span />
        )}
        <div>
          <Button
            type="button"
            variant="ghost"
            onClick={page ? () => setSettings(false) : onClose}
          >
            Close
          </Button>
          {(!task || writable) && (
            <Button type="submit" busy={busy}>
              {task ? "Save" : "Create task"}
            </Button>
          )}
        </div>
      </div>
    </form>
  );

  if (page && task) {
    const assignee = state.members.find((m) => m.id === task.assigneeId);
    const statusName = {
      planned: "Planned",
      in_progress: "In progress",
      done: "Done",
    }[task.status];
    return (
      <div className="task-page">
        <header className="task-page-head">
          <button className="pill-outline back-button" onClick={onClose}>
            ← {state.milestone.title}
          </button>
          <h1>{task.title}</h1>
          <span className={"status-chip " + task.status}>{statusName}</span>
          {assignee ? (
            <span className="task-page-who">
              <Avatar user={assignee} small /> {assignee.name}
            </span>
          ) : (
            <span className="task-page-who muted">Unassigned</span>
          )}
          <button
            className="pill-outline"
            title="Copy a link to this task"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(location.href)
                .then(() => setCopied(true));
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? "Link copied" : "Copy link"}
          </button>
          <button
            className="pill-outline settings-button"
            onClick={() => setSettings(true)}
          >
            <SettingsIcon size={16} /> Settings
          </button>
        </header>
        <div className="task-page-body">
          <section className="task-page-thread" aria-label="Discussion">
            {threadNode}
          </section>
          <aside className="task-page-side" aria-label="Task details">
            <section className="about-block">
              <div className="about-title">
                <h2>Description</h2>
                {leader && goalDraft === null && (
                  <button
                    className="link-button"
                    onClick={() => setGoalDraft(task.goal)}
                  >
                    {task.goal ? "Edit" : "Add"}
                  </button>
                )}
              </div>
              {goalDraft !== null ? (
                <form
                  className="about-edit"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await patch({ goal: goalDraft })) setGoalDraft(null);
                  }}
                >
                  <textarea
                    autoFocus
                    aria-label="Description"
                    rows={4}
                    maxLength={800}
                    value={goalDraft}
                    onChange={(e) => setGoalDraft(e.target.value)}
                    placeholder="What is this task about, in a sentence or two?"
                  />
                  <div>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setGoalDraft(null)}
                    >
                      Cancel
                    </button>
                    <Button type="submit" busy={busy}>
                      Save
                    </Button>
                  </div>
                </form>
              ) : task.goal ? (
                <p className="about-text">{task.goal}</p>
              ) : (
                <p className="muted about-text">No description yet.</p>
              )}
            </section>

            <section className="about-block">
              <div className="about-title">
                <h2>Result</h2>
              </div>
              {task.deliverable && (
                <p className="about-expected">Expected: {task.deliverable}</p>
              )}
              {writable ? (
                <form
                  className="about-edit"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await patch({ evidence: result.trim() }))
                      setSavedResult(result.trim());
                  }}
                >
                  <textarea
                    aria-label="Result"
                    rows={4}
                    maxLength={1200}
                    value={result}
                    onChange={(e) => setResult(e.target.value)}
                    placeholder="A link or a few words on what is done so far"
                  />
                  <div>
                    <span className="about-hint">
                      Or hover a message and press “Use as result”
                    </span>
                    <Button
                      type="submit"
                      busy={busy}
                      disabled={result.trim() === savedResult.trim()}
                    >
                      Update
                    </Button>
                  </div>
                </form>
              ) : task.evidence ? (
                <p className="about-text">{task.evidence}</p>
              ) : (
                <p className="muted about-text">Nothing yet.</p>
              )}
            </section>

            <p className="about-facts">
              {hours(task.estimate)} h · {task.skill}
              {task.skillSource === "auto" && " (auto)"}
              {task.checklistTotal
                ? ` · ${task.checklistDone || 0} of ${task.checklistTotal} steps`
                : ""}
            </p>
            {task.helpReason && (
              <p className="about-help">Needs help: {task.helpReason}</p>
            )}
            <ErrorBox error={settings ? "" : error} />
          </aside>
        </div>
        {settings && (
          <Modal title="Task settings" onClose={() => setSettings(false)} wide>
            {formNode}
          </Modal>
        )}
      </div>
    );
  }

  return (
    <Modal title={task ? "Task" : "New task"} onClose={onClose} wide>
      {task && (
        <div className="dialog-tabs">
          <button
            className={tab === "task" ? "active" : ""}
            onClick={() => setTab("task")}
          >
            Context and result
          </button>
          <button
            className={tab === "discussion" ? "active" : ""}
            onClick={() => setTab("discussion")}
          >
            Discussion
            {task && task.unreadCount ? (
              <span className="tab-badge">{task.unreadCount}</span>
            ) : task?.messageCount ? (
              <span className="tab-count">{task.messageCount}</span>
            ) : null}
          </button>
        </div>
      )}
      {tab === "discussion" && task ? threadNode : formNode}
    </Modal>
  );
}
