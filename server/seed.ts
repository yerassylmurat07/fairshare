import { randomUUID } from "node:crypto";
import type { Database } from "./db.js";
import { currentWeek, weekEnd, passwordHash, initials } from "./security.js";
import { zonedTime } from "./ical.js";
import type { Sql } from "./db.js";
export const DEMO_EMAIL = "yerassyl@fairshare.demo";
export async function seed(db: Database) {
  const password = await passwordHash("FairShare-demo-2026!");
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(4133002)");
    const existing = await tx.query("SELECT id FROM users WHERE email=$1", [
      DEMO_EMAIL,
    ]);
    const team = randomUUID(),
      project = randomUUID(),
      milestone = randomUUID(),
      second = randomUUID();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const profiles = [
      [
        "Yerassyl Murat",
        DEMO_EMAIL,
        "#039be5",
        ["Architecture", "Backend"],
        ["Testing"],
        12,
      ],
      [
        "Suusar Tursunbekova",
        "suusar@fairshare.demo",
        "#0b8043",
        ["Frontend", "Testing"],
        ["Backend"],
        8,
      ],
      [
        "Sezim Kamchieva",
        "sezim@fairshare.demo",
        "#f4511e",
        ["Documentation", "Databases"],
        ["Frontend"],
        6,
      ],
    ] as const;
    if (existing.rows.length) {
      // Keep the shared demo accounts on the current avatar palette.
      for (const [, email, color] of profiles)
        await tx.query("UPDATE users SET color=$1 WHERE email=$2", [
          color,
          email,
        ]);
      await seedCalendar(tx);
      return;
    }
    await tx.query("INSERT INTO teams(id,name) VALUES($1,$2)", [
      team,
      "Team FairShare",
    ]);
    for (let i = 0; i < profiles.length; i++) {
      const [name, email, color, skills, learningSkills, hours] = profiles[i];
      await tx.query(
        "INSERT INTO users(id,name,email,password_hash,initials,color,skills,learning_skills) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          ids[i],
          name,
          email,
          password,
          initials(name),
          color,
          [...skills],
          [...learningSkills],
        ],
      );
      await tx.query(
        "INSERT INTO memberships(team_id,user_id,role) VALUES($1,$2,$3)",
        [team, ids[i], i === 0 ? "leader" : "member"],
      );
      await tx.query(
        "INSERT INTO availability(user_id,week_start,hours) VALUES($1,$2,$3)",
        [ids[i], currentWeek(), hours],
      );
    }
    await tx.query(
      "INSERT INTO projects(id,team_id,name,course) VALUES($1,$2,$3,$4)",
      [project, team, "Software Engineering", "ISE4133"],
    );
    await tx.query(
      "INSERT INTO milestones(id,project_id,title,due_date,week_start) VALUES($1,$2,$3,$4,$5)",
      [
        milestone,
        project,
        "First working prototype",
        weekEnd(currentWeek()),
        currentWeek(),
      ],
    );
    await tx.query(
      "INSERT INTO projects(id,team_id,name,course) VALUES($1,$2,$3,$4)",
      [second, team, "Databases", "CS Database"],
    );
    await tx.query(
      "INSERT INTO milestones(id,project_id,title,due_date,week_start) VALUES($1,$2,$3,$4,$5)",
      [
        randomUUID(),
        second,
        "Course project schema",
        weekEnd(currentWeek()),
        currentWeek(),
      ],
    );
    const tasks = [
      [
        "Plan the architecture",
        "Modules, links and system boundaries",
        "Open the project README and sketch the three main modules.",
        "Architecture diagram with the reasons for each decision.",
        4,
        "Architecture",
        0,
        "planned",
        null,
      ],
      [
        "Implement the API",
        "Routes for projects and tasks",
        "Create GET /projects and check the response in the browser.",
        "Working routes and sample requests.",
        6,
        "Backend",
        0,
        "planned",
        null,
      ],
      [
        "Write tests",
        "Cover the main flow",
        "Write the scenario: create a task → allocate → complete.",
        "Tests for the main flow and errors.",
        3,
        "Testing",
        1,
        "planned",
        null,
      ],
      [
        "Build the interface",
        "Task board and workload screen",
        "Create the TaskCard component and connect it to the API.",
        "A working board with three statuses.",
        5,
        "Frontend",
        1,
        "in_progress",
        null,
      ],
      [
        "Prepare the presentation",
        "Show the team scenario",
        "Make the first slide: user, problem, solution.",
        "A presentation with a product demo.",
        2,
        "Documentation",
        2,
        "in_progress",
        "I need an example of the presentation structure.",
      ],
      [
        "Design the database",
        "Entities and data constraints",
        "List the User, Team, Project and Task entities.",
        "ER diagram and SQL schema.",
        2,
        "Databases",
        2,
        "done",
        null,
      ],
    ];
    for (const t of tasks)
      await tx.query(
        "INSERT INTO tasks(id,project_id,milestone_id,title,goal,first_step,deliverable,estimate,skill,assignee_id,status,help_reason,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [
          randomUUID(),
          project,
          milestone,
          t[0],
          t[1],
          t[2],
          t[3],
          t[4],
          t[5],
          ids[Number(t[6])],
          t[7],
          t[8],
          t[7] === "done"
            ? "Sample result: the ER diagram and data schema are ready."
            : "",
        ],
      );
    await seedCalendar(tx);
  });
}

// A believable student week so the calendar opens with something in it.
// Times are in Seoul, where the demo team studies.
const DEMO_WEEK: Record<
  string,
  [
    kind: string,
    title: string,
    day: number,
    from: string,
    to: string,
    room: string,
    weekly: boolean,
  ][]
> = {
  [DEMO_EMAIL]: [
    ["class", "Software Engineering", 0, "10:30", "12:00", "Hi-Tech 301", true],
    ["class", "Software Engineering", 2, "10:30", "12:00", "Hi-Tech 301", true],
    ["class", "Databases", 1, "13:30", "15:00", "Hi-Tech 512", true],
    ["class", "Databases", 3, "13:30", "15:00", "Hi-Tech 512", true],
    ["todo", "Draft the architecture section", 4, "16:00", "17:00", "", false],
    ["event", "Team sync", 2, "18:00", "18:45", "Library room 4", false],
  ],
  "suusar@fairshare.demo": [
    ["class", "Computer Networks", 0, "13:00", "14:30", "", true],
    ["class", "Computer Networks", 2, "13:00", "14:30", "", true],
  ],
  "sezim@fairshare.demo": [
    ["class", "Statistics", 1, "09:00", "10:30", "", true],
    ["class", "Statistics", 3, "09:00", "10:30", "", true],
  ],
};

async function seedCalendar(tx: Sql) {
  const [y, m, d] = currentWeek().split("-").map(Number); // Monday
  for (const [email, entries] of Object.entries(DEMO_WEEK)) {
    const user = await tx.query<{ id: string; n: number }>(
      "SELECT u.id,(SELECT count(*)::int FROM calendar_items c WHERE c.user_id=u.id) AS n FROM users u WHERE email=$1",
      [email],
    );
    if (!user.rows[0] || user.rows[0].n > 0) continue;
    for (const [kind, title, day, from, to, room, weekly] of entries) {
      const at = (t: string) => {
        const [h, mi] = t.split(":").map(Number);
        return zonedTime(y, m, d + day, h, mi, 0, "Asia/Seoul");
      };
      await tx.query(
        "INSERT INTO calendar_items(id,user_id,kind,title,location,starts_at,ends_at,weekly,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'demo')",
        [
          randomUUID(),
          user.rows[0].id,
          kind,
          title,
          room,
          at(from),
          at(to),
          weekly,
        ],
      );
    }
  }
}
