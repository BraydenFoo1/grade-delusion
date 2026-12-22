import type { ReactNode } from "react";

/** Heading and card shared by the small browser toys, matching the other tools. */
export default function ToolFrame({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="relative max-w-3xl">
      <h3 id={`${id}-title`} className="font-display text-3xl uppercase leading-none sm:text-4xl">
        {title}
      </h3>
      <p className="mt-3 text-lg">Strictly for entertainment. Runs in your browser. We don’t see or keep anything you type.</p>
      <div className="mt-6 rounded-[2rem] border-[3px] border-ink bg-paper p-5 shadow-[10px_10px_0_var(--ink)] sm:p-8">
        {children}
      </div>
    </section>
  );
}
