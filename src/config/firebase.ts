
import dotenv from "dotenv";

import {
  initializeApp,
  applicationDefault,
  getApps,
  getApp,
} from "firebase-admin/app";

// import { getFirestore } from "firebase-admin/firestore";
import { getFirestore as getFirebaseFirestore, Firestore } from "firebase-admin/firestore";

dotenv.config();

const projectId = process.env.FIREBASE_PROJECT_ID;

if (!projectId) {
  throw new Error("FIREBASE_PROJECT_ID is missing");
}

const firebaseApp =
  getApps().length > 0
    ? getApp()
    : initializeApp({
        credential: applicationDefault(),
        projectId,
      });

export const db: Firestore = getFirebaseFirestore(firebaseApp);

// Export getFirestore to support files that call getFirestore()
export const getFirestore = (): Firestore => {
  return db;
};




export const connectFirebase = async (): Promise<void> => {
  try {
    // Verify that Firestore can be reached.
    await db.collection("_health").doc("connection").get();

    console.log("Firebase Firestore connected successfully");
  } catch (error) {
    console.error("Firebase connection failed:", error);
    throw error;
  }
};

