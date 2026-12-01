import type { Metadata } from "next";
import Link from "next/link";
import Logo from "@/components/Logo";

export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: false } };

/** Any address that matches no page. (Missing posts and profiles use the platform's own not-found screen.) */
export default function NotFound() {
  return (
    <div className="dots min-h-dvh bg-sun text-ink">
      <header className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
        <Logo href="/" />
      </header>
      <main id="main" className="mx-auto max-w-5xl px-4 pb-20 pt-12 sm:px-6 sm:pt-20">
        <p className="relative inline-block font-display text-[clamp(5rem,16vw,11rem)] leading-none">
          404
          {/* A red-pen circle: the one flourish on this page. Decorative. */}
          <svg aria-hidden viewBox="0 0 300 140" preserveAspectRatio="none" className="pointer-events-none absolute -inset-x-5 -inset-y-3 h-[calc(100%+1.5rem)] w-[calc(100%+2.5rem)] overflow-visible">
            <path
              d="M150 6 C 60 4 6 34 10 72 C 14 112 90 134 160 130 C 248 126 296 98 290 62 C 284 26 214 8 128 12"
              fill="none"
              stroke="#c4202c"
              strokeWidth="5"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </p>
        <h1 className="mt-8 font-display text-[clamp(2rem,5vw,3.25rem)] uppercase leading-none text-balance">That page is out of syllabus</h1>
        <p className="mt-4 max-w-[46ch] text-[1.0625rem] font-medium">
          We couldn&apos;t find it. The link might have a typo, or the page has moved.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/" className="brutal-btn bg-ink text-sun" style={{ ["--btn-shadow" as string]: "var(--paper)" }}>
            Back to the home page
          </Link>
          <Link href="/community" className="brutal-btn bg-paper text-ink">
            Browse the community
          </Link>
        </div>
      </main>
    </div>
  );
}
