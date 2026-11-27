import { Server } from "@server";
import { MigrationInterface, QueryRunner } from "typeorm";

export class SavedMessageTable1795746925407 implements MigrationInterface {
    name = "SavedMessageTable1795746925407";

    createSavedMessageTable = `
        CREATE TABLE IF NOT EXISTS "saved_message" (
            "guid" text PRIMARY KEY NOT NULL,
            "chat_guid" text DEFAULT NULL,
            "text" text DEFAULT NULL,
            "subject" text DEFAULT NULL,
            "attributed_body" text DEFAULT NULL,
            "attachments" text DEFAULT NULL,
            "date_created" datetime DEFAULT NULL,
            "saved_at" datetime NOT NULL,
            "unsent_at" datetime DEFAULT NULL
        );
    `;

    createSavedAtIndex = `CREATE INDEX IF NOT EXISTS "IDX_saved_message_saved_at" ON "saved_message" ("saved_at");`;

    createUnsentAtIndex = `CREATE INDEX IF NOT EXISTS "IDX_saved_message_unsent_at" ON "saved_message" ("unsent_at");`;

    async up(queryRunner: QueryRunner): Promise<void> {
        Server().log(`Migration[${this.name}] Creating SavedMessage table...`, "debug");
        await queryRunner.query(this.createSavedMessageTable);
        await queryRunner.query(this.createSavedAtIndex);
        await queryRunner.query(this.createUnsentAtIndex);
        Server().log(`Migration[${this.name}] Success!`, "debug");
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Don't do anything
    }
}
