import { z } from "zod";
import { pageArrangementSchema, themeSettingRef } from "./page-layout-schema";

const HEX = /^#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_KEY = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const SAFE_MODE = /^[a-z][a-z0-9-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ADMIN_PATH = /^\/[a-z0-9][a-z0-9/-]*$/;
const COMPONENT_PATH = /^[a-zA-Z0-9_./-]+\.(tsx|jsx|ts|js)$/;
const SLOT_NAME = /^[a-zA-Z0-9.-]+$/;
/** A file inside the theme's own directory: no `..`, no leading slash. */
const STYLESHEET_PATH = /^(?!.*\.\.)[a-zA-Z0-9_-][a-zA-Z0-9_./-]*\.css$/;
const FONT_PATH = /^(?!.*\.\.)[a-zA-Z0-9_-][a-zA-Z0-9_./-]*\.(woff2|woff|ttf|otf)$/;
/** One weight, `400`, or a variable font's range, `300 900`. */
const FONT_WEIGHT = /^[1-9]00(?: [1-9]00)?$/;
/**
 * A key into the theme's own `translations` block.
 *
 * A field carried a `label` and nothing else, so every label on every theme
 * settings screen was whatever English the theme's author typed - and the
 * hero screen read "Show hero on homepage" and "Button text" to a Turkish
 * operator with the site's own chrome in Turkish around them. The literal
 * stays, as the fallback for a theme that declares no key.
 */
const SAFE_TRANSLATION_KEY = /^[a-zA-Z][a-zA-Z0-9_]*$/;

const colorDef = z.object({
    type: z.literal("color"),
    default: z.string().regex(HEX).optional(),
    group: z.string().max(64).optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const fontDef = z.object({
    type: z.literal("font"),
    default: z.string().max(100).optional(),
    options: z.array(z.string().max(100)).max(100).optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const selectDef = z.object({
    type: z.literal("select"),
    default: z.string().max(64).optional(),
    options: z.array(z.object({
        value: z.string().max(64),
        label: z.string().max(100),
        labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
    })).min(1).max(100),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const sliderDef = z.object({
    type: z.literal("slider"),
    default: z.number().optional(),
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const toggleDef = z.object({
    type: z.literal("toggle"),
    default: z.boolean().optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const textDef = z.object({
    type: z.literal("text"),
    default: z.string().max(10000).optional(),
    max: z.number().int().positive().max(10000).optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
    /**
     * The operator may write site placeholders here, `{servers.online}`, and
     * `useThemeConfig` hands the theme the text with them filled. Only for a
     * sentence a visitor reads: an address or an invite is not one.
     */
    placeholders: z.literal(true).optional(),
    /**
     * A text field is prose by default, and the operator may write it once
     * per language the site offers. `false` for one that is not a sentence:
     * an address to copy, a link, an icon's name. Those read the same in
     * every language, and offering a translation box beside them invites a
     * Turkish address that does not resolve.
     */
    translatable: z.literal(false).optional(),
});
const urlDef = z.object({
    type: z.literal("url"),
    default: z.string().url().optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const richTextDef = z.object({
    type: z.literal("richtext"),
    default: z.string().max(10000).optional(),
    max: z.number().int().positive().max(10000).optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const imageDef = z.object({
    type: z.literal("image"),
    default: z.string().url().optional(),
    aspectRatio: z.string().max(20).optional(),
    maxKb: z.number().int().positive().max(10000).optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});
const numberDef = z.object({
    type: z.literal("number"),
    default: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    label: z.string().max(100).optional(),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
});

/**
 * One setting a manifest declares: a theme's settings group, and a module's
 * block. Both screens draw it with the same form.
 */
export const settingFieldSchema = z.discriminatedUnion("type", [
    colorDef, fontDef, selectDef, sliderDef, toggleDef,
    textDef, urlDef, richTextDef, imageDef, numberDef,
]);

const modeDef = z.object({
    tokens: z.object({
        colors: z.record(z.string().regex(SAFE_KEY), z.string().regex(HEX)).optional(),
        fonts:  z.record(z.string().regex(SAFE_KEY), z.string().max(100)).optional(),
        radius: z.union([z.string().max(64), z.number()]).optional(),
        space:  z.number().optional(),
    }).default({}),
});

const settingsGroup = z.object({
    label: z.string().min(1).max(100),
    labelKey: z.string().max(128).regex(SAFE_TRANSLATION_KEY).optional(),
    icon: z.string().max(64).optional(),
    order: z.number().int().optional(),
    fields: z.record(z.string().regex(SAFE_KEY), settingFieldSchema)
        .refine(r => Object.keys(r).length > 0, "at least one field required")
        .refine(r => Object.keys(r).length <= 50, "max 50 fields per group"),
});

export const themeManifestSchema = z.object({
    schemaVersion: z.literal(2),
    id: z.string().min(1).max(64).regex(SAFE_ID),
    name: z.string().min(1).max(100),
    description: z.string().max(500),
    version: z.string().regex(SEMVER),
    author: z.string().max(100).optional(),
    preview: z.string().max(256).optional(),

    modes: z.object({
        default: z.string().regex(SAFE_MODE),
        available: z.record(z.string().regex(SAFE_MODE), modeDef)
            .refine(r => Object.keys(r).length >= 1, "at least one mode required")
            .refine(r => Object.keys(r).length <= 8, "max 8 modes"),
    }).refine(m => m.default in m.available, { message: "modes.default must be in modes.available" }),

    tokens: z.object({
        colors: z.record(z.string().regex(SAFE_KEY), colorDef).optional(),
        fonts: z.record(z.string().regex(SAFE_KEY), fontDef).optional(),
        radius: z.union([selectDef, sliderDef]).optional(),
        space: sliderDef.optional(),
    }).default({}),

    settings: z.record(z.string().regex(SAFE_KEY), settingsGroup).optional(),

    /**
     * How the theme arranges its pages: blocks by id, in rows and cells,
     * under `home` for the homepage and `<module>.<page>` for a page a
     * module builds from blocks. A block whose module is not installed is
     * skipped, and one the document does not name goes to its `rest` cell.
     * A module's page may instead be given only words for its heading, and
     * keeps its module's arrangement; the homepage is always arranged.
     */
    layouts: z.record(z.string().regex(/^(home|[a-z0-9-]+\.[a-z0-9-]+)$/), pageArrangementSchema)
        .refine((r) => Object.keys(r).length <= 40, "max 40 arranged pages")
        .optional(),

    components: z.record(
        z.string().regex(/^[A-Z][A-Za-z0-9]*$/),
        z.string().regex(COMPONENT_PATH),
    ).optional(),

    /**
     * The theme's own CSS, served from the theme's folder at request time with
     * every selector scoped to this theme (`src/core/lib/theme-files.ts`), so
     * an edit to it needs no build. `url()` in it may point at the theme's own
     * pictures and fonts by a path relative to the stylesheet.
     */
    stylesheet: z.string().max(256).regex(STYLESHEET_PATH).optional(),

    /**
     * Typefaces the theme ships, by family. Each is self-hosted through
     * `next/font/local` and published as `--font-<theme id>-<family>`, which
     * the theme's font tokens name like any other stack.
     */
    fontFiles: z.record(
        z.string().regex(SAFE_KEY),
        z.array(z.object({
            file: z.string().max(256).regex(FONT_PATH),
            weight: z.string().regex(FONT_WEIGHT),
            style: z.enum(["normal", "italic"]),
        })).min(1).max(12),
    ).optional(),

    slots: z.array(z.object({
        name: z.string().min(1).max(128).regex(SLOT_NAME),
    })).max(100).optional(),

    slotContents: z.array(z.object({
        slot: z.string().min(1).max(128).regex(SLOT_NAME),
        component: z.string().regex(COMPONENT_PATH),
        order: z.number().int().optional(),
    })).max(100).optional(),

    adminNav: z.object({
        label: z.string().min(1).max(100),
        icon: z.string().max(64).optional(),
        order: z.number().int().optional(),
    }).optional(),

    adminRoutes: z.array(z.object({
        path: z.string().regex(ADMIN_PATH),
        component: z.string().regex(COMPONENT_PATH),
    })).max(50).optional(),

    suggestedModules: z.array(z.object({
        id: z.string().regex(SAFE_ID),
        reason: z.string().max(200).optional(),
    })).max(20).optional(),

    translations: z.record(
        z.string().max(10),
        z.record(z.string().max(64), z.record(z.string().max(128), z.string().max(2000))),
    ).optional(),
}).strict().superRefine((theme, ctx) => {
    // A setting its layout leaves to the operator is one of the theme's own,
    // or the operator would have nowhere to fill it in.
    for (const [page, layout] of Object.entries(theme.layouts ?? {})) {
        if (!("rows" in layout)) {
            if (page === "home") ctx.addIssue({ code: "custom", path: ["layouts", page], message: "the homepage is arranged in rows" });
            continue;
        }
        layout.rows.forEach((row, r) => row.cells.forEach((cell, c) => cell.forEach((instance, i) => {
            for (const [key, value] of Object.entries(instance.settings ?? {})) {
                const ref = themeSettingRef(value);
                if (ref && !theme.settings?.[ref.group]?.fields[ref.field]) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["layouts", page, "rows", r, "cells", c, i, "settings", key],
                        message: `"${ref.group}.${ref.field}" is not a setting this theme declares`,
                    });
                }
            }
        })));
    }
});

export type ThemeManifest = z.infer<typeof themeManifestSchema>;
export type ThemeFieldDef = z.infer<typeof settingFieldSchema>;
export type ThemeModeDef = z.infer<typeof modeDef>;
export type ThemeSettingsGroup = z.infer<typeof settingsGroup>;
