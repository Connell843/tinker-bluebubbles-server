import { Server } from "@server";
import { MigrationInterface, QueryRunner } from "typeorm";

export class AbandonedTypingTable1797804781135 implements MigrationInterface {
    name = "AbandonedTypingTable1797804781135";

    createTable = `
        CREATE TABLE IF NOT EXISTS "abandoned_typing" (
            "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
            "chat_guid" text NOT NULL,
            "started_at" datetime NOT NULL,
            "stopped_at" datetime NOT NULL,
            "typing_ms" integer NOT NULL DEFAULT 0,
            "bursts" integer NOT NULL DEFAULT 1,
            "recorded_at" datetime NOT NULL
        );
    `;

    createChatIndex = `
        CREATE INDEX IF NOT EXISTS "IDX_abandoned_typing_chat_guid" ON "abandoned_typing" ("chat_guid");
    `;

    createStoppedIndex = `
        CREATE INDEX IF NOT EXISTS "IDX_abandoned_typing_stopped_at" ON "abandoned_typing" ("stopped_at");
    `;

    async up(queryRunner: QueryRunner): Promise<void> {
        Server().log(`Migration[${this.name}] Creating AbandonedTyping table...`, "debug");
        await queryRunner.query(this.createTable);
        await queryRunner.query(this.createChatIndex);
        await queryRunner.query(this.createStoppedIndex);
        Server().log(`Migration[${this.name}] Success!`, "debug");
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Don't do anything
    }
}
