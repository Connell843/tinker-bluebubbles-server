import { In } from "typeorm";
import { Server } from "@server";
import { isMinVentura } from "@server/env";
import { isEmpty, isNotEmpty } from "@server/helpers/utils";
import { Loggable } from "@server/lib/logging/Loggable";
import { Message } from "@server/databases/imessage/entity/Message";
import { SavedMessage } from "@server/databases/server/entity";

/** How long a copy is kept for a message that is never unsent. Apple allows an unsend for two minutes. */
const KEEP_UNTOUCHED_MS = 1000 * 60 * 60 * 24;

/** How long a copy of an unsent message is kept, so a client that was offline for a while still gets it. */
export const DEFAULT_SAVED_UNSENT_DAYS = 30;

/** Purges run at startup and then this often. */
const PURGE_INTERVAL_MS = 1000 * 60 * 60 * 6;

/** Most guids [SavedMessageService.seen] remembers before it forgets the oldest. */
const MAX_SEEN = 5000;

/**
 * Keeps a copy of each message's content as the poller first sees it, so that the content can still be served
 * after the message is unsent. Apple clears an unsent message's text and body in chat.db, and clients that hadn't
 * stored the message before then (offline, push lost, resynced) otherwise have nothing to show.
 *
 * Copies are taken by [observe], called by the message poller on every poll, and attached to unsent messages by
 * the message serializer as `unsentContent`.
 */
export class SavedMessageService extends Loggable {
    tag = "SavedMessageService";

    private purgeTimer: NodeJS.Timeout = null;

    /**
     * The guids copied in this run, with the edit date the copy was taken at. A poll sees the same message more than
     * once (every read or delivery update), and this keeps that from rewriting the row each time.
     */
    private seen = new Map<string, number>();

    get enabled(): boolean {
        return isMinVentura && (Server().repo.getConfig("save_unsent_messages") as boolean);
    }

    get retentionDays(): number {
        const days = Number(Server().repo.getConfig("saved_unsent_days"));
        return Number.isFinite(days) && days > 0 ? days : DEFAULT_SAVED_UNSENT_DAYS;
    }

    private get repo() {
        return Server().repo.savedMessages();
    }

    async start() {
        await this.purge();
        this.purgeTimer = setInterval(() => this.purge(), PURGE_INTERVAL_MS);
    }

    stop() {
        if (this.purgeTimer) clearInterval(this.purgeTimer);
        this.purgeTimer = null;
    }

    /** Whether the message has been unsent, in whole or in part. */
    static isUnsent(message: Message): boolean {
        return !!message.dateRetracted || !!message.hasUnsentParts;
    }

    /** Whether the message is one a person sent with something in it (not a tapback, group event or empty row). */
    static hasContent(message: Message): boolean {
        if ((message.itemType ?? 0) !== 0) return false;
        if (isNotEmpty(message.associatedMessageGuid)) return false;
        return (
            isNotEmpty(message.universalText()) || isNotEmpty(message.subject) || isNotEmpty(message.attachments ?? [])
        );
    }

    /**
     * Copies the messages that still have their content, and marks the ones that have come back unsent. A message
     * that is already unsent is never copied: what's left of it would replace the fuller copy taken before.
     */
    async observe(messages: Message[]) {
        if (!this.enabled || isEmpty(messages)) return;

        const toSave: SavedMessage[] = [];
        const unsentGuids: string[] = [];
        const now = new Date();
        for (const message of messages) {
            if (!message?.guid) continue;
            if (SavedMessageService.isUnsent(message)) {
                unsentGuids.push(message.guid);
                continue;
            }
            if (!SavedMessageService.hasContent(message)) continue;

            const edited = message.dateEdited?.getTime() ?? 0;
            if (this.seen.get(message.guid) === edited) continue;

            const copy = new SavedMessage();
            copy.guid = message.guid;
            copy.chatGuid = message.chats?.[0]?.guid ?? null;
            copy.text = message.universalText(true);
            copy.subject = message.subject ?? null;
            // Round-tripped through JSON so it's stored in exactly the shape the API serves
            copy.attributedBody = message.attributedBody ? JSON.parse(JSON.stringify(message.attributedBody)) : null;
            copy.attachments = isNotEmpty(message.attachments ?? [])
                ? message.attachments.map(a => ({
                      guid: a.guid,
                      transferName: a.transferName ?? null,
                      mimeType: a.mimeType ?? null,
                      totalBytes: a.totalBytes ?? null
                  }))
                : null;
            copy.dateCreated = message.dateCreated ?? null;
            copy.savedAt = now;
            copy.unsentAt = null;
            toSave.push(copy);
        }

        try {
            if (isNotEmpty(toSave)) {
                await this.repo.save(toSave);
                for (const copy of toSave) this.remember(copy.guid, messages);
            }
            if (isNotEmpty(unsentGuids)) {
                // Written as SQL: dates are stored as epoch milliseconds, and in an object `where` TypeORM runs
                // EpochDateTransformer on IsNull() itself, which throws
                await this.repo
                    .createQueryBuilder()
                    .update()
                    .set({ unsentAt: () => String(now.getTime()) })
                    .where("guid IN (:...guids) AND unsent_at IS NULL", { guids: unsentGuids })
                    .execute();
            }
        } catch (ex: any) {
            this.log.warn(`Failed to save message copies: ${ex?.message ?? String(ex)}`);
        }
    }

    private remember(guid: string, messages: Message[]) {
        const message = messages.find(m => m.guid === guid);
        this.seen.delete(guid);
        this.seen.set(guid, message?.dateEdited?.getTime() ?? 0);
        // A Map iterates in insertion order, so the first key is the oldest
        while (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.keys().next().value);
    }

    /** The saved copies of the given messages, by guid. Only those that have one are in the map. */
    async getCopies(guids: string[]): Promise<Map<string, SavedMessage>> {
        const copies = new Map<string, SavedMessage>();
        if (isEmpty(guids)) return copies;
        try {
            for (const copy of await this.repo.find({ where: { guid: In(guids) } })) copies.set(copy.guid, copy);
        } catch (ex: any) {
            this.log.warn(`Failed to load message copies: ${ex?.message ?? String(ex)}`);
        }
        return copies;
    }

    /** Drops copies of messages that weren't unsent once the unsend window is long past, and old unsent ones. */
    async purge() {
        try {
            // Compared as epoch milliseconds, the way EpochDateTransformer stores them
            const now = Date.now();
            const untouched = await this.repo
                .createQueryBuilder()
                .delete()
                .where("unsent_at IS NULL AND saved_at < :before", { before: now - KEEP_UNTOUCHED_MS })
                .execute();
            const unsent = await this.repo
                .createQueryBuilder()
                .delete()
                .where("unsent_at IS NOT NULL AND unsent_at < :before", {
                    before: now - this.retentionDays * 24 * 60 * 60 * 1000
                })
                .execute();
            const removed = (untouched.affected ?? 0) + (unsent.affected ?? 0);
            if (removed > 0) this.log.debug(`Purged ${removed} saved message copies`);
        } catch (ex: any) {
            this.log.warn(`Failed to purge saved message copies: ${ex?.message ?? String(ex)}`);
        }
    }

    /** Deletes every saved copy, e.g. when the feature is turned off. */
    async clear() {
        try {
            await this.repo.clear();
            this.seen.clear();
        } catch (ex: any) {
            this.log.warn(`Failed to clear saved message copies: ${ex?.message ?? String(ex)}`);
        }
    }
}
