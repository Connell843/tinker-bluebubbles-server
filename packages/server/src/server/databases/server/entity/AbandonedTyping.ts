import { EpochDateTransformer } from "@server/databases/transformers/EpochDateTransformer";
import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A time someone started typing in a chat and then didn't send anything (TypingTrackerService). Kept for the
 * retention period, then purged.
 */
@Entity({ name: "abandoned_typing" })
export class AbandonedTyping {
    @PrimaryGeneratedColumn({ name: "id" })
    id: number;

    @Index()
    @Column("text", { name: "chat_guid", nullable: false })
    chatGuid: string;

    // When they first started typing
    @Column("date", { name: "started_at", nullable: false, transformer: EpochDateTransformer })
    startedAt: Date;

    // Their last typing signal
    @Index()
    @Column("date", { name: "stopped_at", nullable: false, transformer: EpochDateTransformer })
    stoppedAt: Date;

    // How long they were actually typing, over all bursts (ms)
    @Column("integer", { name: "typing_ms", nullable: false, default: 0 })
    typingMs: number;

    // How many times they started typing in the session
    @Column("integer", { name: "bursts", nullable: false, default: 1 })
    bursts: number;

    // When the server decided nothing was sent
    @Column("date", { name: "recorded_at", nullable: false, transformer: EpochDateTransformer })
    recordedAt: Date;
}
