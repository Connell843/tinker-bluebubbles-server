import fs from "fs";
import path from "path";
import * as mime from "mime-types";
import { In } from "typeorm";
import { Server } from "@server";
import { isMinVentura } from "@server/env";
import { isEmpty, isNotEmpty } from "@server/helpers/utils";
import { Loggable } from "@server/lib/logging/Loggable";
import { FileSystem } from "@server/fileSystem";
import { Message } from "@server/databases/imessage/entity/Message";
import { SavedMessage } from "@server/databases/server/entity";
import type { SavedAttachment } from "@server/databases/server/entity/SavedMessage";
import { savedAttachmentPath, savedMessageDir } from "./savedFiles";

// As FileSystem loads it
const { rimrafSync } = require("rimraf");

/** How long a copy is kept for a message that is never unsent. Apple allows an unsend for two minutes. */
const KEEP_UNTOUCHED_MS = 1000 * 60 * 60 * 24;

/** How long a copy of an unsent message is kept, so a client that was offline for a while still gets it. */
export const DEFAULT_SAVED_UNSENT_DAYS = 30;

/** Purges run at startup and then this often. */
const PURGE_INTERVAL_MS = 1000 * 60 * 60 * 6;

/** Most guids [SavedMessageService.seen] remembers before it forgets the oldest. */
const MAX_SEEN = 5000;

/** Attachment files larger than this aren't kept. */
const MAX_SAVED_ATTACHMENT_BYTES = 500 * 1024 * 1024;

/** How long an attachment that hasn't finished downloading is waited for before giving up on keeping it. */
const PENDING_WINDOW_MS = 1000 * 60 * 15;

/** Most attachments waited for at once. */
const MAX_PENDING = 500;

/** An attachment of a copied message whose file is still to be copied. */
type PendingCopy = {
    messageGuid: string;
    attachmentGuid: string;
    fileName: string;
    filePath: string | null;
    totalBytes: number | null;
    until: number;
};

/**
 * Keeps a copy of each message's content as the poller first sees it, so that the content can still be served
 * after the message is unsent. Apple clears an unsent message's text and body in chat.db, and clients that hadn't
 * stored the message before then (offline, push lost, resynced) otherwise have nothing to show.
 *
 * Copies are taken by [observe], called by the message poller on every poll, and attached to unsent messages by
 * the message serializer as `unsentContent`.
 *
 * Attachment files are kept too, under SavedMessages in the server's data folder, and served by
 * GET /message/:guid/unsent/:attachmentGuid. They're copied with a clone where the disk supports it (APFS), which
 * takes no extra space until Messages deletes the original, as it does when the message is unsent.
 */
export class SavedMessageService extends Loggable {
    tag = "SavedMessageService";

    private purgeTimer: NodeJS.Timeout = null;

    /**
     * The guids copied in this run, with the edit date the copy was taken at. A poll sees the same message more than
     * once (every read or delivery update), and this keeps that from rewriting the row each time.
     */
    private seen = new Map<string, number>();

    /** Attachments whose file is waited for, by "<message guid>/<attachment guid>". Retried on every poll. */
    private pending = new Map<string, PendingCopy>();

    /** The folder saved attachment files are kept in. */
    get attachmentsRoot(): string {
        return path.join(FileSystem.baseDir, "SavedMessages");
    }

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
                      // Also the saved file's name, so there's always one
                      transferName: a.transferName ?? (a.filePath ? path.basename(a.filePath) : null),
                      mimeType: a.mimeType ?? null,
                      totalBytes: a.totalBytes ?? null
                  }))
                : null;
            for (const attachment of message.attachments ?? []) {
                this.queueAttachment({
                    messageGuid: message.guid,
                    attachmentGuid: attachment.guid,
                    fileName:
                        attachment.transferName ?? (attachment.filePath ? path.basename(attachment.filePath) : ""),
                    filePath: attachment.filePath ?? null,
                    totalBytes: attachment.totalBytes ?? null,
                    until: now.getTime() + PENDING_WINDOW_MS
                });
            }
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

        await this.copyPending();
    }

    private queueAttachment(item: PendingCopy) {
        if (!item.attachmentGuid || this.pending.size >= MAX_PENDING) return;
        const key = `${item.messageGuid}/${item.attachmentGuid}`;
        if (this.pending.has(key)) return;
        const target = savedAttachmentPath(this.attachmentsRoot, item.messageGuid, item.attachmentGuid, item.fileName);
        if (fs.existsSync(target)) return;
        this.pending.set(key, item);
    }

    /**
     * Copies the attachments waited for whose file is now complete on disk. An incoming attachment is usually still
     * downloading when its message is first seen, so whatever isn't there yet is tried again on the next poll (an
     * attachment finishing its download changes chat.db, which polls), until [PENDING_WINDOW_MS] runs out.
     */
    private async copyPending() {
        if (this.pending.size === 0) return;
        const now = Date.now();
        for (const [key, item] of [...this.pending.entries()]) {
            if (now > item.until) {
                this.pending.delete(key);
                continue;
            }
            try {
                let source = item.filePath ? FileSystem.getRealPath(item.filePath) : null;
                if (!source || !fs.existsSync(source)) {
                    // Its path or size may only have been filled in since the message was read
                    const attachment = await Server().iMessageRepo.getAttachment(item.attachmentGuid);
                    if (attachment?.filePath) {
                        item.filePath = attachment.filePath;
                        item.totalBytes = attachment.totalBytes ?? item.totalBytes;
                        source = FileSystem.getRealPath(attachment.filePath);
                    }
                }
                if (!source || !fs.existsSync(source)) continue;

                const size = (await fs.promises.stat(source)).size;
                // Still downloading
                if (size === 0 || (item.totalBytes && size < item.totalBytes)) continue;
                if (size > MAX_SAVED_ATTACHMENT_BYTES) {
                    this.pending.delete(key);
                    continue;
                }

                const target = savedAttachmentPath(
                    this.attachmentsRoot,
                    item.messageGuid,
                    item.attachmentGuid,
                    item.fileName
                );
                await fs.promises.mkdir(path.dirname(target), { recursive: true });
                // A clone on APFS (no space used until the original goes); a plain copy anywhere else
                await fs.promises.copyFile(source, target, fs.constants.COPYFILE_FICLONE);
                this.pending.delete(key);
            } catch (ex: any) {
                this.log.debug(`Failed to keep an attachment: ${ex?.message ?? String(ex)}`);
            }
        }
    }

    /** Whether the file of a message's attachment was kept. */
    isAttachmentSaved(messageGuid: string, attachment: SavedAttachment): boolean {
        return fs.existsSync(
            savedAttachmentPath(this.attachmentsRoot, messageGuid, attachment.guid, attachment.transferName)
        );
    }

    /** The kept file of a message's attachment, with what to serve it as, or null when it wasn't kept. */
    async getSavedAttachment(
        messageGuid: string,
        attachmentGuid: string
    ): Promise<{ path: string; mimeType: string; name: string } | null> {
        const copy = (await this.getCopies([messageGuid])).get(messageGuid);
        const attachment = (copy?.attachments ?? []).find(a => a.guid === attachmentGuid);
        if (!attachment) return null;
        const file = savedAttachmentPath(this.attachmentsRoot, messageGuid, attachmentGuid, attachment.transferName);
        if (!fs.existsSync(file)) return null;
        return {
            path: file,
            mimeType: attachment.mimeType || mime.lookup(file) || "application/octet-stream",
            name: attachment.transferName ?? path.basename(file)
        };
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

    /**
     * Drops copies of messages that weren't unsent once the unsend window is long past, and old unsent ones, with
     * their kept attachment files.
     */
    async purge() {
        try {
            // Compared as epoch milliseconds, the way EpochDateTransformer stores them
            const now = Date.now();
            const expired: { guid: string }[] = await this.repo
                .createQueryBuilder()
                .select("guid")
                .where(
                    "(unsent_at IS NULL AND saved_at < :untouched) OR (unsent_at IS NOT NULL AND unsent_at < :unsent)",
                    { untouched: now - KEEP_UNTOUCHED_MS, unsent: now - this.retentionDays * 24 * 60 * 60 * 1000 }
                )
                .getRawMany();
            const guids = expired.map(row => row.guid).filter(guid => isNotEmpty(guid));
            // In batches, to stay under SQLite's limit on query parameters
            for (let i = 0; i < guids.length; i += 500) {
                const batch = guids.slice(i, i + 500);
                await this.repo.createQueryBuilder().delete().where("guid IN (:...guids)", { guids: batch }).execute();
                for (const guid of batch) {
                    rimrafSync(savedMessageDir(this.attachmentsRoot, guid));
                }
            }
            if (guids.length > 0) this.log.debug(`Purged ${guids.length} saved message copies`);
        } catch (ex: any) {
            this.log.warn(`Failed to purge saved message copies: ${ex?.message ?? String(ex)}`);
        }
    }

    /** Deletes every saved copy, e.g. when the feature is turned off. */
    async clear() {
        try {
            await this.repo.clear();
            this.seen.clear();
            this.pending.clear();
            rimrafSync(this.attachmentsRoot);
        } catch (ex: any) {
            this.log.warn(`Failed to clear saved message copies: ${ex?.message ?? String(ex)}`);
        }
    }
}
