import { EpochDateTransformer } from "@server/databases/transformers/EpochDateTransformer";
import { JsonTransformer } from "@server/databases/transformers/JsonTransformer";
import { Entity, PrimaryColumn, Column, Index } from "typeorm";

export type SavedAttachment = {
    guid: string;
    transferName: string | null;
    mimeType: string | null;
    totalBytes: number | null;
    // Only in API responses: whether the file was kept, so it can be fetched from /message/:guid/unsent/:attachmentGuid
    saved?: boolean;
};

/**
 * A copy of a message's content, taken while it still had some, so that it can still be read after the sender
 * unsends it. Apple wipes an unsent message's text and body from chat.db, so without this a client that missed the
 * message the first time has nothing to show.
 *
 * Rows for messages that are never unsent are only kept for a day (Apple allows an unsend for two minutes);
 * rows for unsent ones are kept for the retention period. See SavedMessageService.
 */
@Entity({ name: "saved_message" })
export class SavedMessage {
    @PrimaryColumn("text", { name: "guid" })
    guid: string;

    @Column("text", { name: "chat_guid", nullable: true })
    chatGuid: string | null;

    @Column("text", { name: "text", nullable: true })
    text: string | null;

    @Column("text", { name: "subject", nullable: true })
    subject: string | null;

    // The parsed attributed body, in the same shape the API serves it in
    @Column("text", { name: "attributed_body", nullable: true, transformer: JsonTransformer })
    attributedBody: NodeJS.Dict<any>[] | null;

    // What the message's attachments were. Only a record of them: the files themselves aren't copied
    @Column("text", { name: "attachments", nullable: true, transformer: JsonTransformer })
    attachments: SavedAttachment[] | null;

    @Column("date", { name: "date_created", nullable: true, transformer: EpochDateTransformer })
    dateCreated: Date | null;

    // When this copy was last taken (it's taken again when the message is edited)
    @Index()
    @Column("date", { name: "saved_at", nullable: false, transformer: EpochDateTransformer })
    savedAt: Date;

    // When the server saw the message come back unsent. Null while it hasn't been
    @Index()
    @Column("date", { name: "unsent_at", nullable: true, transformer: EpochDateTransformer })
    unsentAt: Date | null;
}
