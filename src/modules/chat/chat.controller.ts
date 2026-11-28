
import type { Request, Response } from "express";
import { z } from "zod";
import { pool } from "../../config/database.js";
import { db } from "../../config/firebase.js";

import { FieldPath, FieldValue ,Timestamp } from "firebase-admin/firestore";
import { getFirestore } from "../../config/firebase.js";

import { randomUUID } from "node:crypto";

const userIdSchema = z.string().uuid();

const createChatSchema = z.object({
  recipientId: z.string().uuid(),
}).strict();

export const createChat = async (
  req: Request,
  res: Response
): Promise<void> => {
  const parsed = createChatSchema.safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({
      message: "Invalid recipientId",
      errors: parsed.error.flatten(),
    });
    return;
  }

  const senderId = req.user!.id;
  const { recipientId } = parsed.data;

  if (senderId === recipientId) {
    res.status(400).json({
      message: "You cannot create a chat with yourself",
    });
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const recipient = await client.query(
      "SELECT id FROM users WHERE id = $1",
      [recipientId]
    );

    if (recipient.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "Recipient not found" });
      return;
    }

    const chatResult = await client.query(
      `INSERT INTO chats (type, direct_user_low, direct_user_high)
       VALUES ('direct', LEAST($1::uuid, $2::uuid),
                      GREATEST($1::uuid, $2::uuid))
       ON CONFLICT (direct_user_low, direct_user_high)
       WHERE type = 'direct'
       DO NOTHING
       RETURNING id, type, created_at`,
      [senderId, recipientId]
    );

    let chat = chatResult.rows[0];
    const created = Boolean(chat);

    if (!chat) {
      const existingChat = await client.query(
        `SELECT id, type, created_at
         FROM chats
         WHERE type = 'direct'
           AND direct_user_low = LEAST($1::uuid, $2::uuid)
           AND direct_user_high = GREATEST($1::uuid, $2::uuid)`,
        [senderId, recipientId]
      );

      chat = existingChat.rows[0];
    }

    await client.query(
      `INSERT INTO chat_members (chat_id, user_id)
       VALUES ($1, $2), ($1, $3)
       ON CONFLICT (chat_id, user_id) DO NOTHING`,
      [chat.id, senderId, recipientId]
    );

    await client.query("COMMIT");

    res.status(created ? 201 : 200).json({
      message: created ? "Chat created successfully" : "Chat already exists",
      chat,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Create chat error:", error);
    res.status(500).json({ message: "Internal server error" });
  } finally {
    client.release();
  }
};

const chatListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const getUserChats = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate the URL user ID.
    const userIdValidation = userIdSchema.safeParse(req.params.userId);

    if (!userIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
      return;
    }

    const requestedUserId = userIdValidation.data.toLowerCase();
    const authenticatedUserId = req.user!.id.toLowerCase();

    // 2. Users can only access their own chat list.
    if (requestedUserId !== authenticatedUserId) {
      res.status(403).json({
        success: false,
        message: "You are not allowed to access this chat list",
      });
      return;
    }

    // 3. Validate pagination.
    const queryValidation = chatListQuerySchema.safeParse(req.query);

    if (!queryValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid pagination parameters",
        errors: queryValidation.error.issues,
      });
      return;
    }

    const { limit, offset } = queryValidation.data;

    // 4. Fetch chats and their other participants.
    const result = await pool.query(
      `
      SELECT
        c.id,
        c.type,
        c.created_at,
        c.last_message_id,
        c.last_message_at,

        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', u.id,
                'name', u.name
              )
              ORDER BY u.name ASC
            )
            FROM chat_members other_member
            INNER JOIN users u
              ON u.id = other_member.user_id
            WHERE other_member.chat_id = c.id
              AND other_member.user_id <> $1
          ),
          '[]'::jsonb
        ) AS participants

      FROM chat_members my_membership

      INNER JOIN chats c
        ON c.id = my_membership.chat_id

      WHERE my_membership.user_id = $1

      ORDER BY
        c.last_message_at DESC NULLS LAST,
        c.created_at DESC,
        c.id DESC

      LIMIT $2 OFFSET $3
      `,
      [authenticatedUserId, limit, offset]
    );

    // 5. Return the chat list.
    res.status(200).json({
      success: true,
      pagination: {
        limit,
        offset,
        count: result.rows.length,
      },
      chats: result.rows.map((chat) => ({
        id: chat.id,
        type: chat.type,
        createdAt: chat.created_at,
        lastMessageId: chat.last_message_id,
        lastMessageAt: chat.last_message_at,
        participants: chat.participants,
      })),
    });
  } catch (error) {
    console.error("Get user chats failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};



const sendMessageSchema = z.object({
  text: z.string().trim().min(1).max(5000),
}).strict();

export const sendMessage = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate chat ID.
    const chatIdValidation = userIdSchema.safeParse(
      req.params.chatId
    );

    if (!chatIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
      return;
    }

    // 2. Validate message body.
    const bodyValidation = sendMessageSchema.safeParse(req.body);

    if (!bodyValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid message",
        errors: bodyValidation.error.issues,
      });
      return;
    }

    const chatId = chatIdValidation.data;
    const senderId = req.user!.id;
    const { text } = bodyValidation.data;

    // 3. Verify that sender belongs to this chat.
    const membershipResult = await pool.query(
      `
        SELECT 1
        FROM chat_members
        WHERE chat_id = $1
          AND user_id = $2
        LIMIT 1
      `,
      [chatId, senderId]
    );

    if (membershipResult.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    // 4. Generate message ID and timestamp.
    const messageId = randomUUID();
    const createdAt = new Date();

    const message = {
      id: messageId,
      chatId,
      senderId,
      text,
      createdAt: Timestamp.fromDate(createdAt),
      updatedAt: null,
      deletedAt: null,
    };

    // 5. Store message in Firestore.
    await db
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId)
      .create(message);

    // 6. Update latest message metadata in PostgreSQL.
    // Do not allow an older concurrent message to overwrite
    // a newer message's timestamp.
    try {
      await pool.query(
        `
          UPDATE chats
          SET
            last_message_id = $2,
            last_message_at = $3
          WHERE id = $1
            AND (
              last_message_at IS NULL
              OR last_message_at <= $3
            )
        `,
        [chatId, messageId, createdAt]
      );
    } catch (metadataError) {
      // Firestore has already persisted the message.
      // Log the metadata failure separately.
      console.error(
        "Message saved but chat metadata update failed:",
        metadataError
      );
    }

    // 7. Return the message.
    res.status(201).json({
      success: true,
      message: "Message sent successfully",
      data: {
        id: messageId,
        chatId,
        senderId,
        text,
        createdAt: createdAt.toISOString(),
      },
    });

  } catch (error) {
    console.error("Send message failed:", error);

    res.status(500).json({
      success: false,
      message: "Failed to send message",
    });
  }
};


export const getMessages = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const chatIdSchema = z.string().uuid();
    const chatIdResult = chatIdSchema.safeParse(req.params.chatId);

    if (!chatIdResult.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
      return;
    }

    const chatId = chatIdResult.data;
    const userId = req.user!.id;

    const limitResult = z.coerce.number().int().min(1).max(100).safeParse(
      req.query.limit ?? 50
    );

    if (!limitResult.success) {
      res.status(400).json({
        success: false,
        message: "Limit must be between 1 and 100",
      });
      return;
    }

    const limit = limitResult.data;
    const before = req.query.before;

    if (before !== undefined && typeof before !== "string") {
      res.status(400).json({
        success: false,
        message: "Invalid pagination cursor",
      });
      return;
    }

    // Check whether the chat exists.
    const chatResult = await pool.query(
      "SELECT id FROM chats WHERE id = $1",
      [chatId]
    );

    if (chatResult.rowCount === 0) {
      res.status(404).json({
        success: false,
        message: "Chat not found",
      });
      return;
    }

    // Verify that the current user belongs to this chat.
    const membershipResult = await pool.query(
      `SELECT 1 FROM chat_members
       WHERE chat_id = $1 AND user_id = $2`,
      [chatId, userId]
    );

    if (membershipResult.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    const firestore = getFirestore();

    const messagesCollection = firestore
      .collection("chats")
      .doc(chatId)
      .collection("messages");

    let query = messagesCollection
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc")
      .limit(limit + 1);

    // Fetch messages older than the cursor.
    if (before) {
      const cursorSnapshot = await messagesCollection.doc(before).get();

      if (!cursorSnapshot.exists) {
        res.status(400).json({
          success: false,
          message: "Pagination cursor not found",
        });
        return;
      }

      query = query.startAfter(cursorSnapshot);
    }

    const snapshot = await query.get();

    const hasMore = snapshot.docs.length > limit;
    const pageDocs = snapshot.docs.slice(0, limit);

    // Cursor points to the oldest message in this page.
    const nextCursor =
      hasMore && pageDocs.length > 0
        ? pageDocs[pageDocs.length - 1]!.id
        : null;

    // Reverse so messages are returned oldest to newest.
    const messages = pageDocs.reverse().map((doc) => {
      const data = doc.data();

      const createdAt = data.createdAt;

      return {
        id: doc.id,
        chatId: data.chatId,
        senderId: data.senderId,
        text: data.text,
        createdAt:
          createdAt instanceof Timestamp
            ? createdAt.toDate().toISOString()
            : null,
        readBy: Array.isArray(data.readBy)
          ? data.readBy.filter(
              (id: unknown): id is string => typeof id === "string"
            )
          : [],
      };
    });

    res.status(200).json({
      success: true,
      messages,
      pagination: {
        limit,
        hasMore,
        nextCursor,
      },
    });
  } catch (error) {
    console.error("Get messages error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to fetch messages",
    });
  }
};


export const markMessageRead = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate chat ID
    const chatIdValidation = userIdSchema.safeParse(
      req.params.chatId
    );

    if (!chatIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
      return;
    }

    // 2. Validate message ID
    const messageIdValidation = userIdSchema.safeParse(
      req.params.messageId
    );

    if (!messageIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid message ID",
      });
      return;
    }

    const chatId = chatIdValidation.data;
    const messageId = messageIdValidation.data;
    const userId = req.user!.id;

    // 3. Verify chat membership
    const membershipResult = await pool.query(
      `
        SELECT 1
        FROM chat_members
        WHERE chat_id = $1
          AND user_id = $2
        LIMIT 1
      `,
      [chatId, userId]
    );

    if (membershipResult.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    // 4. Get message reference
    const messageRef = db
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId);

    // 5. Use Firestore transaction
    const result = await db.runTransaction(async (transaction) => {
      const messageSnapshot = await transaction.get(messageRef);

      if (!messageSnapshot.exists) {
        return { status: "not_found" as const };
      }

      const message = messageSnapshot.data()!;

      // Prevent users from marking their own messages as read.
      if (message.senderId === userId) {
        return { status: "own_message" as const };
      }

      if (message.chatId !== chatId) {
        return { status: "not_found" as const };
      }

      const existingReceipt = message.readBy?.[userId];

      // Avoid unnecessary Firestore writes.
      if (existingReceipt) {
        return {
          status: "already_read" as const,
          readAt: existingReceipt.readAt,
        };
      }

      // 6. Update read receipt atomically.
      transaction.update(
        messageRef,
        new FieldPath("readBy", userId),
        {
          readAt: FieldValue.serverTimestamp(),
        }
      );

      return { status: "read" as const };
    });

    if (result.status === "not_found") {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    if (result.status === "own_message") {
      res.status(400).json({
        success: false,
        message: "You cannot mark your own message as read",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: result.status === "already_read"
        ? "Message was already read"
        : "Message marked as read",
      data: {
        chatId,
        messageId,
        userId,
        alreadyRead: result.status === "already_read",
      },
    });

  } catch (error) {
    console.error("Mark message read failed:", error);

    res.status(500).json({
      success: false,
      message: "Failed to mark message as read",
    });
  }
};


const lastSeenSchema = z.object({
  messageId: z.string().uuid(),
}).strict();

export const updateLastSeen = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate chat ID
    const chatIdValidation = userIdSchema.safeParse(
      req.params.chatId
    );

    if (!chatIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
      return;
    }

    // 2. Validate message ID
    const validation = lastSeenSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid message ID",
        errors: validation.error.issues,
      });
      return;
    }

    const chatId = chatIdValidation.data;
    const userId = req.user!.id;
    const { messageId } = validation.data;

    // 3. Verify membership
    const membershipResult = await pool.query(
      `
        SELECT 1
        FROM chat_members
        WHERE chat_id = $1
          AND user_id = $2
        LIMIT 1
      `,
      [chatId, userId]
    );

    if (membershipResult.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    // 4. Firestore references
    const chatRef = db.collection("chats").doc(chatId);

    const messageRef = chatRef
      .collection("messages")
      .doc(messageId);

    const lastSeenRef = chatRef
      .collection("lastSeen")
      .doc(userId);

    // 5. Update using Firestore transaction
    const result = await db.runTransaction(async (transaction) => {
      // All reads happen before writes.
      const messageSnapshot = await transaction.get(messageRef);

      if (!messageSnapshot.exists) {
        return { status: "not_found" as const };
      }

      const message = messageSnapshot.data()!;

      if (message.chatId !== chatId) {
        return { status: "not_found" as const };
      }

      if (!(message.createdAt instanceof Timestamp)) {
        throw new Error("Invalid message timestamp");
      }

      const lastSeenSnapshot = await transaction.get(lastSeenRef);

      if (lastSeenSnapshot.exists) {
        const existing = lastSeenSnapshot.data()!;

        const existingMessageTime =
          existing.messageCreatedAt as Timestamp;

        if (!(existingMessageTime instanceof Timestamp)) {
          throw new Error("Invalid last-seen timestamp");
        }

        const candidateTime = message.createdAt.toMillis();
        const currentTime = existingMessageTime.toMillis();

        // Prevent last-seen from moving backwards.
        const isOlder =
          candidateTime < currentTime ||
          (
            candidateTime === currentTime &&
            messageId <= existing.lastSeenMessageId
          );

        if (isOlder) {
          return { status: "unchanged" as const };
        }
      }

      // 6. Update the user's last-seen position.
      transaction.set(lastSeenRef, {
        userId,
        lastSeenMessageId: messageId,
        messageCreatedAt: message.createdAt,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return { status: "updated" as const };
    });

    if (result.status === "not_found") {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: result.status === "updated"
        ? "Last seen updated successfully"
        : "Last seen is already at a newer position",
      data: {
        chatId,
        userId,
        lastSeenMessageId:
          result.status === "updated" ? messageId : undefined,
      },
    });

  } catch (error) {
    console.error("Update last seen failed:", error);

    res.status(500).json({
      success: false,
      message: "Failed to update last seen",
    });
  }
};


const editMessageSchema = z.object({
  text: z.string().trim().min(1).max(5000),
});

const messageParamsSchema = z.object({
  chatId: z.string().uuid(),
  messageId: z.string().uuid(),
});

// PATCH /api/chats/:chatId/messages/:messageId
export const editMessage = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const params = messageParamsSchema.safeParse(req.params);
    const body = editMessageSchema.safeParse(req.body);

    if (!params.success || !body.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID, message ID, or message text",
      });
      return;
    }

    const { chatId, messageId } = params.data;
    const { text } = body.data;
    const userId = req.user!.id;

    const membership = await pool.query(
      `SELECT 1
       FROM chat_members
       WHERE chat_id = $1 AND user_id = $2`,
      [chatId, userId]
    );

    if (membership.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    const messageRef = db
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId);

    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(messageRef);

      if (!snapshot.exists) {
        return { status: "not_found" as const };
      }

      const message = snapshot.data()!;

      if (message.senderId !== userId) {
        return { status: "forbidden" as const };
      }

      if (message.deletedAt) {
        return { status: "deleted" as const };
      }

      transaction.update(messageRef, {
        text,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return { status: "updated" as const };
    });

    if (result.status === "not_found") {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    if (result.status === "forbidden") {
      res.status(403).json({
        success: false,
        message: "You can only edit your own messages",
      });
      return;
    }

    if (result.status === "deleted") {
      res.status(400).json({
        success: false,
        message: "Deleted messages cannot be edited",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Message updated successfully",
    });
  } catch (error) {
    console.error("Edit message error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to edit message",
    });
  }
};

// DELETE /api/chats/:chatId/messages/:messageId
export const deleteMessage = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const params = messageParamsSchema.safeParse(req.params);

    if (!params.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID or message ID",
      });
      return;
    }

    const { chatId, messageId } = params.data;
    const userId = req.user!.id;

    const membership = await pool.query(
      `SELECT 1
       FROM chat_members
       WHERE chat_id = $1 AND user_id = $2`,
      [chatId, userId]
    );

    if (membership.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    const messageRef = db
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId);

    const result = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(messageRef);

      if (!snapshot.exists) {
        return { status: "not_found" as const };
      }

      const message = snapshot.data()!;

      if (message.senderId !== userId) {
        return { status: "forbidden" as const };
      }

      if (message.deletedAt) {
        return { status: "already_deleted" as const };
      }

      transaction.update(messageRef, {
        text: "",
        deletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      return { status: "deleted" as const };
    });

    if (result.status === "not_found") {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    if (result.status === "forbidden") {
      res.status(403).json({
        success: false,
        message: "You can only delete your own messages",
      });
      return;
    }

    if (result.status === "already_deleted") {
      res.status(200).json({
        success: true,
        message: "Message was already deleted",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Message deleted successfully",
    });
  } catch (error) {
    console.error("Delete message error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to delete message",
    });
  }
};


export const getMessageReadReceipts = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate parameters
    const paramsValidation = messageParamsSchema.safeParse(req.params);

    if (!paramsValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID or message ID",
      });
      return;
    }

    const { chatId, messageId } = paramsValidation.data;
    const userId = req.user!.id;

    // 2. Verify chat membership
    const membership = await pool.query(
      `SELECT 1
       FROM chat_members
       WHERE chat_id = $1 AND user_id = $2`,
      [chatId, userId]
    );

    if (membership.rowCount === 0) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    // 3. Retrieve message from Firestore
    const messageRef = db
      .collection("chats")
      .doc(chatId)
      .collection("messages")
      .doc(messageId);

    const snapshot = await messageRef.get();

    if (!snapshot.exists || snapshot.data()?.chatId !== chatId) {
      res.status(404).json({
        success: false,
        message: "Message not found",
      });
      return;
    }

    // 4. Extract read receipts
    const readBy = snapshot.data()?.readBy ?? {};

    const readReceipts = Object.entries(readBy).map(
      ([readerId, receipt]) => {
        const receiptData = receipt as {
          readAt?: Timestamp;
        };

        return {
          userId: readerId,
          readAt:
            receiptData.readAt instanceof Timestamp
              ? receiptData.readAt.toDate().toISOString()
              : null,
        };
      }
    );

    res.status(200).json({
      success: true,
      data: {
        messageId,
        readReceipts,
      },
    });
  } catch (error) {
    console.error("Get read receipts failed:", error);

    res.status(500).json({
      success: false,
      message: "Failed to retrieve read receipts",
    });
  }
};


export const getChatLastSeen = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    // 1. Validate chat ID
    const chatIdValidation = userIdSchema.safeParse(req.params.chatId);

    if (!chatIdValidation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid chat ID",
      });
      return;
    }

    const chatId = chatIdValidation.data;
    const currentUserId = req.user!.id;

    // 2. Fetch chat members from PostgreSQL
    const membersResult = await pool.query(
      `
        SELECT
          u.id,
          u.name
        FROM chat_members cm
        INNER JOIN users u
          ON u.id = cm.user_id
        WHERE cm.chat_id = $1
        ORDER BY cm.joined_at ASC
      `,
      [chatId]
    );

    // 3. Verify membership
    const isMember = membersResult.rows.some(
      (member) => member.id === currentUserId
    );

    if (!isMember) {
      res.status(403).json({
        success: false,
        message: "You are not a member of this chat",
      });
      return;
    }

    // 4. Retrieve last-seen documents from Firestore
    const lastSeenSnapshot = await db
      .collection("chats")
      .doc(chatId)
      .collection("lastSeen")
      .get();

    // 5. Create lookup map
    const lastSeenMap = new Map<
      string,
      {
        lastSeenMessageId: string;
        messageCreatedAt: Timestamp;
        updatedAt: Timestamp | null;
      }
    >();

    lastSeenSnapshot.docs.forEach((document) => {
      const data = document.data();

      lastSeenMap.set(document.id, {
        lastSeenMessageId: data.lastSeenMessageId,
        messageCreatedAt: data.messageCreatedAt,
        updatedAt: data.updatedAt ?? null,
      });
    });

    // 6. Combine PostgreSQL members and Firestore data
    const members = membersResult.rows.map((member) => {
      const lastSeen = lastSeenMap.get(member.id);

      return {
        userId: member.id,
        name: member.name,
        lastSeenMessageId: lastSeen?.lastSeenMessageId ?? null,

        messageCreatedAt:
          lastSeen?.messageCreatedAt instanceof Timestamp
            ? lastSeen.messageCreatedAt.toDate().toISOString()
            : null,

        updatedAt:
          lastSeen?.updatedAt instanceof Timestamp
            ? lastSeen.updatedAt.toDate().toISOString()
            : null,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        chatId,
        members,
      },
    });
  } catch (error) {
    console.error("Get chat last seen failed:", error);

    res.status(500).json({
      success: false,
      message: "Failed to retrieve last-seen information",
    });
  }
};





