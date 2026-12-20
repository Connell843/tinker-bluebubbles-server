/**
 * Works out when someone started typing in a chat and then never sent anything: the "typed but didn't send" tracker.
 *
 * A typing session starts with their first typing signal. Pauses shorter than [TypingTrackerOptions.mergeGapMs] stay
 * in the same session, so stop-and-start typing is one session with several bursts. A session is abandoned when no
 * message from them arrives within [TypingTrackerOptions.waitMs] of their last typing. Any message from them in the
 * chat ends the session as sent.
 *
 * Pure state only, with the time passed in, so it can be tested without timers. TypingTrackerService feeds it the
 * Private API's typing events and the poller's messages, and calls [TypingTracker.collect] on a timer.
 */

export type TypingTrackerOptions = {
    /** How long after their last typing a session counts as abandoned. */
    waitMs: number;
    /** Typing again within this long of stopping continues the session. */
    mergeGapMs: number;
    /** A burst with no typing signal for this long is treated as stopped (a stuck indicator). */
    staleMs: number;
};

export const DEFAULT_TYPING_OPTIONS: TypingTrackerOptions = {
    waitMs: 5 * 60 * 1000,
    mergeGapMs: 60 * 1000,
    staleMs: 60 * 1000
};

/** A typing session that ended without a message. */
export type AbandonedTyping = {
    chatGuid: string;
    /** When they first started typing (epoch ms). */
    startedAt: number;
    /** Their last typing signal (epoch ms). */
    stoppedAt: number;
    /** How long they were actually typing, over all bursts (ms). */
    typingMs: number;
    /** How many times they started typing in this session. */
    bursts: number;
};

type Session = {
    startedAt: number;
    lastTypingAt: number;
    /** When the current burst started, or null while they aren't typing. */
    burstStart: number | null;
    typingMs: number;
    bursts: number;
};

export class TypingTracker {
    private sessions = new Map<string, Session>();

    constructor(private options: TypingTrackerOptions = DEFAULT_TYPING_OPTIONS) {}

    /** Changes how long to wait before a session counts as abandoned. Open sessions use the new value. */
    setWaitMs(waitMs: number) {
        this.options = { ...this.options, waitMs };
    }

    /** A typing signal from them: [typing] is true for started/still typing, false for stopped. */
    onTyping(chatGuid: string, typing: boolean, now: number) {
        if (!chatGuid) return;
        let session = this.sessions.get(chatGuid);

        if (typing) {
            // A gap long enough ends the old session; [collect] has normally taken it by then
            if (session && session.burstStart === null && now - session.lastTypingAt > this.options.mergeGapMs) {
                session = undefined;
            }
            if (!session) {
                session = { startedAt: now, lastTypingAt: now, burstStart: now, typingMs: 0, bursts: 1 };
                this.sessions.set(chatGuid, session);
                return;
            }
            if (session.burstStart === null) {
                session.burstStart = now;
                session.bursts++;
            }
            session.lastTypingAt = now;
            return;
        }

        // Stopped: close the burst. A stop without a session (e.g. after a restart) is ignored
        if (session && session.burstStart !== null) {
            session.typingMs += Math.max(0, now - session.burstStart);
            session.burstStart = null;
            session.lastTypingAt = now;
        }
    }

    /** A message from them in the chat: whatever they were typing was sent (or they sent something else). */
    onMessage(chatGuid: string) {
        this.sessions.delete(chatGuid);
    }

    /** Whether a session is open in the chat, for tests and diagnostics. */
    hasSession(chatGuid: string) {
        return this.sessions.has(chatGuid);
    }

    /** Takes the sessions that are now abandoned: no typing and no message for [TypingTrackerOptions.waitMs]. */
    collect(now: number): AbandonedTyping[] {
        const abandoned: AbandonedTyping[] = [];
        for (const [chatGuid, session] of this.sessions) {
            // A burst whose indicator never said stopped ends at its last signal
            if (session.burstStart !== null && now - session.lastTypingAt > this.options.staleMs) {
                session.typingMs += Math.max(0, session.lastTypingAt - session.burstStart);
                session.burstStart = null;
            }
            if (session.burstStart !== null) continue;
            if (now - session.lastTypingAt < this.options.waitMs) continue;

            abandoned.push({
                chatGuid,
                startedAt: session.startedAt,
                stoppedAt: session.lastTypingAt,
                typingMs: session.typingMs,
                bursts: session.bursts
            });
            this.sessions.delete(chatGuid);
        }
        return abandoned;
    }

    clear() {
        this.sessions.clear();
    }
}
