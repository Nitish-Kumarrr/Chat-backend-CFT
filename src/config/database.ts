
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing in environment variables");
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,

  // Maximum number of connections in the pool
  max: 10,

  // Close idle connections after 30 seconds
  idleTimeoutMillis: 30000,

  // Wait maximum 5 seconds to establish a connection
  connectionTimeoutMillis: 5000,
});

// Handle unexpected errors on idle connections
pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error:", error);
});

export const connectDB = async (): Promise<void> => {
  try {
    const client = await pool.connect();

    try {
      await client.query("SELECT 1");
      console.log("PostgreSQL connected successfully");
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Database connection failed:", error);
    throw error;
  }
};

// Gracefully close the connection pool
export const closeDB = async (): Promise<void> => {
  await pool.end();
  console.log("PostgreSQL connection pool closed");
};
