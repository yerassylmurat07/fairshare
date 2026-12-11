// The task's own thread, laid out like a Slack channel: messages grouped by
// person, files and pictures inline, reactions, @mentions, edits, the task's
// history between messages, and a "New" line where you stopped reading.
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { api, message, ApiError } from "../lib/api";
import { Avatar, Button, ErrorBox } from "../components/ui";
import { Clip, Close, Plus, Smile } from "../components/icons";

type Person = { id: string; name: string; initials: string; color: string };
type FileInfo = {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  inline: boolean;
};
type Reaction = { emoji: string; count: number; mine: boolean; by: string[] };
type Message = {
  id: string;
  authorId: string;
  name: string;
  initials: string;
  color: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  mine: boolean;
  files: FileInfo[];
  reactions: Reaction[];
};
type HistoryItem = {
  id: string;
  kind: string;
  name: string;
  createdAt: string;
  details: { status?: string; to?: string; helpRequested?: boolean };
};
type Thread = {
  comments: Message[];
  checklist: { id: string; title: string; done: boolean }[];
  history: HistoryItem[];
  members: Person[];
  lastReadAt: string | null;
  reactions: string[];
};

const MAX_FILE = 10 * 1024 * 1024;
const GROUP_MS = 5 * 60 * 1000;

function size(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
function day(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

function historyText(h: HistoryItem) {
  const status: Record<string, string> = {
    planned: "Planned",
    in_progress: "In progress",
    done: "Done",
  };
  switch (h.kind) {
    case "task.created":
      return "created this task";
    case "task.claimed":
      return "took over this task";
    case "task.result_set":
      return "set a message as the result";
    case "task.skill_confirmed":
      return "confirmed the skill";
    case "task.skill_changed":
      return `changed the skill to ${h.details.to}`;
    case "task.updated":
      if (h.details.helpRequested) return "asked for help";
      if (h.details.status)
        return `moved this to ${status[h.details.status] || h.details.status}`;
      return "updated the task";
    default:
      return h.kind.replace(/^task\./, "").replace(/_/g, " ");
  }
}

/** Links and @mentions, rendered as React nodes: no HTML from users is ever injected. */
function Rich({ text, members }: { text: string; members: Person[] }) {
  const names = members
    .flatMap((m) => [m.name, m.name.split(/\s+/)[0]])
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(
    `(https?:\\/\\/[^\\s<]+[^\\s<.,;:!?)\\]'"])` +
      (names.length ? `|(@(?:${names.join("|")}))(?![\\p{L}\\p{N}])` : ""),
    "giu",
  );
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1])
      out.push(
        <a key={m.index} href={m[1]} target="_blank" rel="noreferrer noopener">
          {m[1]}
        </a>,
      );
    else
      out.push(
        <span key={m.index} className="mention">
          {m[2]}
        </span>,
      );
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

async function upload(path: string, file: File) {
  const res = await fetch("/api" + path + "/files", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
      "X-File-Type": file.type || "application/octet-stream",
    },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new ApiError(data.error || "Upload failed.", res.status);
  return data.id as string;
}

export function TaskThread({
  projectId,
  taskId,
  userId,
  canSetResult,
  leader,
  onChanged,
}: {
  projectId: string;
  taskId: string;
  userId: string;
  canSetResult: boolean;
  leader: boolean;
  onChanged: () => void;
}) {
  const path = `/projects/${projectId}/tasks/${taskId}`;
  const [data, setData] = useState<Thread | null>(null);
  const [newSince, setNewSince] = useState<string | null | undefined>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<
    { key: string; file: File; id?: string; failed?: boolean }[]
  >([]);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(
    null,
  );
  const [picker, setPicker] = useState<string | null>(null);
  const [step, setStep] = useState("");
  const [mention, setMention] = useState<{
    query: string;
    start: number;
  } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const feed = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  async function load() {
    try {
      const next = await api<Thread>(path + "/discussion");
      setData(next);
      // The "New" line stays where it was when the thread was opened.
      setNewSince((prev) => (prev === undefined ? next.lastReadAt : prev));
    } catch (e) {
      setError(message(e));
    }
  }
  useEffect(() => {
    void load().then(() => changed.current());
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [path]);

  useEffect(() => {
    const el = feed.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [data]);

  async function act(endpoint: string, method: string, body?: unknown) {
    setError("");
    try {
      await api(path + endpoint, { method, body });
      await load();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    }
  }

  function addFiles(files: FileList | File[]) {
    const list = [...files];
    const tooBig = list.filter((f) => f.size > MAX_FILE);
    if (tooBig.length)
      setError(
        `${tooBig.map((f) => f.name).join(", ")}: files are limited to 10 MB.`,
      );
    const ok = list
      .filter((f) => f.size <= MAX_FILE && f.size > 0)
      .slice(0, 10 - pending.length);
    setPending((p) => [
      ...p,
      ...ok.map((file) => ({ key: crypto.randomUUID(), file })),
    ]);
    box.current?.focus();
  }

  async function send() {
    const body = draft.trim();
    if ((!body && !pending.length) || sending) return;
    setSending(true);
    setError("");
    try {
      const ids: string[] = [];
      for (const p of pending) {
        const id = p.id || (await upload(path, p.file));
        p.id = id;
        ids.push(id);
      }
      await api(path + "/messages", {
        method: "POST",
        body: { body, fileIds: ids },
      });
      setDraft("");
      setPending([]);
      setMention(null);
      atBottom.current = true;
      await load();
      changed.current();
    } catch (e) {
      setError(message(e));
    } finally {
      setSending(false);
    }
  }

  const members = data?.members || [];
  const suggestions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    return members
      .filter((m) => m.id !== userId && m.name.toLowerCase().includes(q))
      .slice(0, 5);
  }, [mention, members, userId]);

  function onDraft(value: string, caret: number) {
    setDraft(value);
    const before = value.slice(0, caret);
    const m = before.match(/(^|\s)@([\p{L}\p{N}]*)$/u);
    if (m) {
      setMention({ query: m[2], start: caret - m[2].length - 1 });
      setMentionIndex(0);
    } else setMention(null);
  }
  function pickMention(p: Person) {
    if (!mention) return;
    const first = p.name.split(/\s+/)[0];
    const caret = mention.start + 1 + mention.query.length;
    const next =
      draft.slice(0, mention.start) + "@" + first + " " + draft.slice(caret);
    setDraft(next);
    setMention(null);
    requestAnimationFrame(() => {
      const pos = mention.start + first.length + 2;
      box.current?.focus();
      box.current?.setSelectionRange(pos, pos);
    });
  }

  // Messages and task history in one time line.
  const items = useMemo(() => {
    if (!data) return [];
    return [
      ...data.comments.map((m) => ({
        type: "message" as const,
        at: m.createdAt,
        m,
      })),
      ...data.history.map((h) => ({
        type: "history" as const,
        at: h.createdAt,
        h,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  }, [data]);

  const firstNew = useMemo(() => {
    if (!data || newSince === undefined) return null;
    const m = data.comments.find(
      (c) =>
        c.authorId !== userId &&
        !c.deletedAt &&
        (newSince === null || c.createdAt > newSince),
    );
    return m?.id || null;
  }, [data, newSince, userId]);

  const files = data?.comments.flatMap((c) => c.files) || [];
  const done = data?.checklist.filter((i) => i.done).length || 0;

  return (
    <div
      className={"thread" + (dragging ? " dragging-file" : "")}
      onDragOver={(e: DragEvent) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e: DragEvent) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <details
        className="thread-steps"
        open={
          !!data && data.checklist.length > 0 && done < data.checklist.length
        }
      >
        <summary>
          Steps
          {data && data.checklist.length > 0 && (
            <span className="muted">
              {" "}
              {done} of {data.checklist.length} done
            </span>
          )}
          {files.length > 0 && (
            <span className="muted thread-files-count">
              {files.length} {files.length === 1 ? "file" : "files"}
            </span>
          )}
        </summary>
        <div className="checklist">
          {data?.checklist.map((i) => (
            <label
              className={"checklist-item" + (i.done ? " checked" : "")}
              key={i.id}
            >
              <input
                type="checkbox"
                checked={i.done}
                onChange={() =>
                  void act("/checklist/" + i.id, "PATCH", {
                    done: !i.done,
                  }).then((ok) => ok && changed.current())
                }
              />
              <span>{i.title}</span>
            </label>
          ))}
        </div>
        <form
          className="inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act("/checklist", "POST", { title: step })) {
              setStep("");
              changed.current();
            }
          }}
        >
          <input
            aria-label="New checklist item"
            placeholder="Add a concrete step"
            value={step}
            onChange={(e) => setStep(e.target.value)}
            minLength={2}
            maxLength={160}
            required
          />
          <Button type="submit" variant="secondary">
            <Plus size={16} /> Add
          </Button>
        </form>
      </details>

      <div
        className="thread-feed"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        aria-live="polite"
      >
        {data && !data.comments.length && (
          <div className="thread-empty">
            <strong>Work on this task together here</strong>
            <p>
              Ask a question, drop a draft or a screenshot, type @ to call a
              teammate. When the result is ready, mark the message as the
              result.
            </p>
          </div>
        )}
        {items.map((it, i) => {
          const prev = items[i - 1];
          const newDay = !prev || day(prev.at) !== day(it.at);
          const header = newDay && (
            <div className="thread-day" key={"d" + it.at}>
              <span>{day(it.at)}</span>
            </div>
          );
          if (it.type === "history")
            return (
              <Fragment key={"h" + it.h.id}>
                {header}
                <div className="thread-event">
                  <strong>{it.h.name}</strong> {historyText(it.h)}
                  <time>{time(it.at)}</time>
                </div>
              </Fragment>
            );
          const m = it.m;
          const grouped =
            !newDay &&
            prev?.type === "message" &&
            prev.m.authorId === m.authorId &&
            !prev.m.deletedAt &&
            firstNew !== m.id &&
            new Date(m.createdAt).getTime() -
              new Date(prev.m.createdAt).getTime() <
              GROUP_MS;
          return (
            <Fragment key={m.id}>
              {header}
              {firstNew === m.id && (
                <div className="thread-new">
                  <span>New</span>
                </div>
              )}
              <div
                className={
                  "msg" +
                  (grouped ? " grouped" : "") +
                  (m.deletedAt ? " deleted" : "") +
                  (picker === m.id ? " active" : "")
                }
              >
                <div className="msg-side">
                  {grouped ? (
                    <time className="msg-time-hover">{time(m.createdAt)}</time>
                  ) : (
                    <Avatar user={m} small />
                  )}
                </div>
                <div className="msg-main">
                  {!grouped && (
                    <div className="msg-head">
                      <strong>{m.name}</strong>
                      <time>{time(m.createdAt)}</time>
                    </div>
                  )}
                  {m.deletedAt ? (
                    <p className="msg-body muted">This message was deleted.</p>
                  ) : editing?.id === m.id ? (
                    <form
                      className="msg-edit"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (
                          await act("/messages/" + m.id, "PATCH", {
                            body: editing.body,
                          })
                        )
                          setEditing(null);
                      }}
                    >
                      <textarea
                        autoFocus
                        aria-label="Edit message"
                        value={editing.body}
                        maxLength={4000}
                        onChange={(e) =>
                          setEditing({ id: m.id, body: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setEditing(null);
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            e.currentTarget.form?.requestSubmit();
                          }
                        }}
                      />
                      <div>
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setEditing(null)}
                        >
                          Cancel
                        </button>
                        <Button type="submit" disabled={!editing.body.trim()}>
                          Save
                        </Button>
                      </div>
                    </form>
                  ) : (
                    m.body && (
                      <p className="msg-body">
                        <Rich text={m.body} members={members} />
                        {m.editedAt && (
                          <span className="edited"> (edited)</span>
                        )}
                      </p>
                    )
                  )}
                  {m.files.length > 0 && (
                    <div className="msg-files">
                      {m.files.map((f) =>
                        f.inline ? (
                          <a
                            key={f.id}
                            href={f.url}
                            target="_blank"
                            rel="noreferrer"
                            className="msg-image"
                            title={f.name}
                          >
                            <img src={f.url} alt={f.name} loading="lazy" />
                          </a>
                        ) : (
                          <a
                            key={f.id}
                            href={f.url}
                            className="msg-file"
                            download
                          >
                            <span className="file-ext">
                              {(f.name.split(".").pop() || "file").slice(0, 4)}
                            </span>
                            <span>
                              <strong>{f.name}</strong>
                              <small>{size(f.size)}</small>
                            </span>
                          </a>
                        ),
                      )}
                    </div>
                  )}
                  {m.reactions.length > 0 && (
                    <div className="msg-reactions">
                      {m.reactions.map((r) => (
                        <button
                          key={r.emoji}
                          className={r.mine ? "mine" : ""}
                          title={r.by
                            .map((id) => members.find((p) => p.id === id)?.name)
                            .filter(Boolean)
                            .join(", ")}
                          onClick={() =>
                            void act(`/messages/${m.id}/reactions`, "POST", {
                              emoji: r.emoji,
                            })
                          }
                        >
                          {r.emoji} {r.count}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {!m.deletedAt && editing?.id !== m.id && (
                  <div className="msg-actions">
                    <button
                      aria-label="Add reaction"
                      title="Add reaction"
                      onClick={() => setPicker(picker === m.id ? null : m.id)}
                    >
                      <Smile size={16} />
                    </button>
                    {canSetResult && (
                      <button
                        title="Use this message as the task result"
                        onClick={async () => {
                          if (await act(`/messages/${m.id}/result`, "POST")) {
                            setNotice("Saved as the task result.");
                            changed.current();
                          }
                        }}
                      >
                        Use as result
                      </button>
                    )}
                    {m.mine && (
                      <button
                        onClick={() => setEditing({ id: m.id, body: m.body })}
                      >
                        Edit
                      </button>
                    )}
                    {(m.mine || leader) && (
                      <button
                        onClick={() => {
                          if (confirm("Delete this message and its files?"))
                            void act("/messages/" + m.id, "DELETE").then(
                              (ok) => ok && changed.current(),
                            );
                        }}
                      >
                        Delete
                      </button>
                    )}
                    {picker === m.id && (
                      <div className="reaction-picker" role="menu">
                        {data!.reactions.map((emoji) => (
                          <button
                            key={emoji}
                            role="menuitem"
                            onClick={() => {
                              setPicker(null);
                              void act(`/messages/${m.id}/reactions`, "POST", {
                                emoji,
                              });
                            }}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>

      {notice && (
        <p
          className="thread-notice"
          role="status"
          onAnimationEnd={() => setNotice("")}
        >
          {notice}
        </p>
      )}
      <ErrorBox error={error} />

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {suggestions.length > 0 && (
          <ul className="mention-list" role="listbox">
            {suggestions.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === mentionIndex}
                  className={i === mentionIndex ? "active" : ""}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickMention(p);
                  }}
                >
                  <Avatar user={p} small /> {p.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <div className="composer-files">
            {pending.map((p) => (
              <span key={p.key} className="pending-file">
                {p.file.name} <small>{size(p.file.size)}</small>
                <button
                  type="button"
                  aria-label={`Remove ${p.file.name}`}
                  onClick={() =>
                    setPending((l) => l.filter((x) => x.key !== p.key))
                  }
                >
                  <Close size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          aria-label="Message"
          rows={1}
          maxLength={4000}
          value={draft}
          placeholder="Message the team — type @ to mention, drop files here"
          onChange={(e) => onDraft(e.target.value, e.target.selectionStart)}
          onPaste={(e: ClipboardEvent) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            if (suggestions.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const d = e.key === "ArrowDown" ? 1 : -1;
                setMentionIndex(
                  (i) => (i + d + suggestions.length) % suggestions.length,
                );
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickMention(suggestions[mentionIndex]);
                return;
              }
              if (e.key === "Escape") {
                setMention(null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="composer-bar">
          <button
            type="button"
            className="icon-button"
            aria-label="Attach files"
            title="Attach files (up to 10 MB each)"
            onClick={() => fileInput.current?.click()}
          >
            <Clip size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Mention a teammate"
            title="Mention a teammate"
            onClick={() => {
              const el = box.current!;
              const pos = el.selectionStart ?? draft.length;
              const pre = draft.slice(0, pos);
              const insert = (pre && !/\s$/.test(pre) ? " " : "") + "@";
              onDraft(pre + insert + draft.slice(pos), pos + insert.length);
              requestAnimationFrame(() => {
                el.focus();
                el.setSelectionRange(pos + insert.length, pos + insert.length);
              });
            }}
          >
            @
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <span className="composer-hint">
            Enter to send, Shift+Enter for a new line
          </span>
          <Button
            type="submit"
            busy={sending}
            disabled={!draft.trim() && !pending.length}
          >
            Send
          </Button>
        </div>
      </form>
      {dragging && <div className="drop-overlay">Drop files to attach</div>}
    </div>
  );
}
