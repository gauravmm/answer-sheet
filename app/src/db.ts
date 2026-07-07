// Small hand-rolled promise wrapper over IndexedDB. No `idb` dependency.
import type { AnswerSet, Sheet } from "./types";

const DB_NAME = "answer-sheet";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("answerSets")) {
        db.createObjectStore("answerSets", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("sheets")) {
        const store = db.createObjectStore("sheets", { keyPath: "id" });
        store.createIndex("setId", "setId");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: "answerSets" | "sheets", mode: IDBTransactionMode) {
  const db = await openDB();
  return db.transaction(name, mode).objectStore(name);
}

export const db = {
  async listAnswerSets(): Promise<AnswerSet[]> {
    return wrap((await store("answerSets", "readonly")).getAll());
  },
  async getAnswerSet(id: string): Promise<AnswerSet | undefined> {
    return wrap((await store("answerSets", "readonly")).get(id));
  },
  async putAnswerSet(set: AnswerSet): Promise<void> {
    await wrap((await store("answerSets", "readwrite")).put(set));
  },
  async deleteAnswerSet(id: string): Promise<void> {
    await wrap((await store("answerSets", "readwrite")).delete(id));
  },

  async listSheetsBySet(setId: string): Promise<Sheet[]> {
    const s = await store("sheets", "readonly");
    return wrap(s.index("setId").getAll(setId));
  },
  async getSheet(id: string): Promise<Sheet | undefined> {
    return wrap((await store("sheets", "readonly")).get(id));
  },
  async putSheet(sheet: Sheet): Promise<void> {
    await wrap((await store("sheets", "readwrite")).put(sheet));
  },
  async deleteSheet(id: string): Promise<void> {
    await wrap((await store("sheets", "readwrite")).delete(id));
  },
  async deleteSheetsBySet(setId: string): Promise<void> {
    const sheets = await db.listSheetsBySet(setId);
    for (const sheet of sheets) await db.deleteSheet(sheet.id);
  },
};
