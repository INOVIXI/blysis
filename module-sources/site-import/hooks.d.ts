/**
 * Payload contract for the hook this module fires.
 *
 * Moving a site is moving its members, and also its shop, its tickets, its
 * forum. Those rows belong to whichever module owns them here, and this
 * module reading or writing another module's tables is the coupling the bus
 * exists to avoid. So the question is asked, the way `csv.exports` asks it:
 * this module answers for the members, which are core's, and an installed
 * module adds an importer for its own rows. The shop does not have one yet;
 * when it does, nothing here changes.
 *
 * An importer runs after the members, so it can attach what it brings to the
 * accounts they became through `members`.
 */
import type { SourceRow } from "./lib/sql-dump";

declare global {
    /** One line of a preview or a result: how many, and of what. */
    interface SiteImportLine {
        /** Stable within the importer; the screen keys rows by it. */
        key: string;
        /** A full key, namespace and all: the words belong to whoever reported it. */
        labelKey: string;
        count: number;
        /** How it reads: brought over, already here, left behind, or needs attention. */
        tone: "add" | "same" | "skip" | "warn";
        /** A handful of the names it is about, so a count can be checked by eye. */
        samples?: string[];
        /** A sum that belongs with the count, such as the credits moved. */
        amount?: number;
    }

    /** A class of rows the operator rules on before anything is written. */
    interface SiteImportChoice {
        /** The key the operator's answer comes back under in `decisions`. */
        key: string;
        labelKey: string;
        count: number;
        samples: string[];
    }

    interface SiteImportReport {
        lines: SiteImportLine[];
        choices: SiteImportChoice[];
        /**
         * Anything else the importer's own step on the screen needs, in the
         * importer's own shape: the roles step's table of roles is one.
         */
        details?: unknown;
    }

    interface SiteImportContext {
        /** Which platform the rows come from, such as `leaderos`. */
        source: string;
        /**
         * The rows of one of the old site's tables, or null when it has no
         * such table. Values are text or null, whichever way they arrived.
         */
        read(table: string): Promise<SourceRow[] | null>;
        /** The operator's answer for each choice, by its key: `merge` or `skip`. */
        decisions: Record<string, string>;
        /**
         * What the operator set on an importer's own step, by importer id, in
         * that importer's shape. Unchecked here: each importer reads its own.
         */
        options: Record<string, unknown>;
        /**
         * Which member here each old account became, by the old site's id.
         * Filled by the members importer, which always runs first; in a
         * preview it holds the accounts that already exist.
         */
        members: Map<string, string>;
        /** Who asked, for an activity entry. */
        actorId: string;
        /**
         * Which row here an old row became on an earlier run, by a kind the
         * importer names (`store.product`), so a second run updates rather
         * than duplicates.
         */
        recall(kind: string, externalId: string): Promise<string | null>;
        remember(kind: string, externalId: string, localId: string): Promise<void>;
    }

    /** Something this site can bring over from another one. */
    interface SiteImporter {
        id: string;
        labelKey: string;
        /**
         * The old site's tables this reads, by source. A dump is cut down to
         * these in the browser before it is sent, so a table missing here is
         * a table this importer will find empty.
         */
        tables: Record<string, string[]>;
        /**
         * True when an apply must wait for the operator to confirm this
         * importer's step: its options then carry `confirmed: true`, and
         * without it nothing at all is applied.
         */
        confirms?: boolean;
        preview(context: SiteImportContext): Promise<SiteImportReport>;
        apply(context: SiteImportContext): Promise<SiteImportReport>;
    }

    interface BlysisFilterPayloads {
        /** Everything this site can bring over, each module adding its own. */
        "site-import.importers": SiteImporter[];
    }
}

export {};
