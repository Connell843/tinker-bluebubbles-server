import { Server } from "@server";
import { isEmpty } from "@server/helpers/utils";
import { Loggable } from "@server/lib/logging/Loggable";
import { TYPING_ABANDONED } from "@server/events";
import { Message } from "@server/databases/imessage/entity/Message";
import { AbandonedTyping } from "@server/databases/server/entity";
import { DEFAULT_TYPING_OPTIONS, TypingTracker } from "@server/api/lib/typing/typingTracker";

/** How often open typing sessions are checked for being abandoned. */
const CHECK_INTERVAL_MS = 15 * 1000;

/** Records are kept this long. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** How often old records are purged. */
const PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** What clients get for a record: in the `typing-abandoned` event and from GET /chat/:guid/typing/abandoned. */
export type AbandonedTypingResponse = {
    id: number;
    chatGuid: string;
    startedAt: number;
    stoppedAt: number;
    typingMs: number;
    bursts: number;
    recordedAt: number;
};

export const serializeAbandonedTyping = (row: AbandonedTyping): AbandonedTypingResponse => ({
    id: row.id,
    chatGuid: row.chatGuid,
    startedAt: row.startedAt?.getTime() ?? null,
    stoppedAt: row.stoppedAt?.getTime() ?? null,
    typingMs: row.typingMs,
    bursts: row.bursts,
    recordedAt: row.recordedAt?.getTime() ?? null
});

/**
 * Notices when someone starts typing in a chat and then sends nothing: after [abandoned_typing_minutes] (default 5)
 * with no message from them, it records the session and sends it to clients as a `typing-abandoned` event (socket
 * and push). Typing signals come from the Private API helper, so this needs the Private API; group chats have none.
 *
 * Fed by PrivateApiTypingEventHandler ([onTypingEvent]) and the message poller ([observeMessages]). The logic is in
 * TypingTracker; this keeps the timer, the records and the events.
 */
export class TypingTrackerService extends Loggable {
    tag = "TypingTrackerService";

    private tracker = new TypingTracker(DEFAULT_TYPING_OPTIONS);

    private checkTimer: NodeJS.Timeout = null;

    private purgeTimer: NodeJS.Timeout = null;

    get enabled(): boolean {
        return (
            !!(Server().repo.getConfig("track_abandoned_typing") as boolean) &&
            !!(Server().repo.getConfig("enable_private_api") as boolean)
        );
    }

    get waitMs(): number {
        const minutes = Number(Server().repo.getConfig("abandoned_typing_minutes"));
        return (Number.isFinite(minutes) && minutes > 0 ? minutes : 5) * 60 * 1000;
    }

    private get repo() {
        return Server().repo.abandonedTyping();
    }

    async start() {
        if (!this.checkTimer) this.checkTimer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
        if (!this.purgeTimer) this.purgeTimer = setInterval(() => this.purge(), PURGE_INTERVAL_MS);
        await this.purge();
    }

    stop() {
        if (this.checkTimer) clearInterval(this.checkTimer);
        if (this.purgeTimer) clearInterval(this.purgeTimer);
        this.checkTimer = null;
        this.purgeTimer = null;
        this.tracker.clear();
    }

    /** A typing event from the Private API: "started-typing" and "typing" mean typing, "stopped-typing" not. */
    onTypingEvent(chatGuid: string, event: string) {
        if (!this.enabled || isEmpty(chatGuid)) return;
        this.tracker.onTyping(chatGuid, event !== "stopped-typing", Date.now());
    }

    /** Messages from the poller: one from them in a chat ends that chat's session as sent. */
    observeMessages(messages: Message[]) {
        if (!this.enabled || isEmpty(messages)) return;
        for (const message of messages) {
            if (!message || message.isFromMe) continue;
            for (const chat of message.chats ?? []) {
                if (chat?.guid) this.tracker.onMessage(chat.guid);
            }
        }
    }

    /** Records the sessions that are now abandoned, and tells clients. */
    async check() {
        if (!this.enabled) {
            this.tracker.clear();
            return;
        }
        this.tracker.setWaitMs(this.waitMs);
        const abandoned = this.tracker.collect(Date.now());
        for (const item of abandoned) {
            try {
                const row = new AbandonedTyping();
                row.chatGuid = item.chatGuid;
                row.startedAt = new Date(item.startedAt);
                row.stoppedAt = new Date(item.stoppedAt);
                row.typingMs = Math.round(item.typingMs);
                row.bursts = item.bursts;
                row.recordedAt = new Date();
                const saved = await this.repo.save(row);
                this.log.debug(`Typing without sending recorded in ${item.chatGuid}`);
                await Server().emitMessage(TYPING_ABANDONED, serializeAbandonedTyping(saved), "normal");
            } catch (ex: any) {
                this.log.warn(`Failed to record typing without sending: ${ex?.message ?? String(ex)}`);
            }
        }
    }

    /** A chat's records, newest first: those that stopped after [after] (epoch ms), at most [limit]. */
    async getForChat(chatGuid: string, { after = 0, limit = 50 }: { after?: number; limit?: number } = {}) {
        const rows = await this.repo
            .createQueryBuilder()
            .where("chat_guid = :chatGuid AND stopped_at > :after", { chatGuid, after })
            .orderBy("stopped_at", "DESC")
            .limit(Math.min(Math.max(limit, 1), 500))
            .getMany();
        return rows.map(serializeAbandonedTyping);
    }

    /** Drops records older than the retention period. */
    async purge() {
        try {
            // Compared as epoch milliseconds, the way EpochDateTransformer stores them
            const result = await this.repo
                .createQueryBuilder()
                .delete()
                .where("recorded_at < :before", { before: Date.now() - RETENTION_MS })
                .execute();
            if ((result.affected ?? 0) > 0) this.log.debug(`Purged ${result.affected} typing records`);
        } catch (ex: any) {
            this.log.warn(`Failed to purge typing records: ${ex?.message ?? String(ex)}`);
        }
    }

    /** Deletes every record, e.g. when the feature is turned off. */
    async clearRecords() {
        try {
            this.tracker.clear();
            await this.repo.clear();
        } catch (ex: any) {
            this.log.warn(`Failed to clear typing records: ${ex?.message ?? String(ex)}`);
        }
    }
}
