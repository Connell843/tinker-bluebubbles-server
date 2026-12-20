import { Server } from "@server";
import { isEmpty } from "@server/helpers/utils";
import { getLogger } from "@server/lib/logging/Loggable";
import type { Message } from "@server/databases/imessage/entity/Message";
import type { MessageResponse } from "@server/types";
import {
    FallbackReaction,
    ReactionCandidate,
    ReactionTarget,
    fallbackReactionType,
    findReactionTarget,
    parseFallbackReaction
} from "./fallbackReactions";

/** How many earlier messages in the chat are searched for a reaction's target. */
const SEARCH_DEPTH = 200;

/** Resolved targets (or null for "no match") by reaction guid, so a message is only looked up once. */
const MAX_CACHED = 5000;
const cache = new Map<string, ReactionTarget | null>();

const remember = (guid: string, target: ReactionTarget | null) => {
    cache.delete(guid);
    cache.set(guid, target);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
};

const EMOJI_TYPES = ["2006", "3006"];

/** The chat a message is in: from its loaded chats, or chat.db's join table when they weren't loaded. */
const chatGuidOf = async (message: Message): Promise<string | null> => {
    const loaded = message.chats?.[0]?.guid;
    if (loaded) return loaded;
    const rows = await Server().iMessageRepo.db.query(
        "SELECT chat.guid AS guid FROM chat " +
            "JOIN chat_message_join ON chat_message_join.chat_id = chat.ROWID " +
            "WHERE chat_message_join.message_id = ? LIMIT 1",
        [message.ROWID]
    );
    return rows?.[0]?.guid ?? null;
};

/** A message's parts from its attributed body: each part's text, or its attachment's MIME type. */
const partsOf = (message: Message): ReactionCandidate["parts"] => {
    const body: any = message.attributedBody?.[0];
    if (!body?.string || isEmpty(body?.runs)) return [];
    const byPart = new Map<number, { text: string; mimeType: string | null }>();
    for (const run of body.runs as any[]) {
        const part = run?.attributes?.__kIMMessagePartAttributeName;
        const range = run?.range;
        if (typeof part !== "number" || !Array.isArray(range) || range.length !== 2) continue;
        const entry = byPart.get(part) ?? { text: "", mimeType: null };
        const attachmentGuid = run.attributes.__kIMFileTransferGUIDAttributeName;
        if (attachmentGuid) {
            const attachment = (message.attachments ?? []).find(a => a.guid === attachmentGuid);
            entry.mimeType = entry.mimeType ?? attachment?.getMimeType() ?? "application/octet-stream";
        } else {
            entry.text += String(body.string).substring(range[0], range[0] + range[1]);
        }
        byPart.set(part, entry);
    }
    return [...byPart.entries()].map(([part, { text, mimeType }]) => ({ part, text: text || null, mimeType }));
};

const toCandidate = (message: Message): ReactionCandidate => {
    const text = message.universalText(true);
    return {
        guid: message.guid,
        text,
        dateCreated: message.dateCreated?.getTime() ?? 0,
        excluded:
            !!message.associatedMessageGuid ||
            (message.itemType ?? 0) !== 0 ||
            parseFallbackReaction(text) !== null,
        attachmentMimeTypes: (message.attachments ?? []).map(a => a.getMimeType()),
        parts: partsOf(message)
    };
};

/**
 * Serves emoji tapbacks that reached this Mac as fallback text (`Reacted 🤰 to “…”`, see fallbackReactions.ts) as
 * real ones: the response gets the target in associatedMessageGuid (`p:<part>/<guid>`), type 2006 (3006 for a
 * removal) and the emoji in associatedMessageEmoji. Also fills in the emoji of a real 2006/3006 tapback that has none,
 * from its text. The message's text is left as it is, so a client that doesn't know tapbacks still shows it.
 *
 * [messages] and [responses] are parallel, as MessageSerializer builds them. Never throws: a message it can't place is
 * left as it was.
 */
export const applyFallbackReactions = async (messages: Message[], responses: MessageResponse[]) => {
    const log = getLogger("FallbackReactions");
    const pending: { index: number; message: Message; reaction: FallbackReaction }[] = [];

    for (let index = 0; index < messages.length; index++) {
        const message = messages[index];
        if (!message || !responses[index]) continue;
        const text = message.universalText(true);

        // A real emoji tapback whose emoji this Mac didn't store: take it from the text
        if (EMOJI_TYPES.includes(String(message.associatedMessageType))) {
            if (!responses[index].associatedMessageEmoji) {
                const reaction = parseFallbackReaction(text);
                if (reaction) responses[index].associatedMessageEmoji = reaction.emoji;
            }
            continue;
        }

        if (message.associatedMessageGuid || (message.itemType ?? 0) !== 0) continue;
        const reaction = parseFallbackReaction(text);
        if (reaction) pending.push({ index, message, reaction });
    }
    if (isEmpty(pending)) return;

    // Look up each chat's recent messages once for all its fallback reactions
    const byChat = new Map<string, typeof pending>();
    for (const item of pending) {
        try {
            if (cache.has(item.message.guid)) {
                apply(item, cache.get(item.message.guid), responses);
                continue;
            }
            const chatGuid = await chatGuidOf(item.message);
            if (!chatGuid) continue;
            byChat.set(chatGuid, [...(byChat.get(chatGuid) ?? []), item]);
        } catch (ex: any) {
            log.debug(`Failed to find the chat of a fallback reaction: ${ex?.message ?? String(ex)}`);
        }
    }

    for (const [chatGuid, items] of byChat) {
        try {
            const latest = Math.max(...items.map(i => i.message.dateCreated?.getTime() ?? 0));
            const [recent] = await Server().iMessageRepo.getMessages({
                chatGuid,
                before: new Date(latest),
                limit: SEARCH_DEPTH,
                withAttachments: true,
                sort: "DESC"
            });
            const candidates = recent.map(toCandidate);
            for (const item of items) {
                const date = item.message.dateCreated?.getTime() ?? 0;
                const target = findReactionTarget(
                    item.reaction,
                    date,
                    candidates.filter(c => c.guid !== item.message.guid)
                );
                remember(item.message.guid, target);
                apply(item, target, responses);
            }
        } catch (ex: any) {
            log.debug(`Failed to place fallback reactions: ${ex?.message ?? String(ex)}`);
        }
    }
};

const apply = (
    item: { index: number; reaction: FallbackReaction },
    target: ReactionTarget | null,
    responses: MessageResponse[]
) => {
    if (!target) return;
    const response = responses[item.index];
    response.associatedMessageGuid = `p:${target.part}/${target.guid}`;
    response.associatedMessageType = fallbackReactionType(item.reaction);
    response.associatedMessageEmoji = item.reaction.emoji;
};
