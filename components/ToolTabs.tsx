"use client";

import { useEffect, useState, type ReactNode } from "react";
import { handleTabKeys } from "./toys/shared";
import { cn } from "@/lib/utils";

export const TOOL_IDS = [
  "test",
  "student-quiz",
  "levels",
  "generator",
  "certificate",
  "eight-ball",
  "dust-o-meter",
  "countdown",
] as const;
type ToolId = (typeof TOOL_IDS)[number];

const isToolId = (value: string): value is ToolId => (TOOL_IDS as readonly string[]).includes(value);

export type Tool = { id: ToolId; name: string; hint: string; panel: ReactNode };

/** One tool at a time. The address hash (/#generator) picks the tool, so links and back/forward work.
 *  Every panel stays mounted, so a half-finished test is still there when you come back to it. */
export default function ToolTabs({ tools }: { tools: Tool[] }) {
  const [active, setActive] = useState<ToolId>(tools[0].id);

  useEffect(() => {
    const fromHash = () => window.location.hash.slice(1);
    const sync = () => {
      const hash = fromHash();
      if (isToolId(hash)) setActive(hash);
      else if (!hash) setActive(tools[0].id);
    };
    // A link or the first load: the browser cannot scroll to a panel that was still hidden, so do it here.
    const reveal = () => {
      sync();
      if (isToolId(fromHash())) requestAnimationFrame(() => document.getElementById("tool-tabs")?.scrollIntoView());
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", reveal);
      window.removeEventListener("popstate", sync);
    };
  }, [tools]);

  // Clicks add a history entry. Arrow keys only rewrite it, so holding an arrow does not bury the back button.
  const select = (id: ToolId, mode: "push" | "replace") => {
    setActive(id);
    if (window.location.hash !== `#${id}`) window.history[`${mode}State`](null, "", `#${id}`);
  };

  return (
    <>
      <div id="tool-tabs" role="tablist" aria-label="Pick a tool" className="mt-6 grid grid-cols-2 gap-2 sm:mt-8 sm:gap-3 lg:grid-cols-4">
        {tools.map((tool, i) => {
          const on = tool.id === active;
          return (
            <button
              key={tool.id}
              id={`tool-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`tool-panel-${i}`}
              tabIndex={on ? 0 : -1}
              onClick={() => select(tool.id, "push")}
              onKeyDown={(e) => handleTabKeys(e, i, tools.length, (next) => select(tools[next].id, "replace"), "tool")}
              className={cn(
                "flex min-h-12 flex-col justify-center rounded-xl border-[3px] border-ink px-3 py-2 text-left transition-[background-color,box-shadow,translate] duration-150 sm:min-h-20 sm:rounded-2xl sm:p-4",
                on
                  ? "translate-y-1 bg-ink text-sun"
                  : "bg-paper shadow-[0_4px_0_var(--ink)] hover:bg-sun",
              )}
            >
              <span className="font-display text-base uppercase leading-tight sm:text-xl">{tool.name}</span>
              <span className={cn("mt-1 hidden text-sm leading-snug sm:block", on ? "text-paper" : "text-ink/70")}>{tool.hint}</span>
            </button>
          );
        })}
      </div>

      {tools.map((tool, i) => (
        <div
          key={tool.id}
          id={`tool-panel-${i}`}
          role="tabpanel"
          aria-labelledby={`tool-tab-${i}`}
          hidden={tool.id !== active}
          className="mt-10"
        >
          {tool.panel}
        </div>
      ))}
    </>
  );
}
