import DelusionGenerator from "./DelusionGenerator";
import DelusionLevels from "./DelusionLevels";
import DelusionTest from "./DelusionTest";
import ExamCountdown from "./ExamCountdown";
import ToolTabs, { type Tool } from "./ToolTabs";
import { EXAM_YEAR, EXAMS_2027 } from "@/lib/exam-dates";

// Built here, on the server, so the list keeps one identity for the tabs' effect.
const TOOLS: Tool[] = [
  { id: "test", name: "Delusion Test", hint: "5 questions. Zero science.", panel: <DelusionTest /> },
  { id: "generator", name: "Delusion-O-Matic", hint: "Your next lie, generated.", panel: <DelusionGenerator /> },
  { id: "levels", name: "Delusion Levels", hint: "Rate yourself. Honestly.", panel: <DelusionLevels /> },
  {
    id: "countdown",
    name: "Exam Countdown",
    hint: EXAMS_2027.some((e) => e.official) ? `PSLE, SEC and A-Level ${EXAM_YEAR}.` : "Dates not announced yet.",
    panel: <ExamCountdown />,
  },
];

export default function ToolsSection() {
  return (
    <section id="tools" aria-labelledby="tools-title" className="bg-paper py-14 sm:py-20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <h2 id="tools-title" className="section-title">
          Pick your <span className="hl">delusion</span>
        </h2>
        <p className="mt-4 max-w-lg text-lg">Four ways to feel prepared without preparing.</p>
        <ToolTabs tools={TOOLS} />
      </div>
    </section>
  );
}
