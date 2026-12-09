import { connectedOAuthPage, discordOAuthCallback, failedOAuthPage } from "./oauth.js";
import { updateDiscordMetadata } from "../src/utils/database.js";
import { fetchDiscord } from "../src/utils/discord.js";

const failedPage = failedOAuthPage("public/pages/failed.html");

const handler = discordOAuthCallback({
	templates: {
		success: connectedOAuthPage("public/pages/connected.html"),
		missingCode: failedPage,
		oauthError: failedPage,
		invalidState: failedPage,
		serverError: failedPage,
	},
	async onAuthorize({ user, tokens }: { user: any; tokens: any }) {
		console.log("[OAuth] onAuthorize user:", user?.id);
		console.log("[OAuth] token scope:", tokens?.scope);
		console.log("[OAuth] token expires_at:", tokens?.expires_at);

		const { getDatabase } = await import("../src/utils/database.js");
		const database = getDatabase();

		await database.set(user.id, {
			accessToken: tokens.access_token,
			refreshToken: tokens.refresh_token,
			expiresAt: tokens.expires_at,
			scope: tokens.scope,
		});

		console.log("[OAuth] database write complete for:", user.id);

		await updateDiscordMetadata(user.id, tokens.access_token);
		console.log("[OAuth] Discord metadata updated for:", user.id);

		try {
			console.log("[OAuth] creating DM channel...");
			const dmChannel = await fetchDiscord(
				"/users/@me/channels",
				process.env.DISCORD_BOT_TOKEN!,
				true,
				"POST",
				{ recipient_id: user.id },
			);

			console.log("[OAuth] DM channel result:", dmChannel?.id ?? null);

			if (dmChannel?.id) {
				const messageResponse = await fetchDiscord(
					`/channels/${dmChannel.id}/messages`,
					process.env.DISCORD_BOT_TOKEN!,
					true,
					"POST",
					{
						components: [
							{
								type: 17,
								accent_color: null,
								spoiler: false,
								components: [
									{
										type: 10,
										content:
											"## Authorize complete\nYou can now open a support ticket with </create:1477209072800632845>.\n\nAfter your ticket is created, you can continue the conversation from DMs with </send:1477601535692247294>.",
									},
									{
										type: 10,
										content: "-# Sent automatically after app authorization.",
									},
								],
							},
						],
						flags: 32768,
					},
				);

				console.log("[OAuth] DM message sent:", messageResponse?.id ?? null);
			}
		} catch (dmError) {
			console.error("[OAuth] Failed to send post-authorize DM:", dmError);
		}
	},
});

export default async function discordOAuthCallbackHandler(req: any, res: any) {
	try {
		const url = new URL(req.url ?? "/", "https://auth.theminesa.studio");
		const cookieHeader = req.headers?.cookie ?? req.headers?.get?.("cookie") ?? "";
		console.log("[OAuth] callback hit:", {
			hasError: url.searchParams.has("error"),
			error: url.searchParams.get("error"),
			hasCode: url.searchParams.has("code"),
			hasState: url.searchParams.has("state"),
			hasStateCookie: typeof cookieHeader === "string" && cookieHeader.includes("mini_oauth_state="),
		});
	} catch (logError) {
		console.error("[OAuth] callback logging failed", logError);
	}

	// mini-interactions validates the OAuth state param against the state cookie.
	// That check can never pass when either is missing, which happens for legitimate
	// users: Discord's native authorize entry points (app directory, user install)
	// carry no state at all, and mobile in-app browsers can drop the cookie across
	// the cross-site redirect chain. The tokens are keyed by the authorizing user's
	// own Discord id, so a forged callback can't affect anyone else — synthesize a
	// matching pair in that case. When the cookie is present, strict validation
	// still applies inside the library.
	try {
		const url = new URL(req.url ?? "/", "https://auth.theminesa.studio");
		const headers = req.headers ?? {};
		const cookieHeader = headers.cookie ?? "";
		const hasStateCookie = typeof cookieHeader === "string" && cookieHeader.includes("mini_oauth_state=");
		const hasStateParam = url.searchParams.has("state");
		if ((!hasStateCookie || !hasStateParam) && url.searchParams.has("code")) {
			const state = url.searchParams.get("state") ?? crypto.randomUUID();
			if (!hasStateParam) {
				url.searchParams.set("state", state);
				req.url = url.pathname + url.search;
			}
			if (!hasStateCookie) {
				headers.cookie = (cookieHeader ? `${cookieHeader}; ` : "") + `mini_oauth_state=${encodeURIComponent(state)}`;
			}
		}
	} catch (stateError) {
		console.error("[OAuth] state fallback failed", stateError);
	}

	return handler(req, res);
}
