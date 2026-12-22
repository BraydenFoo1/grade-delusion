import Reveal from "./ui/Reveal";
import { Note } from "./eggs/Decor";
import { exploreLinks, pages } from "@/lib/content";

/** Homepage discovery section linking to the content pages. */
export default function ExploreSection() {
  return (
    <section id="explore" aria-labelledby="explore-title" className="bg-paper py-14 sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <Reveal>
          <h2 id="explore-title" className="section-title">
            Enter the <span className="hl">delusion</span>
          </h2>
          <p className="mt-4 max-w-xl text-lg">
            Six rabbit holes of student chaos. Pick one. Your revision can wait. (It can’t.)
          </p>
        </Reveal>

        <ul className="mt-8 grid border-t-[3px] border-ink sm:grid-cols-2 sm:gap-x-10">
          {exploreLinks.map((l) => (
            <li key={l.path} className="border-b-2 border-ink/20">
              <a href={l.path} className="group flex items-start gap-4 py-4 hover:bg-sun">
                <span className="text-2xl" aria-hidden>
                  {l.emoji}
                </span>
                <span className="flex-1">
                  <span className="block font-display text-xl uppercase leading-tight">{l.label}</span>
                  <span className="mt-1 block leading-snug">{l.blurb}</span>
                </span>
                <span className="text-xl transition-transform group-hover:translate-x-1" aria-hidden>
                  →
                </span>
              </a>
            </li>
          ))}
        </ul>

        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
          <a href={pages.blog.path} className="brutal-btn bg-sun text-ink">
            Read the delusion blog <span aria-hidden>→</span>
          </a>
          <Note className="text-xl">(this counts as revision. it does not.)</Note>
        </div>
      </div>
    </section>
  );
}
