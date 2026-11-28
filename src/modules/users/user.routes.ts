
import { Router } from "express";

import { authenticate } from "../../middleware/auth.middleware.js";

import { getUserChats } from "../chat/chat.controller.js";

import {
  getMyProfile,
  getUserById,
  updateMyProfile,
  searchUsers,
} from "./user.controller.js";
import { getPresence, heartbeat, setOffline } from "../presence/presence.controller.js";

const router = Router();

// All user routes require authentication
router.use(authenticate);

// GET /api/users/me
router.get("/me", getMyProfile);

// GET /api/users
router.get("/", searchUsers);

// PATCH /api/users/me
router.patch("/me", updateMyProfile);

// GET /api/users/:id
router.get("/:id", getUserById);

router.get("/:userId/chats", getUserChats);

router.post("/me/presence", heartbeat);

router.post("/me/presence/offline", setOffline);

router.get("/:id/presence", getPresence);

export default router;
