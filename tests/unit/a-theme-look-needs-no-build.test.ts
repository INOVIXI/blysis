/**
 * A change to a theme's look shows on the next page load, with no build.
 *
 * The stylesheet was compiled into the site's bundle, so moving a margin
 * meant a production build of the whole site, about thirteen minutes on a
 * small VPS, while the file itself needed no compiler. It is read from the
 * theme's folder when a page asks for it now (`src/core/lib/theme-files.ts`).
 * What that route hands out has to stay narrow: the theme's own stylesheet,
 * scoped, and the pictures and fonts it points at, never its code or a file
 * outside its folder.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "theme-files-"));
const THEME_DIR = path.join(ROOT, "src/themes/sample");

vi.mock("@/core/lib/runtime-paths", async (load) => ({
    ...(await load<typeof import("@/core/lib/runtime-paths")>()),
    PROJECT_ROOT: ROOT,
}));
vi.mock("@/core/generated/theme-registry", () => ({
    themeRegistry: { sample: { id: "sample", stylesheet: "theme.css" } },
}));

const { readThemeFile } = await import("@/core/lib/theme-files");

beforeAll(() => {
    fs.mkdirSync(path.join(THEME_DIR, "pictures"), { recursive: true });
    fs.mkdirSync(path.join(THEME_DIR, "components"), { recursive: true });
    fs.writeFileSync(path.join(THEME_DIR, "theme.css"), ".card { color: red; }");
    fs.writeFileSync(path.join(THEME_DIR, "pictures/hero.webp"), "RIFF");
    fs.writeFileSync(path.join(THEME_DIR, "components/Footer.tsx"), "export default 1;");
    fs.writeFileSync(path.join(THEME_DIR, "theme.json"), "{}");
    fs.writeFileSync(path.join(ROOT, "secret.webp"), "outside");
});

afterAll(() => {
    fs.rmSync(ROOT, { recursive: true, force: true });
});

describe("a theme's files, served from its folder", () => {
    it("hands out the stylesheet scoped to its theme", async () => {
        const file = await readThemeFile("sample", "theme.css");
        expect(file?.contentType).toMatch(/^text\/css/);
        expect(file?.body.toString()).toContain('[data-theme="sample"] .card');
    });

    it("shows an edit to the stylesheet on the next request", async () => {
        const before = await readThemeFile("sample", "theme.css");
        const target = path.join(THEME_DIR, "theme.css");
        fs.writeFileSync(target, ".card { color: rebeccapurple; padding: 1px; }");
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(target, later, later);
        const after = await readThemeFile("sample", "theme.css");
        expect(after?.body.toString()).toContain("rebeccapurple");
        expect(after?.etag).not.toBe(before?.etag);
    });

    it("hands out a picture the stylesheet points at", async () => {
        const file = await readThemeFile("sample", "pictures/hero.webp");
        expect(file?.contentType).toBe("image/webp");
    });

    it("refuses the theme's code and its manifest", async () => {
        expect(await readThemeFile("sample", "components/Footer.tsx")).toBeNull();
        expect(await readThemeFile("sample", "theme.json")).toBeNull();
    });

    it("refuses a path that leaves the theme's folder", async () => {
        expect(await readThemeFile("sample", "../../../secret.webp")).toBeNull();
        expect(await readThemeFile("sample", "/etc/passwd")).toBeNull();
    });

    it("refuses a theme that is not installed, and an id that is not one", async () => {
        expect(await readThemeFile("other", "theme.css")).toBeNull();
        expect(await readThemeFile("../sample", "theme.css")).toBeNull();
    });
});
