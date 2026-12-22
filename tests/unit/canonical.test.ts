import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { absoluteUrl } from "@/lib/seo";
import { homeUrl } from "@/lib/site";

// www.gradedelusion.tech redirects to the apex, so every address we publish must be the apex one.
const APEX = "https://gradedelusion.tech";
const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");

describe("canonical host", () => {
  it("builds canonical URLs on the apex domain", () => {
    expect(homeUrl).toBe(`${APEX}/`);
    expect(absoluteUrl("/exam-memes")).toBe(`${APEX}/exam-memes`);
  });

  it("lists only apex URLs in the sitemap and robots.txt", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(urls.length).toBeGreaterThan(10);
    expect(urls.filter((url) => !url.startsWith(`${APEX}/`))).toEqual([]);
    expect(robots().sitemap).toBe(`${APEX}/sitemap.xml`);
  });

  it("never links the www host in llms.txt or the README", () => {
    expect(read("public/llms.txt")).not.toContain("www.gradedelusion.tech");
    expect(read("README.md")).not.toContain("www.gradedelusion.tech");
  });
});

describe("llms.txt", () => {
  it("lists the live tools and no longer calls the site a beta", () => {
    const text = read("public/llms.txt");
    for (const tool of ["Twin Quiz", "Dust-O-Meter", "Certificate of Delusion", "Will It Come Out"]) expect(text).toContain(tool);
    expect(text).not.toMatch(/public beta/i);
  });
});
