import DelusionGenerator from "./DelusionGenerator";
import DelusionLevels from "./DelusionLevels";
import DelusionTest from "./DelusionTest";
import ExamCountdown from "./ExamCountdown";
import { CertificateGenerator, DustOMeter, ExamEightBall, ParodyQuiz } from "./toys/LazyTools";
import ToolFrame from "./toys/ToolFrame";
import ToolTabs, { type Tool } from "./ToolTabs";
import { EXAM_YEAR, EXAMS_2027 } from "@/lib/exam-dates";

// Built here, on the server, so the list keeps one identity for the tabs' effect.
// First row is about you, second row is about the exam.
const TOOLS: Tool[] = [
  { id: "test", name: "Delusion Test", hint: "5 questions. Zero science.", panel: <DelusionTest /> },
  { id: "student-quiz", name: "Twin Quiz", hint: "Student Edition. 7 questions.", panel: <ParodyQuiz /> },
  { id: "levels", name: "Delusion Levels", hint: "Rate yourself. Honestly.", panel: <DelusionLevels /> },
  { id: "generator", name: "Delusion-O-Matic", hint: "Your next lie, generated.", panel: <DelusionGenerator /> },
  {
    id: "certificate",
    name: "Certificate",
    hint: "Certificate of Delusion.",
    panel: (
      <ToolFrame id="certificate" title="Certificate of Delusion">
        <CertificateGenerator />
      </ToolFrame>
    ),
  },
  {
    id: "eight-ball",
    name: "Magic 8 Ball",
    hint: "Will it come out?",
    panel: (
      <ToolFrame id="eight-ball" title="Will it come out?">
        <ExamEightBall />
      </ToolFrame>
    ),
  },
  {
    id: "dust-o-meter",
    name: "Dust-O-Meter",
    hint: "How dusty is your TYS?",
    panel: (
      <ToolFrame id="dust-o-meter" title="TYS Dust-O-Meter">
        <DustOMeter />
      </ToolFrame>
    ),
  },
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
        <p className="mt-4 max-w-lg text-lg">Eight ways to feel prepared without preparing.</p>
        <ToolTabs tools={TOOLS} />
      </div>
    </section>
  );
}
