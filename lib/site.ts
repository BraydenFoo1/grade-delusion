// Central place for brand copy and links.
// TODO: replace remaining placeholder URLs (site url, Grade Solution) before launch.
export const site = {
  // Preferred site name for Google Search / link previews. Visible branding keeps the ™.
  name: "Grade Delusion",
  alternateName: "Grade Delusion™",
  tagline: "All students only have delusions.",
  // Home page <title>, og:title and twitter:title. Kept under ~60 characters so Google shows it in full.
  homeTitle: "Grade Delusion | Student Memes & Delusions",
  description:
    "Grade Delusion is a student meme, humour and interactive entertainment project: student memes, a delusion generator and a very unscientific delusion test.",
  url: "https://gradedelusion.tech",
  handle: "@gradedelusion",
  email: "gradedelusion.sg@gmail.com",
  gradeSolutionName: "Grade Solution Learning Centre",
  gradeSolutionUrl: "https://gradesolution.com.sg",
  // Offered once, on the Student Edition quiz result.
  gradeSolutionQuizUrl: "https://quiz.gradesolution.com.sg/questions?utm_source=gradedelusion&utm_medium=quiz_result",
  socials: {
    instagram: "https://www.instagram.com/gradedelusion/",
    youtube: "https://youtube.com/@gradesolutionsg",
    facebook: "https://www.facebook.com/profile.php?id=61595322110945",
  },
} as const;

/** Canonical home page URL (with trailing slash), used everywhere the home page is referenced. */
export const homeUrl = `${site.url}/`;

// Shown in the footer and legal pages. Empty fields are hidden automatically.
// TODO: fill in Grade Solution's registered details before launch.
export const business = {
  legalName: "Grade Solution",
  uen: "", // e.g. "202312345K"
  address: "", // registered business address (optional)
  dpoEmail: site.email, // data protection contact required under Singapore's PDPA
  country: "Singapore",
} as const;

export const legal = {
  lastUpdated: "24 December 2026",
  /**
   * Machine-readable version of the Terms and the Privacy Policy (they share one "last updated" date). Written to the
   * audit log when a person accepts them, so there is a record of WHICH wording was accepted. Change it together with
   * `lastUpdated` (a test pins that the two agree).
   */
  version: "2026-12-24",
  privacy: "/privacy",
  terms: "/terms",
  /**
   * The public-beta wording on the Privacy and Terms pages is a DRAFT. It is NOT shown while this is false, so the
   * pages stay exactly as they were. Set it to true only after the wording has been reviewed by a qualified person
   * (and update `lastUpdated`). A test pins it to false so it cannot be flipped by accident.
   */
  betaWordingApproved: false,
} as const;

// Absolute paths, so the same menu works on the home page, content pages and legal pages.
export const navLinks = [
  { href: "/#top", label: "Home" },
  { href: "/#feed", label: "Memes" },
  { href: "/#tools", label: "Tools" },
  { href: "/community", label: "Community" },
  { href: "/#what", label: "About" },
] as const;

export const slogans = [
  "100% confidence. 0% evidence.",
  "Dream big. Study later.",
  "Think you got an A? DELUSION.",
  "Academic confidence, questionable results.",
  "Your grades may vary. Your delusion won't.",
  "Where academic confidence meets academic reality.",
  "Mr Jerry is probably responsible.",
] as const;
