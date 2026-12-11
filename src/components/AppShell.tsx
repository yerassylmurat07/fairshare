import { Help, Menu, Plus, Settings } from "./icons";
import { useState, type ReactNode } from "react";
import type { Workspace, ProjectState } from "../../shared/types";
import { Avatar, Brand } from "./ui";
export function AppShell({
  workspace,
  state,
  view,
  children,
  onProject,
  onView,
  onInvite,
  onNewProject,
  onLogout,
  onHelp,
  onChangePassword,
  onCreateTask,
}: {
  workspace: Workspace;
  state: ProjectState | null;
  view: "project" | "mine" | "calendar";
  children: ReactNode;
  onProject: (id: string) => void;
  onView: (v: "project" | "mine" | "calendar") => void;
  onInvite: () => void;
  onNewProject: () => void;
  onLogout: () => void;
  onHelp: () => void;
  onChangePassword: () => void;
  onCreateTask?: () => void;
}) {
  const [mobile, setMobile] = useState(false);
  const choose = (id: string) => {
    onProject(id);
    setMobile(false);
  };
  return (
    <div className="app-shell">
      <aside className={"sidebar" + (mobile ? " mobile-open" : "")}>
        <Brand />
        {onCreateTask && (
          <button
            className="create-button"
            onClick={() => {
              onCreateTask();
              setMobile(false);
            }}
          >
            <Plus size={22} className="create-plus" />
            {view === "calendar" ? "Create" : "New task"}
          </button>
        )}
        <nav aria-label="Main navigation">
          <button
            className={view === "project" ? "selected" : ""}
            onClick={() => {
              onView("project");
              setMobile(false);
            }}
          >
            My projects
          </button>
          <button
            className={view === "mine" ? "selected" : ""}
            onClick={() => {
              onView("mine");
              setMobile(false);
            }}
          >
            My tasks
          </button>
          <button
            className={view === "calendar" ? "selected" : ""}
            onClick={() => {
              onView("calendar");
              setMobile(false);
            }}
          >
            Calendar
          </button>
        </nav>
        <div className="project-heading">
          <span>Projects</span>
          <button
            className="icon-button"
            aria-label="Create project"
            title="Create project"
            onClick={onNewProject}
          >
            <Plus size={17} />
          </button>
        </div>
        <div className="project-list">
          {workspace.projects.map((p) => (
            <button
              key={p.id}
              className={
                p.id === state?.project.id && view === "project"
                  ? "selected"
                  : ""
              }
              onClick={() => choose(p.id)}
            >
              <span className="project-dot" />
              {p.name}
            </button>
          ))}
        </div>
        <div className="sidebar-user">
          <Avatar user={workspace.user} />
          <div>
            <strong>{workspace.user.name}</strong>
          </div>
          <button
            className="icon-button"
            aria-label="Sign out"
            title="Sign out"
            onClick={onLogout}
          >
            Sign out
          </button>
        </div>
      </aside>
      {mobile && (
        <button
          className="mobile-scrim"
          aria-label="Close menu"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="app-main">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="Open menu"
            onClick={() => setMobile(true)}
          >
            <Menu />
          </button>
          <div className="breadcrumbs">
            <strong>
              {view === "mine"
                ? "My tasks"
                : view === "calendar"
                  ? "Calendar"
                  : state?.project.name || "Loading"}
            </strong>
          </div>
          <div className="topbar-right">
            <button
              className="icon-button round"
              aria-label="How it works"
              title="How it works"
              onClick={onHelp}
            >
              <Help size={22} />
            </button>
            <button
              className="icon-button round"
              aria-label="Change password"
              title="Change password"
              onClick={onChangePassword}
            >
              <Settings size={22} />
            </button>
            {state?.role === "leader" && (
              <button className="pill-outline" onClick={onInvite}>
                Invite
              </button>
            )}
            <div className="avatar-group">
              {state?.members.slice(0, 4).map((m) => (
                <Avatar key={m.id} user={m} small />
              ))}
            </div>
          </div>
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}
