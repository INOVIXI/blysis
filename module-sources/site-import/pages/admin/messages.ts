/**
 * The sentence for each refusal the import routes answer with.
 *
 * Written out key by key rather than built from the code, so every key is a
 * word the catalogue gate can find and an unknown code still reads as
 * something rather than as its own name.
 */
const BY_CODE: Record<string, string> = {
    unreachable: "err_unreachable",
    refused: "err_refused",
    timeout: "err_timeout",
    "not-found": "err_notFound",
    "bad-dump": "err_badDump",
    host_unconfirmed: "err_hostUnconfirmed",
    dump_too_large: "err_dumpTooLarge",
    dump_incomplete: "err_dumpIncomplete",
    step_unconfirmed: "err_stepUnconfirmed",
    "config_no-file": "err_configNoFile",
    config_missing: "err_configMissing",
    config_ambiguous: "err_configAmbiguous",
    "config_bad-port": "err_configBadPort",
};

export function messageKeyFor(code: unknown): string {
    return typeof code === "string" && BY_CODE[code] ? BY_CODE[code] : "err_failed";
}
