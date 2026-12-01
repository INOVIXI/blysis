"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { FileSearch, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, Input, Label, NativeSelect } from "@/core/sdk/ui";
import { DEFAULT_PORTS, type FileProtocol } from "../../lib/connection";
import { messageKeyFor } from "./messages";

/**
 * Reading the database details off the old site, for an operator who has the
 * FTP login their host gave them and not the database password.
 *
 * The login is held by this screen while it is open and sent once; the
 * server reads one file and forgets it.
 */
export interface FoundDetails {
    path: string;
    hostIsLocal: boolean;
    details: { host: string; port: number; user: string; password: string; database: string | null };
}

/** The hosts the operator typed here, which the search for the database may try. */
export interface TypedHosts {
    filesHost: string;
    siteAddress: string;
    /** The whole login, kept by the screen only, for the opt-in bridge. */
    login: { protocol: FileProtocol; host: string; port: number; user: string; password: string; root: string };
}

interface FileLoginPanelProps {
    onFound: (found: FoundDetails, typed: TypedHosts) => void;
}

const PROTOCOLS: FileProtocol[] = ["sftp", "ftps", "ftp"];

export function FileLoginPanel({ onFound }: FileLoginPanelProps) {
    const t = useTranslations("siteImport");
    const [protocol, setProtocol] = useState<FileProtocol>("sftp");
    const [host, setHost] = useState("");
    const [port, setPort] = useState(String(DEFAULT_PORTS.sftp));
    const [user, setUser] = useState("");
    const [password, setPassword] = useState("");
    const [root, setRoot] = useState("/");
    const [siteAddress, setSiteAddress] = useState("");
    const [busy, setBusy] = useState(false);

    const pick = (next: FileProtocol) => {
        // The port follows the protocol unless the operator typed their own.
        if (port === String(DEFAULT_PORTS[protocol])) setPort(String(DEFAULT_PORTS[next]));
        setProtocol(next);
    };

    const read = async () => {
        setBusy(true);
        try {
            const res = await fetch("/api/v1/admin/site-import/remote-config", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ protocol, host, port: Number(port), user, password, root }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                toast.error(t(messageKeyFor(data?.code)));
                return;
            }
            onFound(data as FoundDetails, {
                filesHost: host.trim(),
                siteAddress: siteAddress.trim(),
                login: { protocol, host, port: Number(port), user, password, root },
            });
            toast.success(t("files_found", { path: (data as FoundDetails).path }));
        } catch {
            toast.error(t("err_failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("files_hint")}</p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr_8rem]">
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-protocol">{t("files_protocol")}</Label>
                    <NativeSelect
                        id="site-import-files-protocol"
                        className="w-full"
                        value={protocol}
                        onChange={(e) => pick(e.target.value as FileProtocol)}
                    >
                        {PROTOCOLS.map((one) => <option key={one} value={one}>{t(`files_protocol_${one}`)}</option>)}
                    </NativeSelect>
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-host">{t("files_host")}</Label>
                    <Input id="site-import-files-host" autoComplete="off" value={host} onChange={(e) => setHost(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-port">{t("db_port")}</Label>
                    <Input id="site-import-files-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
                </div>
            </div>
            {protocol === "ftp" && <p className="text-xs text-warning">{t("files_plainWarning")}</p>}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-user">{t("db_user")}</Label>
                    <Input id="site-import-files-user" autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-password">{t("db_password")}</Label>
                    <Input
                        id="site-import-files-password"
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                    />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="site-import-files-root">{t("files_root")}</Label>
                    <Input id="site-import-files-root" autoComplete="off" value={root} onChange={(e) => setRoot(e.target.value)} />
                </div>
            </div>
            <p className="text-xs text-muted-foreground">{t("files_rootHint")}</p>
            <div className="space-y-1.5">
                <Label htmlFor="site-import-files-site">{t("files_siteAddress")}</Label>
                <Input
                    id="site-import-files-site"
                    autoComplete="off"
                    placeholder="example.com"
                    value={siteAddress}
                    onChange={(e) => setSiteAddress(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t("files_siteAddressHint")}</p>
            </div>
            <Button variant="outline" disabled={busy || !host || !user} onClick={read}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileSearch className="h-4 w-4" aria-hidden="true" />}
                {t("files_read")}
            </Button>
        </div>
    );
}
