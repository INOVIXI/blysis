"use client";

import { useTranslations } from "next-intl";
import { Badge, Card, CardContent, CardHeader, CardTitle, RadioField, type BadgeTone } from "@/core/sdk/ui";

/**
 * What a preview found, or what an apply did, one importer per card.
 *
 * The words come from whichever module reported them, so a label is looked up
 * from the root of the catalogue, as the export screen does. A preview's
 * choices are asked here, with the count beside each, because the owner of
 * one migrated site lost their own account to a collision nobody was shown.
 */
export interface Outcome {
    id: string;
    labelKey: string;
    report: SiteImportReport;
}

interface ReportViewProps {
    outcomes: Outcome[];
    /** Present only on a preview: the answers, and how to change one. */
    decisions?: Record<string, string>;
    onDecide?: (key: string, value: "merge" | "skip") => void;
}

const TONE: Record<SiteImportLine["tone"], BadgeTone> = {
    add: "success",
    same: "neutral",
    skip: "neutral",
    warn: "warning",
};

export function ReportView({ outcomes, decisions, onDecide }: ReportViewProps) {
    const t = useTranslations("siteImport");
    const anyT = useTranslations();
    const words = (key: string, values?: Record<string, string | number>) => (anyT.has(key) ? anyT(key, values) : key.split(".").pop() ?? key);

    return (
        <div className="space-y-4">
            {outcomes.map((outcome) => (
                <Card key={outcome.id}>
                    <CardHeader>
                        <CardTitle className="text-base">{words(outcome.labelKey)}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        {outcome.report.lines.length === 0 && outcome.report.choices.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("rep_nothing")}</p>
                        ) : (
                            <ul className="divide-y divide-border">
                                {outcome.report.lines.map((line) => (
                                    <li key={line.key} className="flex flex-wrap items-start gap-3 py-2">
                                        <Badge tone={TONE[line.tone]}>{line.count}</Badge>
                                        <div className="min-w-0 flex-1">
                                            <p className="text-sm text-foreground">
                                                {words(line.labelKey)}
                                                {line.amount !== undefined && (
                                                    <span className="ml-2 text-muted-foreground">{t("rep_amount", { amount: line.amount })}</span>
                                                )}
                                            </p>
                                            {line.samples && line.samples.length > 0 && (
                                                <p className="truncate text-xs text-muted-foreground">{line.samples.join(", ")}</p>
                                            )}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}

                        {decisions && onDecide && outcome.report.choices.map((choice) => (
                            <fieldset key={choice.key} className="rounded-md border border-warning/40 bg-warning/10 p-3">
                                <legend className="px-1 text-sm font-medium text-foreground">
                                    {words(choice.labelKey, { count: choice.count })}
                                </legend>
                                <p className="mb-2 text-xs text-muted-foreground">{choice.samples.join(", ")}</p>
                                <div className="flex flex-wrap gap-4">
                                    <RadioField
                                        name={`choice-${outcome.id}-${choice.key}`}
                                        checked={(decisions[choice.key] ?? "skip") === "skip"}
                                        onChange={() => onDecide(choice.key, "skip")}
                                        label={t("choice_skip")}
                                        description={t("choice_skipHint")}
                                    />
                                    <RadioField
                                        name={`choice-${outcome.id}-${choice.key}`}
                                        checked={decisions[choice.key] === "merge"}
                                        onChange={() => onDecide(choice.key, "merge")}
                                        label={t("choice_merge")}
                                        description={t("choice_mergeHint")}
                                    />
                                </div>
                            </fieldset>
                        ))}
                    </CardContent>
                </Card>
            ))}
        </div>
    );
}
