import { useEffect, useMemo, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import type { Project } from "../../domain/content/project";
import { defaultBoardQuery, parseBoardQuery, selectBoardProjects, type BoardQuery } from "../features/content-board";

const PAGE = 12;

/** How the content board is filtered and paged. Kept here so it survives a visit to another screen. */
export function useBoardView(mode: DashboardBridge["mode"], projects: Project[]) {
  const [query, setQuery] = useState<BoardQuery>(() => {
    try {
      const saved = parseBoardQuery(JSON.parse(localStorage.getItem(`reels-board-view-v1:${mode}`) ?? "null"));
      return { ...defaultBoardQuery, sort: saved.sort, view: saved.view };
    } catch {
      return { ...defaultBoardQuery };
    }
  });
  const [limit, setLimit] = useState(PAGE);
  const change = (value: BoardQuery) => {
    setQuery(value);
    setLimit(PAGE);
  };
  useEffect(() => {
    try {
      localStorage.setItem(`reels-board-view-v1:${mode}`, JSON.stringify(query));
    } catch {
      /* View controls remain usable when local storage is unavailable. */
    }
  }, [query, mode]);
  const matching = useMemo(() => selectBoardProjects(projects, query), [projects, query]);
  return {
    query,
    change,
    projects: matching,
    limit,
    /** How many cards the next page adds. */
    nextPage: Math.min(PAGE, matching.length - limit),
    showMore: () => setLimit((value) => value + PAGE),
  };
}
