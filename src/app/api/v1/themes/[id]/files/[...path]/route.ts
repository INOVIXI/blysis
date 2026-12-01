import { NextRequest, NextResponse } from "next/server";
import { readThemeFile } from "@/core/lib/theme-files";

type RouteParams = { params: Promise<{ id: string; path: string[] }> };

/**
 * @public-read: the installed theme's own stylesheet, pictures and fonts, the
 * same files every visitor's page already loads; nothing else in the theme's
 * folder and nothing outside it is handed out, and a read costs one `stat`.
 *
 * GET /api/v1/themes/:id/files/:path - a theme's stylesheet, scoped to it, and
 * the pictures and fonts that stylesheet points at. Public: every visitor's
 * page links it. See `src/core/lib/theme-files.ts` for why it is not compiled in.
 *
 * Browsers ask again on every page and get a 304 while the file is unchanged,
 * so an edited theme shows on the next load and an unchanged one costs no
 * download.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    const { id, path } = await params;
    const file = await readThemeFile(id, path.join("/"));
    if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const headers = {
        "Content-Type": file.contentType,
        "Cache-Control": "public, max-age=0, must-revalidate",
        ETag: file.etag,
        "X-Content-Type-Options": "nosniff",
        // An SVG opened on its own is a document that could run script.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    };
    if (request.headers.get("if-none-match") === file.etag) {
        return new NextResponse(null, { status: 304, headers });
    }
    return new NextResponse(new Uint8Array(file.body), { status: 200, headers });
}
