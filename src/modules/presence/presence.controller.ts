import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import {
  getUserPresence,
  markUserOffline,
  updateUserPresence,
} from "./presence.service.js";
import { pool } from "../../config/database.js";

const userIdSchema = z.string().uuid();

export const heartbeat = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = req.user!.id;

    await updateUserPresence(userId);

    res.status(200).json({
      success: true,
      message: "Presence updated",
    });
  } catch (error) {
    next(error);
  }
};

export const setOffline = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = req.user!.id;

    await markUserOffline(userId);

    res.status(200).json({
      success: true,
      message: "User marked offline",
    });
  } catch (error) {
    next(error);
  }
};

export const getPresence = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = userIdSchema.safeParse(req.params.id);

    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
      return;
    }

    const currentUserId = req.user!.id;
    const targetUserId = parsed.data;

    // Users can always check their own presence.
    // For other users, require at least one shared chat.
    if (currentUserId !== targetUserId) {
      const sharedChat = await pool.query(
        `SELECT 1
         FROM chat_members current_member
         JOIN chat_members target_member
           ON current_member.chat_id = target_member.chat_id
         WHERE current_member.user_id = $1
           AND target_member.user_id = $2
         LIMIT 1`,
        [currentUserId, targetUserId]
      );

      if (sharedChat.rowCount === 0) {
        res.status(403).json({
          success: false,
          message: "You cannot view this user's presence",
        });
        return;
      }
    }

    const presence = await getUserPresence(targetUserId);

    res.status(200).json({
      success: true,
      data: presence,
    });
  } catch (error) {
    next(error);
  }
};