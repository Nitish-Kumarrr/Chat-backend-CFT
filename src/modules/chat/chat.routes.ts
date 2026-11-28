import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware.js";

import {
  createChat,
  deleteMessage,
  editMessage,
  getChatLastSeen,
  getMessageReadReceipts,
  getMessages,
  markMessageRead,
  sendMessage,
  updateLastSeen,
} from "./chat.controller.js";

const router = Router();

router.use(authenticate);

router.post("/", createChat);

router.post("/:chatId/messages", sendMessage);
router.get("/:chatId/messages", getMessages);

// Mark an individual message as read
router.post(
  "/:chatId/messages/:messageId/read",
  markMessageRead
);

// Update user's last-seen message
router.post(
  "/:chatId/lastseen",
  updateLastSeen
);

router.patch(
  "/:chatId/messages/:messageId",
  editMessage
);

router.delete(
  "/:chatId/messages/:messageId",
  deleteMessage
);

// Get read receipts for a message
router.get(
  "/:chatId/messages/:messageId/read-receipts",
  getMessageReadReceipts
);

// Get last-seen information for all chat members
router.get(
  "/:chatId/lastseen",
  getChatLastSeen
);

export default router;