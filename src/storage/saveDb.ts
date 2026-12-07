import { CONTENT_VERSION, RULES_VERSION, SAVE_VERSION } from "../engine/content";

export const SAVE_SCHEMA_VERSION = SAVE_VERSION;
export const EXPECTED_RULES_VERSION = RULES_VERSION;
export const EXPECTED_CONTENT_VERSION = CONTENT_VERSION;

const DB_NAME = "loop-city-db";
const DB_VERSION = 2;
const STORE_ACTIVE = "activeRun";
const STORE_HISTORY = "runHistory";
const STORE_PROFILE = "metaProfile";
const STORE_LAST_RESULT = "lastResult";

export interface SavedRunRecord<TState = unknown, TCommand = unknown> {
  id: "current";
  runId: string;
  saveVersion: number;
  rulesVersion: string;
  contentVersion: string;
  seq: number;
  updatedAt: number;
  stateHash: string;
  state: TState;
  commandLog: Array<{ seq: number; command: TCommand }>;
}

export interface LastResultRecord<TState = unknown> {
  id: "latest";
  runId: string;
  saveVersion: number;
  rulesVersion: string;
  contentVersion: string;
  finishedAt: number;
  stateHash: string;
  state: TState;
}

export interface RunHistoryEntry {
  id: string;
  finishedAt: number;
  seed: string;
  scenarioId: string;
  mayorId: string;
  outcome: string;
  finalTurn: number;
  finalPopulation: number;
  finalFunds: number;
  cumulativeExports: number;
  electionsWon: number;
  rulesVersion: string;
  contentVersion: string;
}

export interface MetaProfile {
  id: "profile";
  saveVersion: number;
  unlockedScenarios: string[];
  unlockedMayors: string[];
  totalRuns: number;
  victories: number;
}

export type LoadRunResult<TState = unknown, TCommand = unknown> =
  | { status: "empty" }
  | { status: "ok"; record: SavedRunRecord<TState, TCommand>; migrated: boolean }
  | {
      status: "incompatible";
      reason: string;
      foundSaveVersion?: number;
      foundRulesVersion?: string;
      foundContentVersion?: string;
    };

export type SaveActiveRunOutcome =
  | { ok: true }
  | { ok: false; reason: "incompatible_existing" | "run_conflict" | "stale_seq" };

const memoryFallback = {
  active: null as SavedRunRecord | null,
  lastResult: null as LastResultRecord | null,
  history: [] as RunHistoryEntry[],
  profile: null as MetaProfile | null
};

export function createRunId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ACTIVE)) {
        db.createObjectStore(STORE_ACTIVE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_PROFILE)) {
        db.createObjectStore(STORE_PROFILE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_LAST_RESULT)) {
        db.createObjectStore(STORE_LAST_RESULT, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function reqValue<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request error"));
  });
}

function isCompatibleMeta(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Partial<SavedRunRecord>;
  return (
    obj.saveVersion === SAVE_SCHEMA_VERSION &&
    obj.rulesVersion === EXPECTED_RULES_VERSION &&
    obj.contentVersion === EXPECTED_CONTENT_VERSION
  );
}

function migrateActiveRun<TState, TCommand>(
  raw: unknown,
  validateState?: (state: TState, record: SavedRunRecord<TState, TCommand>) => string | null
): LoadRunResult<TState, TCommand> {
  if (!raw || typeof raw !== "object") {
    return { status: "empty" };
  }
  const obj = raw as Partial<SavedRunRecord<TState, TCommand>>;
  const sv = typeof obj.saveVersion === "number" ? obj.saveVersion : -1;
  if (sv > SAVE_SCHEMA_VERSION || sv < 1) {
    return {
      status: "incompatible",
      reason: `未知のセーブ形式 (v${String(obj.saveVersion)}) のため読み込めません。元データは保持されています。`,
      foundSaveVersion: typeof obj.saveVersion === "number" ? obj.saveVersion : undefined,
      foundRulesVersion: obj.rulesVersion,
      foundContentVersion: obj.contentVersion
    };
  }
  if (obj.rulesVersion !== EXPECTED_RULES_VERSION || obj.contentVersion !== EXPECTED_CONTENT_VERSION) {
    return {
      status: "incompatible",
      reason: `ルール版 (${String(obj.rulesVersion)}) またはコンテンツ版 (${String(obj.contentVersion)}) が現在版 (${EXPECTED_RULES_VERSION} / ${EXPECTED_CONTENT_VERSION}) と一致しません。元データは保持されています。`,
      foundSaveVersion: sv,
      foundRulesVersion: obj.rulesVersion,
      foundContentVersion: obj.contentVersion
    };
  }
  if (!obj.state || typeof obj.seq !== "number" || !Number.isInteger(obj.seq) || obj.seq < 0) {
    return {
      status: "incompatible",
      reason: "セーブデータの必須項目が破損しています。元データは保持されています。",
      foundSaveVersion: sv,
      foundRulesVersion: obj.rulesVersion,
      foundContentVersion: obj.contentVersion
    };
  }

  const record: SavedRunRecord<TState, TCommand> = {
    id: "current",
    runId: typeof obj.runId === "string" && obj.runId.length > 0 ? obj.runId : "legacy-run",
    saveVersion: SAVE_SCHEMA_VERSION,
    rulesVersion: EXPECTED_RULES_VERSION,
    contentVersion: EXPECTED_CONTENT_VERSION,
    seq: obj.seq,
    updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : Date.now(),
    stateHash: typeof obj.stateHash === "string" ? obj.stateHash : "",
    state: obj.state,
    commandLog: Array.isArray(obj.commandLog) ? obj.commandLog : []
  };

  if (validateState) {
    const err = validateState(record.state, record);
    if (err) {
      return {
        status: "incompatible",
        reason: `セーブデータの整合性検証に失敗しました（${err}）。元データは保持されています。`,
        foundSaveVersion: sv,
        foundRulesVersion: obj.rulesVersion,
        foundContentVersion: obj.contentVersion
      };
    }
  }

  return {
    status: "ok",
    migrated: false,
    record
  };
}

function checkWriteConflict(
  existing: unknown,
  params: { runId: string; seq: number; expectedPrevSeq?: number; allowOverwriteDifferentRun?: boolean }
): SaveActiveRunOutcome {
  if (!existing) return { ok: true };
  if (!isCompatibleMeta(existing)) {
    return { ok: false, reason: "incompatible_existing" };
  }
  const cur = existing as SavedRunRecord;
  if (cur.runId && cur.runId !== params.runId) {
    if (!params.allowOverwriteDifferentRun) {
      return { ok: false, reason: "run_conflict" };
    }
    return { ok: true };
  }
  if (params.expectedPrevSeq !== undefined && cur.seq !== params.expectedPrevSeq) {
    return { ok: false, reason: "stale_seq" };
  }
  if (params.seq < cur.seq) {
    return { ok: false, reason: "stale_seq" };
  }
  return { ok: true };
}

export async function saveActiveRun<TState, TCommand>(params: {
  runId: string;
  state: TState;
  seq: number;
  expectedPrevSeq?: number;
  allowOverwriteDifferentRun?: boolean;
  stateHash: string;
  commandLog: Array<{ seq: number; command: TCommand }>;
  rulesVersion?: string;
  contentVersion?: string;
}): Promise<SaveActiveRunOutcome> {
  const record: SavedRunRecord<TState, TCommand> = {
    id: "current",
    runId: params.runId,
    saveVersion: SAVE_SCHEMA_VERSION,
    rulesVersion: params.rulesVersion ?? EXPECTED_RULES_VERSION,
    contentVersion: params.contentVersion ?? EXPECTED_CONTENT_VERSION,
    seq: params.seq,
    updatedAt: Date.now(),
    stateHash: params.stateHash,
    state: structuredClone(params.state),
    commandLog: structuredClone(params.commandLog)
  };

  if (!hasIndexedDb()) {
    const check = checkWriteConflict(memoryFallback.active, params);
    if (!check.ok) return check;
    memoryFallback.active = record;
    return { ok: true };
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_ACTIVE, "readwrite");
    const store = tx.objectStore(STORE_ACTIVE);
    const existing = await reqValue(store.get("current"));
    const check = checkWriteConflict(existing, params);
    if (!check.ok) {
      await txDone(tx);
      return check;
    }
    store.put(record);
    await txDone(tx);
    return { ok: true };
  } finally {
    db.close();
  }
}

export async function loadActiveRun<TState = unknown, TCommand = unknown>(
  validateState?: (state: TState, record: SavedRunRecord<TState, TCommand>) => string | null
): Promise<LoadRunResult<TState, TCommand>> {
  if (!hasIndexedDb()) {
    return migrateActiveRun<TState, TCommand>(memoryFallback.active, validateState);
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_ACTIVE, "readonly");
    const raw = await reqValue(tx.objectStore(STORE_ACTIVE).get("current"));
    await txDone(tx);
    return migrateActiveRun<TState, TCommand>(raw, validateState);
  } finally {
    db.close();
  }
}

export async function clearActiveRun(): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.active = null;
    return;
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_ACTIVE, "readwrite");
    tx.objectStore(STORE_ACTIVE).delete("current");
    await txDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Atomically records the finished run snapshot + history entry and clears the
 * matching active run in a single IndexedDB transaction.
 */
export async function finishRunAtomically<TState>(params: {
  runId: string;
  state: TState;
  stateHash: string;
  historyEntry: RunHistoryEntry;
  rulesVersion?: string;
  contentVersion?: string;
}): Promise<void> {
  const resultRecord: LastResultRecord<TState> = {
    id: "latest",
    runId: params.runId,
    saveVersion: SAVE_SCHEMA_VERSION,
    rulesVersion: params.rulesVersion ?? EXPECTED_RULES_VERSION,
    contentVersion: params.contentVersion ?? EXPECTED_CONTENT_VERSION,
    finishedAt: params.historyEntry.finishedAt,
    stateHash: params.stateHash,
    state: structuredClone(params.state)
  };
  const entry = structuredClone(params.historyEntry);

  if (!hasIndexedDb()) {
    memoryFallback.lastResult = resultRecord;
    memoryFallback.history = [entry, ...memoryFallback.history.filter((h) => h.id !== entry.id)].slice(0, 50);
    if (memoryFallback.active?.runId === params.runId) {
      memoryFallback.active = null;
    }
    return;
  }

  const db = await openDb();
  try {
    const tx = db.transaction([STORE_ACTIVE, STORE_HISTORY, STORE_LAST_RESULT], "readwrite");
    const activeStore = tx.objectStore(STORE_ACTIVE);
    const historyStore = tx.objectStore(STORE_HISTORY);
    const resultStore = tx.objectStore(STORE_LAST_RESULT);

    const existingActive = (await reqValue(activeStore.get("current"))) as SavedRunRecord | undefined;
    resultStore.put(resultRecord);
    historyStore.put(entry);
    if (existingActive && isCompatibleMeta(existingActive) && existingActive.runId === params.runId) {
      activeStore.delete("current");
    }
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function loadLastResult<TState = unknown>(
  validateState?: (state: TState, record: LastResultRecord<TState>) => string | null
): Promise<LastResultRecord<TState> | null> {
  const validate = (raw: unknown): LastResultRecord<TState> | null => {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as LastResultRecord<TState>;
    if (
      rec.saveVersion !== SAVE_SCHEMA_VERSION ||
      rec.rulesVersion !== EXPECTED_RULES_VERSION ||
      rec.contentVersion !== EXPECTED_CONTENT_VERSION ||
      !rec.state
    ) {
      return null;
    }
    if (validateState && validateState(rec.state, rec)) return null;
    return rec;
  };

  if (!hasIndexedDb()) {
    return validate(memoryFallback.lastResult);
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_LAST_RESULT, "readonly");
    const raw = await reqValue(tx.objectStore(STORE_LAST_RESULT).get("latest"));
    await txDone(tx);
    return validate(raw);
  } finally {
    db.close();
  }
}

export async function appendRunHistory(entry: RunHistoryEntry): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.history = [entry, ...memoryFallback.history.filter((h) => h.id !== entry.id)].slice(0, 50);
    return;
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_HISTORY, "readwrite");
    tx.objectStore(STORE_HISTORY).put(structuredClone(entry));
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function listRunHistory(): Promise<RunHistoryEntry[]> {
  if (!hasIndexedDb()) {
    return [...memoryFallback.history].sort((a, b) => b.finishedAt - a.finishedAt);
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_HISTORY, "readonly");
    const all = (await reqValue(tx.objectStore(STORE_HISTORY).getAll())) as RunHistoryEntry[];
    await txDone(tx);
    return all.sort((a, b) => b.finishedAt - a.finishedAt);
  } finally {
    db.close();
  }
}

const DEFAULT_PROFILE: MetaProfile = {
  id: "profile",
  saveVersion: SAVE_SCHEMA_VERSION,
  unlockedScenarios: ["port_city", "science_city", "eco_city", "survival_city"],
  unlockedMayors: ["developer", "researcher", "coordinator"],
  totalRuns: 0,
  victories: 0
};

export async function loadMetaProfile(): Promise<MetaProfile> {
  if (!hasIndexedDb()) {
    return memoryFallback.profile ?? { ...DEFAULT_PROFILE };
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_PROFILE, "readonly");
    const raw = (await reqValue(tx.objectStore(STORE_PROFILE).get("profile"))) as MetaProfile | undefined;
    await txDone(tx);
    return raw ? { ...DEFAULT_PROFILE, ...raw } : { ...DEFAULT_PROFILE };
  } finally {
    db.close();
  }
}

export async function saveMetaProfile(profile: MetaProfile): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.profile = structuredClone(profile);
    return;
  }

  const db = await openDb();
  try {
    const tx = db.transaction(STORE_PROFILE, "readwrite");
    tx.objectStore(STORE_PROFILE).put(structuredClone(profile));
    await txDone(tx);
  } finally {
    db.close();
  }
}
