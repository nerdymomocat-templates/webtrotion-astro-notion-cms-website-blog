import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sanitizeHtml from "sanitize-html";
import { BUILD_FOLDER_PATHS } from "../constants";
import { getTweet } from "../components/notion-blocks/embeds/astro-tweet/src/api/get-tweet";
import type { Tweet } from "../components/notion-blocks/embeds/astro-tweet/src/api/types";
import { enrichTweet } from "../components/notion-blocks/embeds/astro-tweet/src/utils";

const RETRY_DURATION = 15 * 60 * 1000;
const REQUEST_TIMEOUT = 10_000;

type CachedTweetEmbed = { kind: "tweet"; tweet: Tweet } | { kind: "oembed"; html: string };

type TweetEmbed = CachedTweetEmbed | { kind: "unavailable"; expiresAt: number; error: string };

const requests = new Map<string, { promise: Promise<TweetEmbed>; expiresAt?: number }>();

function isCachedEmbed(value: unknown, id: string): value is CachedTweetEmbed {
	if (!value || typeof value !== "object") return false;
	const entry = value as CachedTweetEmbed;
	if (entry.kind === "tweet")
		return entry.tweet?.__typename === "Tweet" && entry.tweet.id_str === id;
	return entry.kind === "oembed" && typeof entry.html === "string" && !!entry.html;
}

async function saveEmbed(file: string, embed: CachedTweetEmbed) {
	const temporaryFile = `${file}.${randomUUID()}.tmp`;
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(temporaryFile, JSON.stringify(embed), "utf-8");
		await rename(temporaryFile, file);
	} catch (error) {
		console.warn("Could not save tweet cache:", error);
		await rm(temporaryFile, { force: true }).catch(() => {});
	}
}

async function fetchEmbed(id: string, fetchOptions?: RequestInit): Promise<TweetEmbed> {
	try {
		const tweet = await getTweet(id, {
			...fetchOptions,
			signal: fetchOptions?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT),
		});
		if (tweet?.__typename === "Tweet" && tweet.id_str === id) {
			// Validate the data using the same enrichment step as the full tweet renderer.
			enrichTweet(structuredClone(tweet));
			return { kind: "tweet", tweet };
		}
	} catch {
		// The syndication endpoint can fail independently of the documented oEmbed API.
	}

	try {
		const url = new URL("https://publish.x.com/oembed");
		url.searchParams.set("url", `https://x.com/i/status/${id}`);
		url.searchParams.set("omit_script", "true");
		url.searchParams.set("dnt", "true");
		const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
		if (!response.ok) throw new Error(`oEmbed HTTP ${response.status}`);
		const data = (await response.json()) as { html?: string };
		if (typeof data.html !== "string") throw new Error("Missing oEmbed HTML");
		const html = sanitizeHtml(data.html, {
			allowedTags: ["blockquote", "p", "br", "a", "span"],
			allowedAttributes: { a: ["href"], p: ["lang", "dir"] },
			allowedSchemes: ["http", "https"],
			allowProtocolRelative: false,
		});
		if (!html.trim()) throw new Error("Empty oEmbed HTML");
		return { kind: "oembed", html };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { kind: "unavailable", expiresAt: Date.now() + RETRY_DURATION, error: message };
	}
}

async function loadEmbed(id: string): Promise<TweetEmbed> {
	const file = path.join(BUILD_FOLDER_PATHS.tweetCache, `${id}.json`);
	try {
		const cached: unknown = JSON.parse(await readFile(file, "utf-8"));
		if (isCachedEmbed(cached, id)) return cached;
	} catch {
		// A missing or unreadable cache can be rebuilt from the source.
	}
	const embed = await fetchEmbed(id);
	if (embed.kind === "unavailable") {
		console.warn(`Could not load tweet ${id}: ${embed.error}`);
	} else {
		await saveEmbed(file, embed);
	}
	return embed;
}

export async function getCachedTweetEmbed(
	id: string,
	fetchOptions?: RequestInit,
): Promise<TweetEmbed> {
	if (!/^\d{1,40}$/.test(id)) {
		return {
			kind: "unavailable",
			expiresAt: Date.now() + RETRY_DURATION,
			error: "Invalid tweet ID",
		};
	}
	// Custom request options can affect the response. Keep those results outside the shared cache.
	if (fetchOptions) return fetchEmbed(id, fetchOptions);
	const existing = requests.get(id);
	if (existing && (existing.expiresAt === undefined || existing.expiresAt > Date.now())) {
		return existing.promise;
	}
	const request: { promise: Promise<TweetEmbed>; expiresAt?: number } = {
		promise: loadEmbed(id),
	};
	requests.set(id, request);
	const embed = await request.promise;
	if (embed.kind === "unavailable") request.expiresAt = embed.expiresAt;
	return embed;
}

/** A missing tweet must be retried even when its surrounding page has not changed. */
export function hasRetryableTweetEmbeds(html: string, now = Date.now()): boolean {
	for (const match of html.matchAll(/\bdata-tweet-retry-at=["'](\d+)["']/g)) {
		if (Number(match[1]) <= now) return true;
	}
	return false;
}
