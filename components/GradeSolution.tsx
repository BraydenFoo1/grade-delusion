import Reveal from "./ui/Reveal";
import { site } from "@/lib/site";

const rows = [
  ["Helps you work on your grades", "Predicts your grades (wrongly)"],
  ["Study plans", "“I'll start tomorrow” plans"],
  ["Tuition & study support", "Memes & emotional support"],
  ["Tackles the problem", "Is the problem"],
];

export default function GradeSolution() {
  return (
    <section id="about" aria-labelledby="about-title" className="border-t-[3px] border-ink bg-paper py-12">
      <div className="mx-auto grid max-w-5xl gap-8 px-4 sm:px-6 lg:grid-cols-2 lg:gap-12">
        <Reveal>
          <h2 id="about-title" className="font-display text-2xl uppercase leading-tight">
            Yes, we have a serious <span className="font-hand normal-case">(sort of)</span> side.
          </h2>
          <p className="mt-3 leading-relaxed">
            Grade Delusion is the student meme and culture project of <b>{site.gradeSolutionName}</b>. It isn&apos;t a
            tuition centre: Grade Delusion is just for laughs, and Grade Solution provides the actual academic support.
          </p>
          <a
            href={site.gradeSolutionUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-block py-2 font-bold underline underline-offset-4"
          >
            Visit Grade Solution <span aria-hidden>↗</span>
          </a>
        </Reveal>

        <Reveal delay={150}>
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Grade Solution versus Grade Delusion</caption>
            <thead>
              <tr className="border-b-2 border-ink font-bold">
                <th scope="col" className="w-1/2 py-2 pr-3">
                  Grade Solution
                </th>
                <th scope="col" className="w-1/2 py-2">
                  Grade Delusion™
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([a, b]) => (
                <tr key={a} className="border-b border-ink/20">
                  <td className="py-2 pr-3">{a}</td>
                  <td className="py-2">{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Reveal>
      </div>
    </section>
  );
}
