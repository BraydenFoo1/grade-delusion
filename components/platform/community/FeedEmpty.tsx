import type { ReactNode } from "react";

/**
 * The feed's empty and no-match states. A speech bubble from an empty avatar ("someone is about to say
 * something"), borrowing the marketing site's bubble vocabulary. Presentation only.
 */
export default function FeedEmpty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <section aria-labelledby="feed-empty-title" className="pt-2">
      <div className="pf-bubble">
        <h2 id="feed-empty-title" className="font-display text-[clamp(2rem,3.4vw,2.75rem)] uppercase leading-[0.95] text-balance">
          {title}
        </h2>
        {children ? <div className="pf-muted mt-3 max-w-[42ch] text-[1.0625rem]">{children}</div> : null}
        {action ? <div className="mt-5">{action}</div> : null}
        {/* A red-pen question mark in the corner: the one flourish here. Decorative. */}
        <span aria-hidden className="pf-scribble">
          ?
        </span>
      </div>
      <span aria-hidden className="ml-5 mt-8 grid size-11 place-items-center rounded-full border-2 border-(--pf-ink) bg-(--sun) font-display text-xl leading-none text-(--pf-ink)">
        ?
      </span>
    </section>
  );
}
