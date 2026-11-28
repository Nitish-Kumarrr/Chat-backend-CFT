
import { pool } from "../config/database.js";

export const createTables = async (): Promise<void> => {
    try {
        await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(100) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

        await pool.query(`
      CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,

    token_hash TEXT NOT NULL UNIQUE,

    expires_at TIMESTAMPTZ NOT NULL,

    revoked_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
    `);

        await pool.query(`
      CREATE TABLE IF NOT EXISTS chats (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        type VARCHAR(20) NOT NULL DEFAULT 'direct',
        direct_user_low UUID REFERENCES users(id),
        direct_user_high UUID REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_message_id TEXT,
        last_message_at TIMESTAMPTZ,

        CONSTRAINT valid_chat_type
          CHECK (type IN ('direct', 'group')),

        CONSTRAINT valid_direct_chat_users
          CHECK (
            (
              type = 'direct'
              AND direct_user_low IS NOT NULL
              AND direct_user_high IS NOT NULL
              AND direct_user_low < direct_user_high
            )
            OR
            (
              type = 'group'
              AND direct_user_low IS NULL
              AND direct_user_high IS NULL
            )
          )
      );
    `);


        await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_members (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        chat_id UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        UNIQUE(chat_id, user_id)
      );
    `);

        await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS unique_direct_chat_pair
      ON chats(direct_user_low, direct_user_high)
      WHERE type = 'direct';
    `);

        await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_chat_members_user_id
      ON chat_members(user_id, joined_at DESC);
    `);
        await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id
ON refresh_tokens(user_id);
    `);

        await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_chats_last_message_at
      ON chats(last_message_at DESC NULLS LAST);
    `);

        console.log("Database tables created successfully");
    } catch (error) {
        console.error("Table creation failed:", error);
        throw error;
    }
};
