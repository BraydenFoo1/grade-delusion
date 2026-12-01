import type { ReactNode } from "react";
import { site } from "@/lib/site";
import Icon from "../Icon";

// Plain statements already made on the Privacy page ("The short version"); nothing here is a new claim.
const FACTS = ["A human moderator reads every post before it appears.", "Your e-mail address stays private.", "For students aged 13 and over."];

/**
 * Layout used by every auth screen: the form on the left, a calm brand panel on the right (large screens only).
 * Only presentation lives here; each screen's form, fields and server calls are unchanged.
 */
export default function AuthCard({ title, intro, children, footer }: { title: string; intro?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] items-start gap-10 lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] lg:gap-16">
      <div>
        <h1 className="pf-title">{title}</h1>
        {intro ? <p className="pf-muted mt-3 text-[1.0625rem]">{intro}</p> : null}
        <div className="pf-card pf-feature mt-8 p-5 sm:p-7">{children}</div>
        {footer ? <p className="pf-muted mt-6 text-[0.9375rem]">{footer}</p> : null}
      </div>

      <aside aria-label="About Grade Delusion" className="hidden rounded-xl bg-(--sun) p-9 text-(--pf-ink) lg:sticky lg:top-24 lg:block">
        <p className="font-display text-[2.75rem] uppercase leading-[0.95] text-balance">{site.tagline}</p>
        <ul className="mt-8 space-y-3 text-[1.0625rem] font-semibold">
          {FACTS.map((fact) => (
            <li key={fact} className="flex gap-3">
              <Icon name="check" size={20} className="mt-0.5 shrink-0" />
              <span>{fact}</span>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
