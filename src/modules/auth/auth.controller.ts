
import type { Request, Response } from "express";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";

import { pool } from "../../config/database.js";
import { hashPassword, comparePassword } from "../../utils/password.js";
import { generateAccessToken } from "../../utils/jwt.js";

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(72),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(72),
});

const REFRESH_DAYS = Number(
  process.env.REFRESH_TOKEN_EXPIRES_IN_DAYS || 7
);

if (!Number.isInteger(REFRESH_DAYS) || REFRESH_DAYS < 1) {
  throw new Error("Invalid refresh token expiry configuration");
}

const COOKIE_NAME = "refreshToken";

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/auth",
};

const generateRefreshToken = (): string => {
  return randomBytes(64).toString("hex");
};

const hashRefreshToken = (token: string): string => {
  return createHash("sha256").update(token).digest("hex");
};

const getRefreshExpiry = (): Date => {
  const expiry = new Date();

  expiry.setDate(expiry.getDate() + REFRESH_DAYS);

  return expiry;
};

const setRefreshCookie = (
  res: Response,
  token: string
): void => {
  res.cookie(COOKIE_NAME, token, {
    ...cookieOptions,
    expires: getRefreshExpiry(),
  });
};

const clearRefreshCookie = (res: Response): void => {
  res.clearCookie(COOKIE_NAME, cookieOptions);
};

// REGISTER
export const register = async (
  req: Request,
  res: Response
): Promise<void> => {
  const validation = registerSchema.safeParse(req.body);

  if (!validation.success) {
    res.status(400).json({
      success: false,
      message: "Validation failed",
      errors: validation.error.issues,
    });
    return;
  }

  const { name, password } = validation.data;
  const email = validation.data.email.toLowerCase();

  try {
    const passwordHash = await hashPassword(password);

    const result = await pool.query(
      `
        INSERT INTO users (name, email, password_hash)
        VALUES ($1, $2, $3)
        RETURNING id, name, email, created_at
      `,
      [name, email, passwordHash]
    );

    res.status(201).json({
      success: true,
      message: "User registered successfully",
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

    console.error("Registration failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// LOGIN
export const login = async (
  req: Request,
  res: Response
): Promise<void> => {
  const validation = loginSchema.safeParse(req.body);

  if (!validation.success) {
    res.status(400).json({
      success: false,
      message: "Invalid email or password",
    });
    return;
  }

  const email = validation.data.email.toLowerCase();
  const { password } = validation.data;

  try {
    const result = await pool.query(
      `
        SELECT id, name, email, password_hash
        FROM users
        WHERE LOWER(email) = $1
        LIMIT 1
      `,
      [email]
    );

    const user = result.rows[0];

    if (!user || !user.password_hash) {
      res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
      return;
    }

    const isPasswordValid = await comparePassword(
      password,
      user.password_hash
    );

    if (!isPasswordValid) {
      res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
      return;
    }

    const accessToken = generateAccessToken(user.id);

    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);

    await pool.query(
      `
        INSERT INTO refresh_tokens (
          user_id,
          token_hash,
          expires_at
        )
        VALUES ($1, $2, $3)
      `,
      [user.id, refreshTokenHash, getRefreshExpiry()]
    );

    setRefreshCookie(res, refreshToken);

    res.status(200).json({
      success: true,
      message: "Login successful",
      accessToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });

  } catch (error) {
    console.error("Login failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// REFRESH ACCESS TOKEN
export const refresh = async (
  req: Request,
  res: Response
): Promise<void> => {
  const oldRefreshToken = req.cookies?.[COOKIE_NAME];

  if (
    typeof oldRefreshToken !== "string" ||
    !/^[a-f0-9]{128}$/.test(oldRefreshToken)
  ) {
    clearRefreshCookie(res);

    res.status(401).json({
      success: false,
      message: "Refresh token is missing or invalid",
    });
    return;
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const oldTokenHash = hashRefreshToken(oldRefreshToken);

    // Revoke the old token atomically.
    // Only one concurrent refresh request can succeed.
    const result = await client.query(
      `
        UPDATE refresh_tokens
        SET revoked_at = NOW()
        WHERE token_hash = $1
          AND revoked_at IS NULL
          AND expires_at > NOW()
        RETURNING user_id
      `,
      [oldTokenHash]
    );

    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");

      clearRefreshCookie(res);

      res.status(401).json({
        success: false,
        message: "Refresh token expired, revoked or already used",
      });
      return;
    }

    const userId = result.rows[0].user_id;

    const newRefreshToken = generateRefreshToken();
    const newRefreshTokenHash = hashRefreshToken(newRefreshToken);

    await client.query(
      `
        INSERT INTO refresh_tokens (
          user_id,
          token_hash,
          expires_at
        )
        VALUES ($1, $2, $3)
      `,
      [userId, newRefreshTokenHash, getRefreshExpiry()]
    );

    await client.query("COMMIT");

    const accessToken = generateAccessToken(userId);

    setRefreshCookie(res, newRefreshToken);

    res.status(200).json({
      success: true,
      message: "Token refreshed successfully",
      accessToken,
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Token refresh failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  } finally {
    client.release();
  }
};

// LOGOUT
export const logout = async (
  req: Request,
  res: Response
): Promise<void> => {
  const refreshToken = req.cookies?.[COOKIE_NAME];

  try {
    if (
      typeof refreshToken === "string" &&
      /^[a-f0-9]{128}$/.test(refreshToken)
    ) {
      await pool.query(
        `
          UPDATE refresh_tokens
          SET revoked_at = NOW()
          WHERE token_hash = $1
            AND revoked_at IS NULL
        `,
        [hashRefreshToken(refreshToken)]
      );
    }

    clearRefreshCookie(res);

    res.status(200).json({
      success: true,
      message: "Logged out successfully",
    });

  } catch (error) {
    console.error("Logout failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Logout from all devices
export const logoutAll = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const userId = req.user!.id;

    await pool.query(
      `
        UPDATE refresh_tokens
        SET revoked_at = NOW()
        WHERE user_id = $1
          AND revoked_at IS NULL
      `,
      [userId]
    );

    clearRefreshCookie(res);

    res.status(200).json({
      success: true,
      message: "Logged out from all devices successfully",
    });

  } catch (error) {
    console.error("Logout all failed:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};