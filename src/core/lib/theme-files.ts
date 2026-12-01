import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT_ROOT, resolveWithin } from "@/core/lib/runtime-paths";
import { scopeThemeStylesheet } from "@/core/lib/theme-stylesheet";
import { themeRegistry } from "@/core/generated/theme-registry";

/**
 * A theme's stylesheet and the files it points at, read from the theme's
 * folder when they are asked for rather than compiled into the build.
 *
 * The stylesheet used to be scoped by the registry generator and imported by
 * `globals.css`, so every change to a theme's look, a colour or a margin,
 * waited for a production build of the whole site: about thirteen minutes on
 * a small VPS. It is plain CSS that needs no compiler, so it is served from
 * disk now and a theme uploaded or edited in place shows on the next page
 * load. The theme's components are code and still arrive with a build.
 *
 * A file is read again only when its modification time or size changes, so a
 * page view costs one `stat`.
 */

const THEMES_DIR = path.join(PROJECT_ROOT, "src/themes");
const THEME_ID = /^[a-z0-9][a-z0-9-]*$/;

/** What a stylesheet may point at with `url()`: pictures and fonts, nothing that runs. */
const ASSET_TYPES: Record<string, string> = {
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
};

export interface ThemeFile {
    body: Buffer;
    contentType: string;
    etag: string;
}

interface Cached extends ThemeFile {
    stamp: string;
}

const cache = new Map<string, Cached>();

/**
 * One file of an installed theme: its stylesheet, scoped to the theme, or a
 * picture or font. Null for anything else, including a path that leaves the
 * theme's folder, a file that is not there and a theme that is not installed.
 */
export async function readThemeFile(themeId: string, relative: string): Promise<ThemeFile | null> {
    const manifest = themeRegistry[themeId];
    if (!manifest || !THEME_ID.test(themeId)) return null;
    const themeDir = path.join(THEMES_DIR, themeId);
    const file = resolveWithin(themeDir, relative);
    if (!file) return null;

    const isStylesheet = !!manifest.stylesheet && file === resolveWithin(themeDir, manifest.stylesheet);
    const contentType = isStylesheet ? "text/css; charset=utf-8" : ASSET_TYPES[path.extname(file).toLowerCase()];
    if (!contentType) return null;

    // Stat and read through one open handle, so the stamp a body is cached
    // under is the stamp of the file that was read, even when the theme is
    // replaced between the two.
    let handle: fs.FileHandle;
    try {
        handle = await fs.open(file, "r");
    } catch {
        return null;
    }
    let stamp: string;
    let body: Buffer;
    try {
        const stat = await handle.stat();
        if (!stat.isFile()) return null;
        stamp = `${stat.mtimeMs}:${stat.size}`;

        const hit = cache.get(file);
        if (hit && hit.stamp === stamp) return hit;

        const raw = await handle.readFile();
        body = isStylesheet ? Buffer.from(scopeThemeStylesheet(themeId, raw.toString("utf8"))) : raw;
    } catch {
        // Unreadable, or a stylesheet that is not CSS: the page keeps the
        // look it has rather than taking half a rule.
        return null;
    } finally {
        await handle.close().catch(() => {});
    }
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    const entry: Cached = { body, contentType, etag, stamp };
    cache.set(file, entry);
    return entry;
}
