import { useEffect, useState } from "preact/hooks";
import { db } from "./db";
import type { AnswerSet } from "./types";

/** Loads all answer sets; call reload() after creating/deleting one. */
export function useAnswerSets() {
  const [sets, setSets] = useState<AnswerSet[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = () => {
    setLoading(true);
    db.listAnswerSets().then((s) => {
      s.sort((a, b) => b.createdAt - a.createdAt);
      setSets(s);
      setLoading(false);
    });
  };

  useEffect(reload, []);

  return { sets, loading, reload };
}
