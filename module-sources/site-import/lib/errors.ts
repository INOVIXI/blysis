/**
 * What an operator is told when the old site will not answer.
 *
 * A driver's own sentence names the host, the user and the database, and an
 * FTP server's reply can quote the login back. So the kind of failure is
 * named and nothing of the text is passed on: the codes below are written
 * out, and the screen turns each into a sentence in the reader's language.
 * The driver's words go to the log, read by whoever already holds the
 * credentials. `external-data/lib/errors.ts` made the same call first.
 */
import { NextResponse } from "next/server";
import { isPrivateHost } from "@/core/sdk";
import { log, resolveAppUrl } from "@/core/sdk/server";
import { serverAddress } from "./hosts";
import { DumpError } from "./sql-dump";

/** An apply refused before anything was written, because a step that must be confirmed was not. */
export class UnconfirmedStep extends Error {
    constructor(readonly importerId: string) {
        super(`the ${importerId} step was not confirmed`);
    }
}

export type FailureCode ="unreachable" | "refused" | "timeout" | "not-found" | "bad-dump" | "failed";

export function failureOf(err: unknown): FailureCode {
    if (err instanceof DumpError) return "bad-dump";
    const text = (err instanceof Error ? `${err.message} ${(err as { code?: unknown }).code ?? ""}` : "").toLowerCase();
    if (/econnrefused|enotfound|ehostunreach|enetunreach|eai_again|econnreset/.test(text)) return "unreachable";
    if (/timeout|timed out|etimedout/.test(text)) return "timeout";
    if (/access denied|authentication|login incorrect|530|permission denied|er_access_denied|all configured authentication methods failed/.test(text)) {
        return "refused";
    }
    if (/er_bad_db_error|unknown database|no such file|550/.test(text)) return "not-found";
    return "failed";
}

/** The refusal for an old site that would not answer, its sentence kept for the log. */
export function unreachable(err: unknown, what: string): NextResponse {
    if (err instanceof UnconfirmedStep) {
        return NextResponse.json({ error: "Confirm every step first", code: "step_unconfirmed", step: err.importerId }, { status: 400 });
    }
    const code = failureOf(err);
    log.warn(`[site-import] ${what} failed`, { code, error: err instanceof Error ? err.message : String(err) });
    // A dump that does not parse is the request's fault; a server that does
    // not answer is somebody else's.
    // This server's address goes with a refusal the remote-access steps on the
    // screen would fix, because those steps need it.
    const serverIp = code === "refused" || code === "unreachable" || code === "timeout"
        ? serverAddress(resolveAppUrl(), isPrivateHost)
        : null;
    return NextResponse.json(
        { error: "The old site could not be read", code, serverIp },
        { status: code === "bad-dump" ? 400 : 502 },
    );
}
