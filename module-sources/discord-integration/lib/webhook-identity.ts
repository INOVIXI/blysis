/**
 * Reading the name and picture an operator gave the site's Discord messages.
 *
 * Empty settings are not a blank identity: Discord then uses the name and
 * avatar set on the webhook itself. A fixed fallback in the sender would
 * override them on every message, which is why this file has no default name.
 */

/** Site settings that name what this site posts. */
export const WEBHOOK_NAME_KEY = "discord_webhook_name";
export const WEBHOOK_AVATAR_KEY = "discord_webhook_avatar";

export interface WebhookIdentity {
    username?: string;
    avatar_url?: string;
}

/**
 * The identity fields a webhook payload may carry.
 *
 * A name is cut to Discord's limit. An avatar must be a web address, the only
 * kind the service takes, so a picture uploaded to this site, stored as a
 * path, is sent as its address on `siteBase`. Anything else is left out
 * rather than sent wrong.
 */
export function webhookIdentityFields(values: Record<string, unknown>, siteBase?: string): WebhookIdentity {
    const out: WebhookIdentity = {};
    const name = typeof values[WEBHOOK_NAME_KEY] === "string" ? values[WEBHOOK_NAME_KEY].trim() : "";
    if (name) out.username = name.slice(0, 32);
    const avatar = typeof values[WEBHOOK_AVATAR_KEY] === "string" ? values[WEBHOOK_AVATAR_KEY].trim() : "";
    if (avatar) {
        try {
            const onThisSite = avatar.startsWith("/") && !avatar.startsWith("//") && siteBase;
            const url = onThisSite ? new URL(avatar, siteBase) : new URL(avatar);
            if (url.protocol === "http:" || url.protocol === "https:") out.avatar_url = url.href.slice(0, 1024);
        } catch {
            // A bad address is no avatar.
        }
    }
    return out;
}
