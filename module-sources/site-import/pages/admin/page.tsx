"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Eye, FileUp, Import, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AdminPageHeader } from "@/core/sdk/admin";
import { Button, Card, CardContent, CardHeader, CardTitle, LoadFailed, SegmentedTabs, useConfirm } from "@/core/sdk/ui";
import { cutDump, sendDump, type Upload } from "../../lib/dump-client";
import { DatabaseFields, EMPTY_DATABASE, type DatabaseForm } from "./DatabaseFields";
import { FileLoginPanel, type FoundDetails, type TypedHosts } from "./FileLoginPanel";
import { HostFinder } from "./HostFinder";
import { HostingGuides } from "./HostingGuides";
import { defaultRolesOptions, RolesStep } from "./RolesStep";
import { BridgePanel, newBridgeSettings, type BridgeSettings } from "./BridgePanel";
import { installRoot } from "../../lib/connect-php";
import { ROLES_IMPORTER_ID, type RolePreview, type RolesOptions } from "../../lib/role-plan";
import { messageKeyFor } from "./messages";
import { ReportView, type Outcome } from "./ReportView";

/**
 * Bringing a site over from another platform: connect, preview, rule on the
 * collisions, apply, read what happened.
 *
 * Nothing is written until Apply, and Apply asks first. The preview is
 * thrown away whenever what it was made from changes, so an operator never
 * applies against a preview of something else. Both steps carry the
 * connection again; this screen is the only place it is held, and only for
 * as long as it is open.
 */
type Method = "database" | "dump";
type Step = "preview" | "apply";

/** The one platform the members importer reads in this version. */
const SOURCE = "leaderos";

/** The roles the preview's roles importer reported, or none. */
function rolesIn(outcomes: Outcome[]): RolePreview[] {
    const details = outcomes.find((outcome) => outcome.id === ROLES_IMPORTER_ID)?.report.details as { roles?: RolePreview[] } | undefined;
    return Array.isArray(details?.roles) ? details.roles : [];
}

export default function SiteImportPage() {
    const t = useTranslations("siteImport");
    const { confirm } = useConfirm();
    const [tables, setTables] = useState<string[] | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [method, setMethod] = useState<Method>("database");
    const [database, setDatabase] = useState<DatabaseForm>(EMPTY_DATABASE);
    const [file, setFile] = useState<File | null>(null);
    const sent = useRef<{ file: File; upload: Upload } | null>(null);
    const picker = useRef<HTMLInputElement>(null);
    const [decisions, setDecisions] = useState<Record<string, "merge" | "skip">>({});
    const [rolesOptions, setRolesOptions] = useState<RolesOptions>({ confirmed: false, roles: {} });
    const options = { [ROLES_IMPORTER_ID]: rolesOptions };
    const [preview, setPreview] = useState<Outcome[] | null>(null);
    const [result, setResult] = useState<Outcome[] | null>(null);
    const [busy, setBusy] = useState<Step | null>(null);
    /** Set when the database would not let this server in, so the steps to fix that are shown. */
    const [blocked, setBlocked] = useState<{ serverIp: string | null } | null>(null);

    useEffect(() => {
        let cancelled = false;
        fetch("/api/v1/admin/site-import")
            .then((res) => (res.ok ? res.json() : Promise.reject(new Error("read failed"))))
            .then((data) => {
                if (cancelled) return;
                const source = (data.sources as { id: string; tables: string[] }[]).find((one) => one.id === SOURCE);
                setTables(source?.tables ?? []);
                setLoadFailed(false);
            })
            .catch(() => { if (!cancelled) setLoadFailed(true); });
        return () => { cancelled = true; };
    }, [attempt]);

    // A preview of other details is a preview of nothing.
    const changed = () => { setPreview(null); setResult(null); };
    const changeDatabase = (next: DatabaseForm) => { setDatabase(next); changed(); };

    /*
     * After `connect.php` is read the screen looks for a host before it asks
     * for anything (`HostFinder`); the full form comes back only when that
     * fails, or when the file named no database to look in.
     */
    const [finding, setFinding] = useState<TypedHosts | null>(null);
    const hostFound = useCallback((host: string, port: number) => {
        setDatabase((now) => ({ ...now, host, port: String(port), hostFrom: "typed", hostConfirmed: false, readFrom: null, hostIsLocal: false }));
        setFinding(null);
        setPreview(null);
        setResult(null);
    }, []);
    /*
     * The bridge is offered only after the search for a host gave up, and
     * only to an operator who signed in over FTP or SFTP: it is the last way
     * in, never the first.
     */
    const [files, setFiles] = useState<{ typed: TypedHosts; connectPath: string } | null>(null);
    const [bridge, setBridge] = useState<BridgeSettings | null>(null);
    const [bridgeCleanup, setBridgeCleanup] = useState<{ removed: boolean; path: string } | null>(null);
    const giveUp = useCallback(() => {
        setFinding(null);
        setBridge((now) => now ?? (files ? newBridgeSettings(files.typed.siteAddress) : null));
    }, [files]);
    const throughBridge = method === "database" && bridge !== null && bridge.consent && files !== null;

    const found = (details: FoundDetails, typed: TypedHosts) => {
        setFiles({ typed, connectPath: details.path });
        setBridge(null);
        setFinding(details.details.database ? typed : null);
        changeDatabase({
            host: details.details.host,
            port: String(details.details.port),
            user: details.details.user,
            password: details.details.password,
            database: details.details.database ?? "",
            hostFrom: "file",
            hostConfirmed: false,
            readFrom: details.path,
            hostIsLocal: details.hostIsLocal,
        });
    };

    const ready = throughBridge ? Boolean(bridge?.siteAddress.trim()) : method === "database"
        ? finding === null && Boolean(database.host && database.user && database.database) && (database.hostFrom === "typed" || database.hostConfirmed)
        : file !== null;

    /** Where a step goes and what it carries, or null when there is nothing to send. */
    const request = async (step: Step): Promise<{ url: string; init: RequestInit } | null> => {
        if (throughBridge && bridge && files) {
            return {
                url: "/api/v1/admin/site-import/bridge",
                init: {
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        source: SOURCE,
                        step,
                        decisions,
                        options,
                        login: files.typed.login,
                        siteAddress: bridge.siteAddress,
                        allowHttp: bridge.allowHttp,
                        fileName: bridge.fileName,
                        consent: true,
                    }),
                },
            };
        }
        if (method === "database") {
            return {
                url: "/api/v1/admin/site-import/database",
                init: {
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        source: SOURCE,
                        step,
                        decisions,
                        options,
                        connection: { ...database, port: Number(database.port) || 3306 },
                    }),
                },
            };
        }
        if (!file || !tables) return null;
        // Cut and sent once per chosen file; an apply removes the upload, so
        // the next step after one sends it again.
        if (sent.current?.file !== file) {
            const made = await cutDump(file, tables);
            if ("refuse" in made) {
                toast.error(t(made.refuse === "tooLarge" ? "err_dumpTooLarge" : "err_dumpIncomplete"));
                return null;
            }
            const upload = await sendDump(made.body);
            if ("code" in upload) {
                toast.error(t(messageKeyFor(upload.code)));
                return null;
            }
            sent.current = { file, upload };
        }
        const upload = sent.current.upload;
        if (step === "apply") sent.current = null;
        return {
            url: "/api/v1/admin/site-import/dump",
            init: {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source: SOURCE, step, decisions, options, upload }),
            },
        };
    };

    const run = async (step: Step) => {
        if (step === "apply") {
            const ok = await confirm({ title: t("apply_title"), message: t("apply_confirm"), confirmText: t("apply") });
            if (!ok) return;
        }
        setBusy(step);
        setBlocked(null);
        try {
            const call = await request(step);
            if (!call) return;
            const res = await fetch(call.url, { ...call.init, method: "POST" });
            const data = await res.json().catch(() => ({}));
            // Said whether the read worked or not: the file on the old site is
            // the operator's to know about either way.
            setBridgeCleanup(data?.bridge ?? null);
            if (!res.ok) {
                toast.error(t(messageKeyFor(data?.code)));
                if (["refused", "unreachable", "timeout"].includes(data?.code)) setBlocked({ serverIp: data?.serverIp ?? null });
                return;
            }
            const outcomes = (data.importers ?? []) as Outcome[];
            if (step === "preview") {
                setPreview(outcomes);
                setRolesOptions(defaultRolesOptions(rolesIn(outcomes)));
                setResult(null);
            } else {
                setResult(outcomes);
                setPreview(null);
                toast.success(t("apply_done"));
            }
        } catch {
            toast.error(t("err_failed"));
        } finally {
            setBusy(null);
        }
    };

    if (loadFailed) return <LoadFailed onRetry={() => setAttempt((n) => n + 1)} />;

    return (
        <>
            <AdminPageHeader title={t("title")} description={t("subtitle")} />

            <div className="space-y-6">
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">{t("from_title")}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-5">
                        <p className="text-sm text-muted-foreground">{t("from_leaderos")}</p>
                        <SegmentedTabs
                            label={t("method_label")}
                            activeId={method}
                            onChange={(id) => { setMethod(id as Method); changed(); }}
                            tabs={[
                                { id: "database", label: t("method_database"), icon: "Database" },
                                { id: "dump", label: t("method_dump"), icon: "FileArchive" },
                            ]}
                        />

                        {method === "database" ? (
                            <div className="space-y-6">
                                <details className="rounded-md border border-border p-4">
                                    <summary className="cursor-pointer text-sm font-medium text-foreground">{t("files_title")}</summary>
                                    <div className="mt-4"><FileLoginPanel onFound={found} /></div>
                                </details>
                                {finding ? (
                                    <HostFinder
                                        credentials={{
                                            port: Number(database.port) || 3306,
                                            user: database.user,
                                            password: database.password,
                                            database: database.database,
                                        }}
                                        fileHost={database.host}
                                        fileHostIsLocal={database.hostIsLocal}
                                        siteAddress={finding.siteAddress}
                                        filesHost={finding.filesHost}
                                        onFound={hostFound}
                                        onGiveUp={giveUp}
                                    />
                                ) : (
                                    <>
                                        <DatabaseFields value={database} onChange={changeDatabase} />
                                        {blocked && <HostingGuides serverIp={blocked.serverIp} user={database.user} database={database.database} />}
                                        {bridge && files && (
                                            <BridgePanel
                                                value={bridge}
                                                onChange={(next) => { setBridge(next); changed(); }}
                                                folder={installRoot(files.connectPath)}
                                            />
                                        )}
                                    </>
                                )}
                                {bridgeCleanup && (
                                    <p className={bridgeCleanup.removed ? "text-sm text-muted-foreground" : "text-sm font-medium text-destructive"}>
                                        {bridgeCleanup.removed ? t("bridge_removed") : t("bridge_notRemoved", { path: bridgeCleanup.path })}
                                    </p>
                                )}
                            </div>
                        ) : (
                            <div className="space-y-3">
                                <p className="text-sm text-muted-foreground">{t("dump_hint")}</p>
                                <input
                                    type="file"
                                    accept=".sql,.gz,application/sql,application/gzip"
                                    ref={picker}
                                    aria-label={t("dump_pick")}
                                    className="hidden"
                                    onChange={(e) => { setFile(e.target.files?.[0] ?? null); changed(); }}
                                />
                                <div className="flex flex-wrap items-center gap-3">
                                    <Button variant="outline" onClick={() => picker.current?.click()}>
                                        <FileUp className="h-4 w-4" aria-hidden="true" /> {t("dump_pick")}
                                    </Button>
                                    <span className="text-sm text-muted-foreground">{file ? file.name : t("dump_none")}</span>
                                </div>
                            </div>
                        )}

                        <div className="flex flex-wrap gap-3 border-t border-border pt-4">
                            <Button disabled={!ready || busy !== null || tables === null} onClick={() => run("preview")}>
                                {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                                {t("preview")}
                            </Button>
                            <Button variant="outline" disabled={!preview || !rolesOptions.confirmed || busy !== null} onClick={() => run("apply")}>
                                {busy === "apply" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Import className="h-4 w-4" aria-hidden="true" />}
                                {t("apply")}
                            </Button>
                        </div>
                        {busy === "apply" && <p className="text-sm text-muted-foreground">{t("apply_wait")}</p>}
                    </CardContent>
                </Card>

                {preview && (
                    <section className="space-y-3">
                        <h2 className="text-sm font-semibold text-foreground">{t("preview_title")}</h2>
                        <ReportView
                            outcomes={preview}
                            decisions={decisions}
                            onDecide={(key, value) => setDecisions((now) => ({ ...now, [key]: value }))}
                        />
                        <RolesStep roles={rolesIn(preview)} value={rolesOptions} onChange={setRolesOptions} />
                    </section>
                )}
                {result && (
                    <section className="space-y-3">
                        <h2 className="text-sm font-semibold text-foreground">{t("result_title")}</h2>
                        <ReportView outcomes={result} />
                        <p className="text-sm text-muted-foreground">{t("result_again")}</p>
                    </section>
                )}
            </div>
        </>
    );
}
