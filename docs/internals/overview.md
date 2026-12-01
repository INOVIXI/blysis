# Architecture overview

Blysis is one Next.js 16 application with an empty core. What a particular site is (a store, a forum, a server list) comes from the modules installed on it and the theme it wears.

## Three layers

| Layer | Lives in | May import |
|---|---|---|
| Core | `src/core/`, `src/app/` | anything in core |
| Module | `module-sources/<id>/`, copied to `src/modules/<id>/` when installed | only the SDK, `@/core/sdk*` |
| Theme | `src/themes/<id>/` | `@/core/sdk/theme` and the UI primitives |

The constraint that shapes everything else: **core never names a module.** Not an id, not a path, not a behaviour that only makes sense for one kind of site. If core knew that a store exists, every site without a store would carry it, and a third-party module could never be a first-class one. So everything a module contributes is declared in its `module.json`, and core reads it through code generated from those manifests.

## How core reaches a module it cannot name

`scripts/generate-registry.ts` reads every manifest in `src/modules/` and writes `src/core/generated/`: the routes, the API endpoints, admin screens, permissions, settings, slots, hook listeners, cron jobs and search providers the installed modules declare. Core imports the generated registries, never a module. A site with nothing installed gets empty registries and works.

A module's public pages are served by the catch-all `src/app/[locale]/[...slug]/page.tsx`, its endpoints by `src/app/api/v1/[...path]/route.ts`, both by looking the path up in the registry. Before either is asked, `src/proxy.ts` checks whether the module that owns the path is enabled, and answers 404 for one that is not, exactly as for a path nothing declares.

## How a module reaches core

Only through `src/core/sdk/`, a set of explicit named re-exports. That boundary is the module API: `CORE_API_VERSION` in `src/core/lib/core-version.ts` versions it, and a module's manifest says which version it was built against. `scripts/validate-module.ts` fails a module that imports anything else, and the marketplace build refuses to package one.

## How modules reach each other

They do not import each other. A module that has something to say emits a hook (`src/core/lib/hooks.ts`) and declares it in its manifest's `hooksEmitted`; another lists it in `hookListeners`. A module that wants to render into another's page fills a slot (`src/core/lib/slot-registry.ts`). The marketplace build fails a listener on a hook nothing emits, because at runtime such a listener simply never fires.

## Site placeholders

A module can also publish a live value for anyone writing for the site: `placeholders` in its manifest, each answered by a handler and written `{<module>.<name>}`, core's own under `site`. The generator lists them, `src/core/lib/placeholders.ts` asks them through the cache, and the page fills them in a theme's marked text settings, in a block's words and in the site's own translations. Four things are easy to get wrong:

- A value is public. The handler is called with no session and every visitor sees its answer, so it never answers about whoever is asking.
- The dot is what separates these from an event's blanks, `{player}` in a delivery command or a Discord message. Those are filled by the module sending the event and escaped for where it goes; they are not site placeholders and do not become them.
- The root layout waits only 200 ms for the values. One that is not ready is fetched by the browser from `/api/v1/placeholders` after the page paints, so a slow handler costs its own value a moment and never the page.
- The translation catalogue is filled on the server, after the cached catalogue is read and never into it, each value quoted so the message formatter prints it as text. The browser's second ask does not reach it: a value that was not ready shows its fallback in a translated string until the next page.

## AI

A module that wants a model's answer calls `generateStructured` in `src/core/lib/ai.ts` with a Zod schema. The vendor is a module too, declared under `aiProvider` the way a mail transport is, and core calls it directly rather than over the hook bus, whose listener timeout a model call would routinely hit. Four rules hold the design together:

- Every failure is an `AiError`, never a partial answer, and a caller does nothing on any of them. A provider switched off, unconfigured or unreadable is `no_provider`, and a spend that cannot be read refuses a capped call.
- Limits are checked before a request leaves the site, and a daily cap counts from midnight on the site's clock.
- What a member wrote reaches the provider only inside the envelope in `src/core/lib/ai-envelope.ts`, which the text cannot close, and the system text says the envelope is data.
- `AiUsage` holds counts and an outcome per call, never the prompt or the answer.

A module can also judge the moderation queue, declared under `moderationReviewer`, for the kinds an admin set to "review". The reviewer only answers. Core runs the round in `src/core/lib/moderation-review.ts`, reads each item again before applying anything, and decides through the same `decide` a moderator's button uses. An answer core cannot apply, a call that fails past its attempts, or two reviewers switched on all leave the item waiting for a person. An author may ask a person to look at a reviewer's rejection once (`src/core/lib/moderation-ask-person.ts`), and no reviewer touches that item again.

## Compiled, not loaded

A module ships React server components, and Next.js compiles those at build time. There is no runtime loader, so installing a module rebuilds the site and restarts it. That decision has operational consequences, from the restart window to a single app process per installation; they are in [How an install becomes a build](./build-lifecycle.md).

## Themes

A theme is a directory in `src/themes/<id>/` with a `theme.json`, validated by `src/core/lib/theme-manifest-schema.ts`, which is the reference for every field. Its modes (light, dark or any named variant) live in that one manifest; there are no separate dark themes and no inheritance between themes. Settings a theme declares are rendered by core at `/admin/theme/<group>`, so a theme author writes no React for them, and a theme overrides a core component only through a `ThemeComponentSlot` that core places. Those slots include the whole frame of a public page (`SiteShell`, `PageHeader`, `AuthFrame`, `Footer`), so a theme changes where things sit by replacing the frame, never by editing a page. A theme that replaces the bar or the footer draws it from the parts `@/core/sdk/theme` offers (`useNavLinks`, `useFooter`, `FooterModuleControls` and the like) rather than copying core's rules, so what an operator or a module puts there survives the theme.

A theme's components are compiled into every build, but its `stylesheet` is not: `src/core/lib/theme-files.ts` reads it from the theme's folder when a page asks for it, prefixes every selector with `[data-theme="<id>"]` (`src/core/lib/theme-stylesheet.ts`), and serves it with the pictures and fonts it points at. A change to a theme's look therefore shows on the next page load, while a change to its components still needs a build. The stylesheet is unlayered, which means it wins over Tailwind's utilities whatever order the two load in. A theme's `fontFiles` become `next/font/local` calls with preloading off, or a site would download the fonts of themes it is not wearing.

The filesystem is the source of truth for which themes exist: there is no `Theme` table. `ThemeState` holds the active theme and mode, `ThemeCustomization` an admin's token overrides per theme and mode, and `ThemeSetting` the values of a theme's settings.

## Data

One PostgreSQL database. The core schema is `prisma/schema.core.prisma`; each module that stores data ships its own `schema.prisma`, merged into `prisma/schema.prisma` for the installed set. How tables come and go without ever dropping an admin's data is in [Database](./database.md).

Redis holds rate-limit counters and caches. Production refuses to run its rate limiter without it rather than fall back to a per-process counter anyone can sidestep.

## Conventions are tests

Most rules in [AGENTS.md](../../AGENTS.md) are enforced by tests in `tests/unit/` that read the source as text. Why, and how to write one that can actually fail, is in [Conventions as tests](./gates.md).
