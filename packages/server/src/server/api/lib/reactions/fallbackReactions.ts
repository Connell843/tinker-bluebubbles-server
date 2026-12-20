/**
 * Emoji tapbacks (iOS 18 / macOS 15) reach a Mac that can't show them (macOS 14 and older) as a plain text message:
 * `Reacted 🤰 to “the message”`, `Reacted 🤰 to an image`, or `Removed 🤰 from “the message”`. This works out what
 * such a text is a reaction to, so the server can serve it as a real emoji tapback (type 2006, or 3006 for a
 * removal) on that message instead.
 *
 * Pure functions only: the database lookups live in FallbackReactionResolver.
 */

export type FallbackReaction = {
    removal: boolean;
    emoji: string;
    /** The quoted text, without the quotes, or null when the reaction names an attachment instead. */
    quoted: string | null;
    /** Whether the quote ended in an ellipsis, i.e. is the start of a longer text. */
    truncated: boolean;
    /** "image", "video", "audio" or "attachment" when the reaction names an attachment rather than quoting text. */
    attachmentKind: "image" | "video" | "audio" | "attachment" | null;
};

/** A message the reaction might be to, reduced to what matching needs. */
export type ReactionCandidate = {
    guid: string;
    text: string | null;
    dateCreated: number;
    /** Tapbacks, stickers, group events, and other fallback texts: never a reaction's target. */
    excluded: boolean;
    attachmentMimeTypes: string[];
    /** The message's parts (from the attributed body), each with its text or its attachment's MIME type. */
    parts: { part: number; text: string | null; mimeType: string | null }[];
};

export type ReactionTarget = { guid: string; part: number };

const EMOJI_TAPBACK = "2006";
const EMOJI_TAPBACK_REMOVED = "3006";

/** The emoji tapback type ids a fallback reaction becomes. */
export const fallbackReactionType = (reaction: FallbackReaction) =>
    reaction.removal ? EMOJI_TAPBACK_REMOVED : EMOJI_TAPBACK;

// "Reacted 🤰 to “…”", "Removed 🤰 from “…”", "Removed a 🤰 from …", "Reacted 🤰 to an image"
const FALLBACK_PATTERN = /^(Reacted|Removed)\s+(?:an?\s+)?(\S+)\s+(?:to|from|at)\s+([\s\S]+)$/u;

const ATTACHMENT_KINDS: { pattern: RegExp; kind: FallbackReaction["attachmentKind"] }[] = [
    { pattern: /^an?\s+(image|photo|picture|live photo|gif)$/i, kind: "image" },
    { pattern: /^an?\s+(video|movie)$/i, kind: "video" },
    { pattern: /^an?\s+(audio message|audio|voice message)$/i, kind: "audio" },
    { pattern: /^an?\s+(attachment|file|document|sticker|contact|location)$/i, kind: "attachment" }
];

const ELLIPSIS = /(…|\.\.\.)$/u;

/** Whether the string is one emoji (with any skin tone, ZWJ sequence, flag or keycap), as a tapback's emoji is. */
export const isSingleEmoji = (value: string): boolean => {
    if (!value || value.length > 32 || /\s/u.test(value)) return false;
    if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(value)) return false;
    // Letters or digits outside a keycap mean it's a word, not an emoji
    return !/[\p{L}]/u.test(value) && !/\p{N}(?!️?⃣)/u.test(value);
};

/** Reads a fallback reaction text, or returns null when the text isn't one. */
export const parseFallbackReaction = (text: string | null | undefined): FallbackReaction | null => {
    if (!text) return null;
    const match = text.trim().match(FALLBACK_PATTERN);
    if (!match) return null;

    const [, verb, emoji, target] = match;
    if (!isSingleEmoji(emoji)) return null;
    const removal = verb === "Removed";

    // A quoted text: “…” (curly) or "…" (straight), as long as the quote is the whole rest of the message
    const quote = target.match(/^[“"]([\s\S]*)[”"]$/u);
    if (quote) {
        const inner = quote[1];
        const truncated = ELLIPSIS.test(inner);
        const quoted = truncated ? inner.replace(ELLIPSIS, "") : inner;
        return { removal, emoji, quoted, truncated, attachmentKind: null };
    }

    for (const { pattern, kind } of ATTACHMENT_KINDS) {
        if (pattern.test(target.trim())) {
            return { removal, emoji, quoted: null, truncated: false, attachmentKind: kind };
        }
    }
    return null;
};

/** Text compared loosely: attachment placeholders dropped, whitespace collapsed, curly quotes made straight. */
export const normalizeForMatch = (text: string | null | undefined): string =>
    (text ?? "")
        .replace(/￼/gu, "")
        .replace(/[“”]/gu, '"')
        .replace(/[‘’]/gu, "'")
        .replace(/\s+/gu, " ")
        .trim();

const textMatches = (candidate: string | null, reaction: FallbackReaction): boolean => {
    const quoted = normalizeForMatch(reaction.quoted);
    const text = normalizeForMatch(candidate);
    if (!quoted || !text) return false;
    if (text === quoted) return true;
    // A cut-short quote is the start of the text; Apple also shortens long quotes without saying so
    return (reaction.truncated || quoted.length >= 20) && text.startsWith(quoted);
};

const kindMatches = (mimeType: string | null, kind: FallbackReaction["attachmentKind"]): boolean => {
    if (!mimeType) return kind === "attachment";
    if (kind === "image") return mimeType.startsWith("image/");
    if (kind === "video") return mimeType.startsWith("video/");
    if (kind === "audio") return mimeType.startsWith("audio/");
    return true;
};

/**
 * The message (and part) a fallback reaction sent at [reactionDate] is to: the most recent earlier message in the
 * chat whose text, or one of whose parts, matches the quote, or that has an attachment of the named kind. Null when
 * nothing matches, in which case the text is left as it is.
 *
 * [candidates] must be the chat's messages, in any order; ones after the reaction are skipped.
 */
export const findReactionTarget = (
    reaction: FallbackReaction,
    reactionDate: number,
    candidates: ReactionCandidate[]
): ReactionTarget | null => {
    const earlier = candidates
        .filter(c => !c.excluded && c.dateCreated <= reactionDate)
        .sort((a, b) => b.dateCreated - a.dateCreated);

    for (const candidate of earlier) {
        if (reaction.quoted !== null) {
            const part = candidate.parts.find(p => p.text && textMatches(p.text, reaction));
            if (part) return { guid: candidate.guid, part: part.part };
            if (textMatches(candidate.text, reaction)) return { guid: candidate.guid, part: 0 };
        } else {
            const part = candidate.parts.find(p => p.mimeType && kindMatches(p.mimeType, reaction.attachmentKind));
            if (part) return { guid: candidate.guid, part: part.part };
            if (candidate.attachmentMimeTypes.some(m => kindMatches(m, reaction.attachmentKind))) {
                return { guid: candidate.guid, part: 0 };
            }
        }
    }
    return null;
};
