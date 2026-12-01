"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, Loader2, Search } from "lucide-react";
import { Badge, Button, CheckboxField, Input, Label, type BadgeTone } from "@/core/sdk/ui";
import { HostingGuides } from "./HostingGuides";

/**
 * Looking for the old database on the hosts the operator already named.
 *
 * `connect.php` gives everything but a host this server can use, so the
 * screen does not ask for the lot again. It tries the old site's address and
 * the file server, shows every host and what it said, and asks for a host on
 * its own only when none answered. When that fails too, it hands back to the
 * full form, and the dump is still a tab away.
 *
 * The file's own host is tried only when it is not loopback and the operator
 * has ticked it, the same rule the database step keeps.
 */
interface Attempt {
    host: string;
    via: "file" | "site" | "files" | "manual";
    from?: string;
    outcome: "ok" | "unreachable" | "refused" | "denied" | "skippedCloudflare" | "skippedLoopback" | "unresolved";
}

interface HostFinderProps {
    credentials: { port: number; user: string; password: string; database: string };
    fileHost: string;
    fileHostIsLocal: boolean;
    siteAddress: string;
    filesHost: string;
    onFound: (host: string, port: number) => void;
    onGiveUp: () => void;
}

const TONE: Record<Attempt["outcome"], BadgeTone> = {
    ok: "success",
    unreachable: "neutral",
    refused: "neutral",
    denied: "warning",
    skippedCloudflare: "neutral",
    skippedLoopback: "neutral",
    unresolved: "neutral",
};

export function HostFinder({ credentials, fileHost, fileHostIsLocal, siteAddress, filesHost, onFound, onGiveUp }: HostFinderProps) {
    const t = useTranslations("siteImport");
    const [confirmed, setConfirmed] = useState(false);
    const [attempts, setAttempts] = useState<Attempt[]>([]);
    const [serverIp, setServerIp] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [askHost, setAskHost] = useState(false);
    const [manualHost, setManualHost] = useState("");
    const [manualPort, setManualPort] = useState(String(credentials.port));
    const started = useRef(false);

    const probe = useCallback(async (manual?: { host: string; port: number }) => {
        setBusy(true);
        try {
            const res = await fetch("/api/v1/admin/site-import/probe", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    credentials: manual ? { ...credentials, port: manual.port } : credentials,
                    fileHost,
                    fileHostConfirmed: confirmed,
                    siteAddress,
                    filesHost,
                    ...(manual ? { manualHost: manual.host } : {}),
                }),
            });
            if (!res.ok) {
                setAttempts([]);
                setAskHost(true);
                return;
            }
            const data = await res.json() as { attempts: Attempt[]; host: string | null; serverIp: string | null };
            setAttempts((before) => (manual ? [...before, ...data.attempts] : data.attempts));
            setServerIp(data.serverIp);
            if (data.host) {
                onFound(data.host, manual?.port ?? credentials.port);
                return;
            }
            if (manual) onGiveUp();
            else setAskHost(true);
        } catch {
            setAskHost(true);
        } finally {
            setBusy(false);
        }
    }, [credentials, fileHost, confirmed, siteAddress, filesHost, onFound, onGiveUp]);

    // A loopback host in the file is never usable from here, so there is
    // nothing to confirm first and the search starts on its own.
    useEffect(() => {
        if (started.current || !fileHostIsLocal) return;
        started.current = true;
        void probe();
    }, [fileHostIsLocal, probe]);

    const denied = attempts.some((attempt) => attempt.outcome === "denied");
    // A server that answered and refused, or a port nobody answered on, is
    // what the hosting panels' remote-access settings are for.
    const blocked = denied || attempts.some((attempt) => attempt.outcome === "refused" || attempt.outcome === "unreachable");

    return (
        <div className="space-y-4 rounded-md border border-border p-4">
            <p className="text-sm text-foreground">
                {fileHostIsLocal ? t("probe_fileLocal", { host: fileHost }) : t("probe_fileRemote", { host: fileHost })}
            </p>

            {!fileHostIsLocal && (
                <CheckboxField
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    label={t("db_confirmHost", { host: fileHost })}
                />
            )}

            {attempts.length > 0 && (
                <ul className="divide-y divide-border">
                    {attempts.map((attempt, index) => (
                        <li key={`${attempt.host}-${index}`} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                            <Badge tone={TONE[attempt.outcome]}>{t(`probe_${attempt.outcome}`)}</Badge>
                            <span className="font-mono text-foreground">{attempt.host}</span>
                            <span className="text-muted-foreground">
                                {t(`via_${attempt.via}`)}{attempt.from && attempt.from !== attempt.host ? ` (${attempt.from})` : ""}
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {denied && (
                <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                    <span>{serverIp ? t("probe_deniedHelp", { ip: serverIp }) : t("probe_deniedHelpNoIp")}</span>
                </p>
            )}
            {blocked && <HostingGuides serverIp={serverIp} user={credentials.user} database={credentials.database} />}

            {!askHost ? (
                <Button variant="outline" disabled={busy} onClick={() => probe()}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
                    {t("probe_find")}
                </Button>
            ) : (
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">{t("probe_askHost")}</p>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
                        <div className="space-y-1.5">
                            <Label htmlFor="site-import-probe-host">{t("db_host")}</Label>
                            <Input id="site-import-probe-host" autoComplete="off" value={manualHost} onChange={(e) => setManualHost(e.target.value)} />
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="site-import-probe-port">{t("db_port")}</Label>
                            <Input id="site-import-probe-port" inputMode="numeric" value={manualPort} onChange={(e) => setManualPort(e.target.value)} />
                        </div>
                    </div>
                    <div className="flex flex-wrap gap-3">
                        <Button
                            variant="outline"
                            disabled={busy || !manualHost.trim()}
                            onClick={() => probe({ host: manualHost.trim(), port: Number(manualPort) || credentials.port })}
                        >
                            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
                            {t("probe_tryHost")}
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={onGiveUp}>{t("probe_enterAll")}</Button>
                    </div>
                </div>
            )}
        </div>
    );
}
