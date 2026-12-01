import { describe, expect, it } from "vitest";
import { webhookIdentityFields } from "@/modules/discord-integration/lib/webhook-identity";

describe("the name and picture a site sets for its Discord messages", () => {
    it("uses the name and avatar an operator typed", () => {
        expect(webhookIdentityFields({
            discord_webhook_name: "Vanilya",
            discord_webhook_avatar: "https://example.com/logo.png",
        })).toEqual({ username: "Vanilya", avatar_url: "https://example.com/logo.png" });
    });

    it("sends nothing when neither is set, so the webhook's own identity stays", () => {
        expect(webhookIdentityFields({})).toEqual({});
        expect(webhookIdentityFields({ discord_webhook_name: "  ", discord_webhook_avatar: "" })).toEqual({});
    });

    it("cuts a name to the service's limit", () => {
        const result = webhookIdentityFields({ discord_webhook_name: "x".repeat(50) });
        expect(result.username).toHaveLength(32);
    });

    it("drops an avatar that is not a web address", () => {
        expect(webhookIdentityFields({ discord_webhook_avatar: "file:///etc/passwd" })).toEqual({});
        expect(webhookIdentityFields({ discord_webhook_avatar: "not a url" })).toEqual({});
    });

    it("sends a picture uploaded to the site as its full address, the only kind Discord fetches", () => {
        expect(webhookIdentityFields({ discord_webhook_avatar: "/uploads/logo.png" }, "http://203.0.113.5:3000/"))
            .toEqual({ avatar_url: "http://203.0.113.5:3000/uploads/logo.png" });
        expect(webhookIdentityFields({ discord_webhook_avatar: "//elsewhere.example/logo.png" }, "https://site.example"))
            .toEqual({});
    });
});
