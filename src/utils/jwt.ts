
import jwt, { type SignOptions } from "jsonwebtoken";

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET;

if (!ACCESS_SECRET) {
  throw new Error("JWT_ACCESS_SECRET is missing");
}

const ACCESS_EXPIRES_IN =
  (process.env.ACCESS_TOKEN_EXPIRES_IN || "15m") as SignOptions["expiresIn"];

export interface AccessTokenPayload {
  sub: string;
}

export const generateAccessToken = (userId: string): string => {
  return jwt.sign(
    { sub: userId },
    ACCESS_SECRET,
    {
      expiresIn: ACCESS_EXPIRES_IN,
      algorithm: "HS256",
    }
  );
};

export const verifyAccessToken = (
  token: string
): AccessTokenPayload => {
  const decoded = jwt.verify(token, ACCESS_SECRET, {
    algorithms: ["HS256"],
  });

  if (
    typeof decoded === "string" ||
    typeof decoded.sub !== "string"
  ) {
    throw new Error("Invalid access token payload");
  }

  return {
    sub: decoded.sub,
  };
};
