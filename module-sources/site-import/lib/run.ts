/**
 * One preview or one apply, from whichever reader the operator connected.
 *
 * Both steps read the old site from scratch. Nothing about the source is kept
 * between them - not the rows and not the credentials - so the request that
 * applies carries its connection again and the plan is made again from what
 * the old site holds at that moment, with the operator's answers. A preview
 * is therefore a forecast, and an apply after the old site moved on does what
 * the old site says now; the record table is what keeps that from doubling
 * anything.
 */
import { logActivity, prisma } from "@/core/sdk/server";
import { UnconfirmedStep } from "./errors";
import { listImporters } from "./importers";
import type { SourceReader } from "./source";

export type ImportStep = "preview" | "apply";

export interface ImportRun {
    source: string;
    step: ImportStep;
    decisions: Record<string, string>;
    /** Each importer's own step, by importer id. */
    options: Record<string, unknown>;
    actorId: string;
}

function confirmed(options: unknown): boolean {
    return typeof options === "object" && options !== null && (options as { confirmed?: unknown }).confirmed === true;
}

export interface ImporterOutcome {
    id: string;
    labelKey: string;
    report: SiteImportReport;
}

function contextFor(reader: SourceReader, run: ImportRun): SiteImportContext {
    return {
        source: run.source,
        read: (table) => reader.rows(table),
        decisions: run.decisions,
        options: run.options,
        members: new Map(),
        actorId: run.actorId,
        recall: async (kind, externalId) => {
            const found = await prisma.siteImportRecord.findUnique({
                where: { source_kind_externalId: { source: run.source, kind, externalId } },
                select: { localId: true },
            });
            return found?.localId ?? null;
        },
        remember: async (kind, externalId, localId) => {
            await prisma.siteImportRecord.upsert({
                where: { source_kind_externalId: { source: run.source, kind, externalId } },
                create: { source: run.source, kind, externalId, localId },
                update: { localId },
            });
        },
    };
}

/**
 * Refuses an apply that a step still waits on. Checked for every importer
 * before the first writes anything, because a refusal halfway through would
 * leave members brought over and their roles not; and checked by the bridge
 * before it puts a file on the old site for a read that would be refused.
 */
export function assertConfirmed(importers: SiteImporter[], run: Pick<ImportRun, "step" | "options" | "source">): void {
    if (run.step !== "apply") return;
    const waiting = importers.find((importer) => importer.tables[run.source] && importer.confirms && !confirmed(run.options[importer.id]));
    if (waiting) throw new UnconfirmedStep(waiting.id);
}

export async function runImport(reader: SourceReader, run: ImportRun): Promise<ImporterOutcome[]> {
    const context = contextFor(reader, run);
    const importers = (await listImporters()).filter((importer) => importer.tables[run.source]);
    assertConfirmed(importers, run);
    const outcomes: ImporterOutcome[] = [];
    // In order, never side by side: each importer may lean on what the ones
    // before it brought over.
    for (const importer of importers) {
        const report = run.step === "apply" ? await importer.apply(context) : await importer.preview(context);
        outcomes.push({ id: importer.id, labelKey: importer.labelKey, report });
    }

    if (run.step === "apply") {
        logActivity({
            userId: run.actorId,
            action: "site-import.applied",
            metadata: {
                source: run.source,
                counts: Object.fromEntries(outcomes.map((outcome) => [
                    outcome.id,
                    Object.fromEntries(outcome.report.lines.map((line) => [line.key, line.count])),
                ])),
            },
        }).catch(() => {});
    }
    return outcomes;
}
