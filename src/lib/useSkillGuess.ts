import { useEffect, useState } from "react";
import { guessSkill } from "../../shared/skills";
import { api } from "./api";

export interface SkillGuess {
  skill: string;
  confidence: number;
  source: "model" | "rules" | "none";
}

/** Ask the server's classifier while the user types; keyword rules fill in meanwhile. */
export function useSkillGuess(title: string): SkillGuess {
  const local = (t: string): SkillGuess => {
    const skill = guessSkill(t);
    return {
      skill,
      confidence: 0,
      source: skill === "Any skill" ? "none" : "rules",
    };
  };
  const [guess, setGuess] = useState<SkillGuess>(() => local(title));
  useEffect(() => {
    const t = title.trim();
    setGuess(local(t));
    if (t.length < 3) return;
    let live = true;
    const timer = setTimeout(() => {
      api<SkillGuess>(`/skills/suggest?title=${encodeURIComponent(t)}`)
        .then((g) => live && setGuess(g))
        .catch(() => {});
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [title]);
  return guess;
}

export function guessLabel(g: SkillGuess) {
  if (g.skill === "Any skill") return "";
  return g.source === "model"
    ? `${g.skill} · ${Math.round(g.confidence * 100)}%`
    : g.skill;
}
