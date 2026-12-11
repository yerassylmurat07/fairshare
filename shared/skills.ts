export const SKILLS = [
  "Any skill",
  "Architecture",
  "Backend",
  "Frontend",
  "Testing",
  "Documentation",
  "Databases",
] as const;
export type Skill = (typeof SKILLS)[number];

// Words students actually type in task titles, so the skill can be filled in
// for them. Checked in order: the first match wins.
const HINTS: [Skill, RegExp][] = [
  ["Testing", /\b(test|tests|testing|qa|bug|bugs|e2e|unit)\b/i],
  [
    "Databases",
    /\b(db|database|databases|sql|schema|table|tables|query|queries|postgres|migration)\b/i,
  ],
  [
    "Frontend",
    /\b(ui|ux|frontend|front-end|screen|screens|page|pages|interface|css|react|layout|button|form|design)\b/i,
  ],
  [
    "Backend",
    /\b(api|backend|back-end|server|endpoint|endpoints|auth|login|route|routes|service)\b/i,
  ],
  [
    "Architecture",
    /\b(architecture|diagram|diagrams|module|modules|structure|plan the system|system design)\b/i,
  ],
  [
    "Documentation",
    /\b(doc|docs|documentation|report|readme|slides|presentation|essay|write-?up|summary|poster|video)\b/i,
  ],
];

export function guessSkill(title: string): Skill {
  return HINTS.find(([, re]) => re.test(title))?.[0] ?? "Any skill";
}
