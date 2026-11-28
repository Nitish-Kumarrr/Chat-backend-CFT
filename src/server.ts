
import "dotenv/config";

import app from "./app.js";
import { connectDB, pool } from "./config/database.js";
import { createTables } from "./database/createTables.js";
import { connectFirebase } from "./config/firebase.js";

const PORT = Number(process.env.PORT) || 3000;

let server: ReturnType<typeof app.listen>;

const startServer = async (): Promise<void> => {
  try {
    // 1. Connect PostgreSQL
    await connectDB();

    // 2. Create database tables
    await createTables();

    // 3. Connect Firebase
    await connectFirebase();

    // 4. Start Express server
    server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });

  } catch (error) {
    console.error("Application startup failed:", error);

    await pool.end();

    process.exit(1);
  }
};

// Graceful shutdown
const shutdown = async (signal: string): Promise<void> => {
  console.log(`${signal} received. Shutting down server...`);

  if (server) {
    server.close(async (error) => {
      try {
        await pool.end();

        console.log("PostgreSQL connections closed");

        if (error) {
          console.error("Server shutdown error:", error);
          process.exit(1);
        }

        console.log("Server shut down successfully");
        process.exit(0);

      } catch (shutdownError) {
        console.error("Shutdown failed:", shutdownError);
        process.exit(1);
      }
    });
  } else {
    await pool.end();
    process.exit(0);
  }
};

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

void startServer();
