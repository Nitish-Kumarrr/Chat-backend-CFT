
import type { Request, Response } from "express";
import { z } from "zod";
import { pool } from "../../config/database.js";

// Validation schemas

const userIdSchema = z.string().uuid();

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),

  email: z.string().trim().email().max(255).optional(),
}).strict().refine(
  (data) => data.name !== undefined || data.email !== undefined,
  {
    message: "At least one field (name or email) is required",
  }
);

const searchSchema = z.object({
  search: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

// 1. GET /api/users/me
// Get logged-in user's profile

export const getMyProfile = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user!.id;

    const result = await pool.query(
      `
        SELECT id, name, email, created_at
        FROM users
        WHERE id = $1
      `,
      [userId]
    );

    if (result.rowCount === 0) {
      res.status(404).json({
        success: false,
        message: "User not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      user: result.rows[0],
    });

  } catch (error) {
    console.error("Get my profile failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};


// 2. GET /api/users/:id
// Get another user's public profile

export const getUserById = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const validation = userIdSchema.safeParse(req.params.id);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
      return;
    }

    const userId = validation.data;

    const result = await pool.query(
      `
        SELECT id, name, created_at
        FROM users
        WHERE id = $1
      `,
      [userId]
    );

    if (result.rowCount === 0) {
      res.status(404).json({
        success: false,
        message: "User not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      user: result.rows[0],
    });

  } catch (error) {
    console.error("Get user by ID failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};


// 3. PATCH /api/users/me
// Update logged-in user's profile

export const updateMyProfile = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const validation = updateProfileSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: validation.error.issues,
      });
      return;
    }

    const userId = req.user!.id;

    const { name, email } = validation.data;

    const normalizedEmail = email?.toLowerCase();

    const result = await pool.query(
      `
        UPDATE users
        SET
          name = COALESCE($2, name),
          email = COALESCE($3, email)
        WHERE id = $1
        RETURNING id, name, email, created_at
      `,
      [
        userId,
        name ?? null,
        normalizedEmail ?? null,
      ]
    );

    if (result.rowCount === 0) {
      res.status(404).json({
        success: false,
        message: "User not found",
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      user: result.rows[0],
    });

  } catch (error) {
    const dbError = error as { code?: string };

    if (dbError.code === "23505") {
      res.status(409).json({
        success: false,
        message: "Email is already registered",
      });
      return;
    }

    console.error("Update profile failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};


// 4. GET /api/users?search=nitish
// Search users by name or email

export const searchUsers = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const validation = searchSchema.safeParse(req.query);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        message: "Invalid search parameters",
        errors: validation.error.issues,
      });
      return;
    }

    const { search, limit, offset } = validation.data;

    const currentUserId = req.user!.id;

    // Escape SQL LIKE wildcard characters
    const escapedSearch = search.replace(/[\\%_]/g, "\\$&");

    const searchPattern = `%${escapedSearch}%`;

    const result = await pool.query(
      `
        SELECT id, name
        FROM users
        WHERE id <> $1
          AND (
            name ILIKE $2 ESCAPE E'\\\\'
            OR email ILIKE $2 ESCAPE E'\\\\'
          )
        ORDER BY name ASC, id ASC
        LIMIT $3
        OFFSET $4
      `,
      [
        currentUserId,
        searchPattern,
        limit,
        offset,
      ]
    );

    res.status(200).json({
      success: true,
      count: result.rows.length,
      pagination: {
        limit,
        offset,
      },
      users: result.rows,
    });

  } catch (error) {
    console.error("Search users failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};
