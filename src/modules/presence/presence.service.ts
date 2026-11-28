import {
  FieldValue,
  getFirestore,
  Timestamp,
} from "firebase-admin/firestore";

const db = getFirestore();

const PRESENCE_COLLECTION = "presence";

export const ONLINE_THRESHOLD_MS = 90_000;

export const updateUserPresence = async (
  userId: string
): Promise<void> => {
  await db.collection(PRESENCE_COLLECTION).doc(userId).set(
    {
      userId,
      isOnline: true,
      lastSeenAt: Timestamp.now(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
};

export const markUserOffline = async (
  userId: string
): Promise<void> => {
  await db.collection(PRESENCE_COLLECTION).doc(userId).set(
    {
      userId,
      isOnline: false,
      lastSeenAt: Timestamp.now(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
};

export const getUserPresence = async (userId: string) => {
  const snapshot = await db
    .collection(PRESENCE_COLLECTION)
    .doc(userId)
    .get();

  if (!snapshot.exists) {
    return {
      userId,
      isOnline: false,
      lastSeenAt: null,
    };
  }

  const data = snapshot.data();

  const lastSeenAt = data?.lastSeenAt as Timestamp | undefined;

  const isOnline =
    data?.isOnline === true &&
    lastSeenAt !== undefined &&
    Date.now() - lastSeenAt.toMillis() <= ONLINE_THRESHOLD_MS;

  return {
    userId,
    isOnline,
    lastSeenAt: lastSeenAt?.toDate().toISOString() ?? null,
  };
};