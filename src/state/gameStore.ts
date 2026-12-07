import { createContext, createMemo, createSignal, useContext } from "solid-js";
import type { Accessor } from "solid-js";
import {
  applyCommand,
  buildRoadError,
  CARDS,
  checkInvariants,
  computeNextTurnProjection,
  computePlacementPreview,
  computeStateHash,
  createInitialState,
  FLOODWALL_COST,
  tileAt,
  validTargets
} from "../engine/index";
import type {
  CardDefId,
  CardInstance,
  Coord,
  GameCommand,
  GameEvent,
  GameState,
  MayorId,
  PlacementPreview,
  ScenarioId,
  SettlementReport,
  TurnProjection
} from "../engine/types";
import { soundEngine } from "../audio/index";
import type { AmbientMood } from "../audio/index";
import {
  clearActiveRun,
  createRunId,
  finishRunAtomically,
  listRunHistory,
  loadActiveRun,
  loadLastResult,
  saveActiveRun
} from "../storage/index";
import type { LastResultRecord, RunHistoryEntry, SavedRunRecord } from "../storage/index";

export type ToolMode = "none" | "road" | "floodwall";

export function assetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || "/";
  return `${base.endsWith("/") ? base : `${base}/`}${relativePath.replace(/^\/+/, "")}`;
}

export function mayorPortraitUrl(mayorId: MayorId): string {
  const slug = mayorId === "coordinator" ? "mediator" : mayorId;
  return assetUrl(`art/mayor-${slug}.svg`);
}

function validateSavedState(
  state: GameState,
  record: SavedRunRecord<GameState, GameCommand>
): string | null {
  if (!state || typeof state !== "object" || typeof state.seq !== "number") {
    return "状態データが不正です";
  }
  if (record.seq !== state.seq) {
    return `通番不一致 (record=${record.seq}, state=${state.seq})`;
  }
  if (record.commandLog.length > 0) {
    let prev = 0;
    for (const item of record.commandLog) {
      if (typeof item.seq !== "number" || item.seq <= prev) {
        return "コマンドログ通番が不連続です";
      }
      prev = item.seq;
    }
    if (prev !== record.seq) {
      return `コマンドログ末尾通番不一致 (${prev} !== ${record.seq})`;
    }
  } else if (record.seq !== 0) {
    return "コマンドログが欠落しています";
  }
  const actualHash = computeStateHash(state);
  if (record.stateHash && record.stateHash !== actualHash) {
    return "状態ハッシュが一致しません";
  }
  const inv = checkInvariants(state);
  if (inv.length > 0) {
    return `不変条件違反: ${inv[0]}`;
  }
  return null;
}

function validateLastResultState(
  state: GameState,
  record: LastResultRecord<GameState>
): string | null {
  if (!state || !state.ended) return "終了状態ではありません";
  const actualHash = computeStateHash(state);
  if (record.stateHash && record.stateHash !== actualHash) {
    return "戦績ハッシュが一致しません";
  }
  return null;
}

function deriveAmbientMood(state: GameState): AmbientMood {
  if (state.ended?.reason === "victory") return "celebration";
  if (
    state.bankruptcyStreak > 0 ||
    state.resources.pollution >= 12 ||
    state.events.active.some((e) => e.type === "flood" || e.type === "global_recession")
  ) {
    return "tension";
  }
  const hasHeavyIndustry = state.map.tiles.some(
    (t) => t.building && (t.building.defId === "steel_mill" || t.building.defId === "workshop")
  );
  if (hasHeavyIndustry && state.turn >= 6) return "industrial";
  return "calm";
}

function playSfxForEvents(events: GameEvent[]): void {
  let playedTurn = false;
  for (const ev of events) {
    switch (ev.type) {
      case "building_placed":
        soundEngine.playSfx("buildPlace");
        break;
      case "road_built":
      case "floodwall_built":
        soundEngine.playSfx("roadPlace");
        break;
      case "building_sold":
        soundEngine.playSfx("demolish");
        break;
      case "policy_enacted":
      case "tech_registered":
        soundEngine.playSfx("policyEnact");
        break;
      case "loan_taken":
        soundEngine.playSfx("coinGain");
        break;
      case "settlement":
        if (!playedTurn) {
          soundEngine.playSfx("turnAdvance");
          playedTurn = true;
        }
        if (ev.report.exports.sold > 0) {
          soundEngine.playSfx("exportShip");
        }
        if (ev.report.finance.delta > 0) {
          soundEngine.playSfx("coinGain");
        }
        if (ev.report.power.blackout || ev.report.food.shortage > 0) {
          soundEngine.playSfx("warningAlert");
        }
        break;
      case "bankruptcy_warning":
      case "city_event_announced":
        soundEngine.playSfx("warningAlert");
        break;
      case "election":
        soundEngine.playSfx("electionStart");
        break;
      case "run_ended":
        soundEngine.playSfx(ev.reason === "victory" ? "electionWin" : "electionLose");
        break;
      case "pledge_chosen":
      case "reward_chosen":
      case "perk_chosen":
        soundEngine.playSfx("cardPlay");
        break;
      default:
        break;
    }
  }
}

export interface GameController {
  state: Accessor<GameState | null>;
  lastFinishedState: Accessor<GameState | null>;
  commandLog: Accessor<Array<{ seq: number; command: GameCommand }>>;
  selectedCardId: Accessor<number | null>;
  selectedCard: Accessor<CardInstance | null>;
  toolMode: Accessor<ToolMode>;
  selectedTile: Accessor<Coord | null>;
  hoveredTile: Accessor<Coord | null>;
  lastError: Accessor<string | null>;
  lastNotice: Accessor<string | null>;
  lastSettlementPulse: Accessor<{ seq: number; report: SettlementReport } | null>;
  showSettlementModal: Accessor<boolean>;
  showParliamentModal: Accessor<boolean>;
  showDeckModal: Accessor<boolean>;
  showAccessibleMap: Accessor<boolean>;
  autoPlaySpeed: Accessor<0 | 1 | 2>;
  reducedMotion: Accessor<boolean>;
  renderMode: Accessor<"3d" | "2d-fallback">;
  savedRunStatus: Accessor<"loading" | "none" | "ready" | "incompatible">;
  savedRunSummary: Accessor<{ turn: number; scenarioId: ScenarioId; mayorId: MayorId; seed: number } | null>;
  savedRunIncompatibleReason: Accessor<string | null>;
  runHistory: Accessor<RunHistoryEntry[]>;
  projection: Accessor<TurnProjection | null>;
  validTargetCoords: Accessor<Coord[]>;
  placementPreview: Accessor<PlacementPreview | null>;
  pendingConfirmTile: Accessor<Coord | null>;

  bootstrap(): Promise<void>;
  startNewRun(config: { seed: string | number; scenarioId: ScenarioId; mayorId: MayorId }): Promise<void>;
  resumeSavedRun(opts?: { unlockAudio?: boolean }): Promise<boolean>;
  restoreLastResult(): Promise<boolean>;
  abandonSavedRun(): Promise<void>;
  dispatch(command: GameCommand, opts?: { expectedTurn?: number }): boolean;
  selectCard(instanceId: number | null): void;
  setToolMode(mode: ToolMode): void;
  setSelectedTile(coord: Coord | null): void;
  setHoveredTile(coord: Coord | null): void;
  stagePlacementTile(coord: Coord): void;
  handleTileInteract(coord: Coord): void;
  confirmPendingPlacement(): void;
  cancelSelection(): void;
  setShowSettlementModal(open: boolean): void;
  setShowParliamentModal(open: boolean): void;
  setShowDeckModal(open: boolean): void;
  setShowAccessibleMap(open: boolean): void;
  setAutoPlaySpeed(speed: 0 | 1 | 2): void;
  setReducedMotion(reduced: boolean): void;
  setRenderMode(mode: "3d" | "2d-fallback"): void;
  clearMessages(): void;
  pushNotice(msg: string): void;
}

export function createGameController(): GameController {
  const [state, setState] = createSignal<GameState | null>(null);
  const [lastFinishedState, setLastFinishedState] = createSignal<GameState | null>(null);
  const [commandLog, setCommandLog] = createSignal<Array<{ seq: number; command: GameCommand }>>([]);
  const [selectedCardId, setSelectedCardId] = createSignal<number | null>(null);
  const [toolMode, setToolModeSignal] = createSignal<ToolMode>("none");
  const [selectedTile, setSelectedTile] = createSignal<Coord | null>(null);
  const [hoveredTile, setHoveredTile] = createSignal<Coord | null>(null);
  const [pendingConfirmTile, setPendingConfirmTile] = createSignal<Coord | null>(null);
  const [lastError, setLastError] = createSignal<string | null>(null);
  const [lastNotice, setLastNotice] = createSignal<string | null>(null);
  const [lastSettlementPulse, setLastSettlementPulse] = createSignal<{
    seq: number;
    report: SettlementReport;
  } | null>(null);
  const [showSettlementModal, setShowSettlementModal] = createSignal(false);
  const [showParliamentModal, setShowParliamentModal] = createSignal(false);
  const [showDeckModal, setShowDeckModal] = createSignal(false);
  const [showAccessibleMap, setShowAccessibleMap] = createSignal(false);
  const [autoPlaySpeed, setAutoPlaySpeed] = createSignal<0 | 1 | 2>(0);
  const [reducedMotion, setReducedMotion] = createSignal(
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
  const [renderMode, setRenderMode] = createSignal<"3d" | "2d-fallback">("3d");
  const [savedRunStatus, setSavedRunStatus] = createSignal<"loading" | "none" | "ready" | "incompatible">("loading");
  const [savedRunSummary, setSavedRunSummary] = createSignal<{
    turn: number;
    scenarioId: ScenarioId;
    mayorId: MayorId;
    seed: number;
  } | null>(null);
  const [savedRunIncompatibleReason, setSavedRunIncompatibleReason] = createSignal<string | null>(null);
  const [runHistory, setRunHistory] = createSignal<RunHistoryEntry[]>([]);

  // Synchronous authoritative refs so back-to-back dispatches before Solid 2.0
  // microtask flush never read stale state or overwrite each other.
  let currentState: GameState | null = null;
  let currentLog: Array<{ seq: number; command: GameCommand }> = [];
  let currentRunId: string | null = null;
  let busy = false;
  let persistChain: Promise<void> = Promise.resolve();
  let errorTimer: ReturnType<typeof setTimeout> | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  function showError(msg: string): void {
    setLastError(msg);
    if (errorTimer) clearTimeout(errorTimer);
    errorTimer = setTimeout(() => setLastError(null), 4500);
  }

  function pushNotice(msg: string): void {
    setLastNotice(msg);
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => setLastNotice(null), 3500);
  }

  function clearMessages(): void {
    setLastError(null);
    setLastNotice(null);
  }

  const selectedCard = createMemo<CardInstance | null>(() => {
    const s = state();
    const id = selectedCardId();
    if (!s || id === null) return null;
    return s.cards.hand.find((c) => c.instanceId === id) ?? null;
  });

  const projection = createMemo<TurnProjection | null>(() => {
    const s = state();
    if (!s) return null;
    return computeNextTurnProjection(s);
  });

  const validTargetCoords = createMemo<Coord[]>(() => {
    const s = state();
    if (!s || s.phase !== "planning") return [];
    const card = selectedCard();
    if (card) {
      const def = CARDS[card.defId];
      if (def.kind === "construction") {
        return validTargets(s, card);
      }
      return [];
    }
    const tool = toolMode();
    if (tool === "road") {
      const coords: Coord[] = [];
      for (const tile of s.map.tiles) {
        if (!buildRoadError(s, tile.x, tile.y)) {
          coords.push({ x: tile.x, y: tile.y });
        }
      }
      return coords;
    }
    if (tool === "floodwall") {
      if (s.resources.funds < FLOODWALL_COST || s.ap < 1) return [];
      const coords: Coord[] = [];
      for (const tile of s.map.tiles) {
        if (tile.terrain === "waterfront" && !tile.hasFloodwall) {
          coords.push({ x: tile.x, y: tile.y });
        }
      }
      return coords;
    }
    return [];
  });

  const previewTargetTile = createMemo<Coord | null>(() => pendingConfirmTile() ?? hoveredTile());

  const placementPreview = createMemo<PlacementPreview | null>(() => {
    const s = state();
    if (!s || s.phase !== "planning") return null;
    const card = selectedCard();
    const target = previewTargetTile();

    if (card) {
      const def = CARDS[card.defId];
      if (def.kind === "construction") {
        if (!target) return null;
        return computePlacementPreview(s, {
          type: "play_card",
          instanceId: card.instanceId,
          target
        });
      }
      return computePlacementPreview(s, {
        type: "play_card",
        instanceId: card.instanceId
      });
    }

    const tool = toolMode();
    if (tool === "road" && target) {
      return computePlacementPreview(s, { type: "build_road", x: target.x, y: target.y });
    }
    if (tool === "floodwall" && target) {
      return computePlacementPreview(s, { type: "build_floodwall", x: target.x, y: target.y });
    }
    return null;
  });

  function enqueuePersist(
    runId: string,
    nextState: GameState,
    nextLog: Array<{ seq: number; command: GameCommand }>,
    opts: { expectedPrevSeq?: number; allowOverwriteDifferentRun?: boolean }
  ): Promise<void> {
    const stateSnap = structuredClone(nextState);
    const logSnap = structuredClone(nextLog);
    const hash = computeStateHash(stateSnap);

    persistChain = persistChain
      .then(async () => {
        if (stateSnap.ended) {
          const entry: RunHistoryEntry = {
            id: `${runId}-${stateSnap.seed}`,
            finishedAt: Date.now(),
            seed: String(stateSnap.seed),
            scenarioId: stateSnap.scenarioId,
            mayorId: stateSnap.mayorId,
            outcome: stateSnap.ended.reason,
            finalTurn: stateSnap.ended.turn,
            finalPopulation: stateSnap.resources.population,
            finalFunds: stateSnap.resources.funds,
            cumulativeExports: stateSnap.cumulativeExports,
            electionsWon: stateSnap.electionsWon,
            rulesVersion: stateSnap.version.rules,
            contentVersion: stateSnap.version.content
          };
          await finishRunAtomically({
            runId,
            state: stateSnap,
            stateHash: hash,
            historyEntry: entry,
            rulesVersion: stateSnap.version.rules,
            contentVersion: stateSnap.version.content
          });
          setLastFinishedState(stateSnap);
          if (savedRunStatus() !== "incompatible") {
            setSavedRunStatus("none");
            setSavedRunSummary(null);
          }
          const list = await listRunHistory();
          setRunHistory(list);
          return;
        }

        const outcome = await saveActiveRun({
          runId,
          state: stateSnap,
          seq: stateSnap.seq,
          expectedPrevSeq: opts.expectedPrevSeq,
          allowOverwriteDifferentRun: opts.allowOverwriteDifferentRun,
          stateHash: hash,
          commandLog: logSnap,
          rulesVersion: stateSnap.version.rules,
          contentVersion: stateSnap.version.content
        });

        if (outcome.ok) {
          setSavedRunStatus("ready");
          setSavedRunSummary({
            turn: stateSnap.turn,
            scenarioId: stateSnap.scenarioId,
            mayorId: stateSnap.mayorId,
            seed: stateSnap.seed
          });
        } else if (outcome.reason === "incompatible_existing") {
          setSavedRunStatus("incompatible");
          pushNotice("旧版または未知版のセーブを保護中のため自動保存を一時保留しています（ホームでクリア可能）。");
        } else if (outcome.reason === "stale_seq" || outcome.reason === "run_conflict") {
          showError("別タブでより新しいセーブが更新されたため、このタブからの上書きを中止しました。");
        }
      })
      .catch(() => {
        // Non-fatal in restricted/private storage
      });

    return persistChain;
  }

  async function bootstrap(): Promise<void> {
    try {
      const [saved, history, lastRes] = await Promise.all([
        loadActiveRun<GameState, GameCommand>(validateSavedState),
        listRunHistory(),
        loadLastResult<GameState>(validateLastResultState)
      ]);
      setRunHistory(history);
      if (lastRes) {
        setLastFinishedState(lastRes.state);
      }
      if (saved.status === "ok") {
        setSavedRunStatus("ready");
        setSavedRunSummary({
          turn: saved.record.state.turn,
          scenarioId: saved.record.state.scenarioId,
          mayorId: saved.record.state.mayorId,
          seed: saved.record.state.seed
        });
        setSavedRunIncompatibleReason(null);
      } else if (saved.status === "incompatible") {
        setSavedRunStatus("incompatible");
        setSavedRunIncompatibleReason(saved.reason);
        setSavedRunSummary(null);
      } else {
        setSavedRunStatus("none");
        setSavedRunSummary(null);
        setSavedRunIncompatibleReason(null);
      }
    } catch {
      setSavedRunStatus("none");
    }
  }

  async function startNewRun(config: {
    seed: string | number;
    scenarioId: ScenarioId;
    mayorId: MayorId;
  }): Promise<void> {
    soundEngine.unlock();
    const initial = createInitialState(config);
    const runId = createRunId();
    currentState = initial;
    currentLog = [];
    currentRunId = runId;

    setState(initial);
    setCommandLog([]);
    setSelectedCardId(null);
    setToolModeSignal("none");
    setSelectedTile(initial.map.townHall);
    setPendingConfirmTile(null);
    setAutoPlaySpeed(0);
    setShowSettlementModal(false);
    setShowParliamentModal(false);
    setShowDeckModal(false);
    clearMessages();
    soundEngine.setAmbientMood(deriveAmbientMood(initial));
    soundEngine.playSfx("cardPlay");
    await enqueuePersist(runId, initial, [], { allowOverwriteDifferentRun: true });
  }

  async function resumeSavedRun(opts?: { unlockAudio?: boolean }): Promise<boolean> {
    const shouldUnlock = opts?.unlockAudio ?? true;
    if (shouldUnlock) soundEngine.unlock();
    const saved = await loadActiveRun<GameState, GameCommand>(validateSavedState);
    if (saved.status !== "ok") {
      if (saved.status === "incompatible") {
        setSavedRunStatus("incompatible");
        setSavedRunIncompatibleReason(saved.reason);
      }
      return false;
    }
    currentState = saved.record.state;
    currentLog = saved.record.commandLog;
    currentRunId = saved.record.runId;

    setState(saved.record.state);
    setCommandLog(saved.record.commandLog);
    setSelectedCardId(null);
    setToolModeSignal("none");
    setSelectedTile(saved.record.state.map.townHall);
    setPendingConfirmTile(null);
    setAutoPlaySpeed(0);
    clearMessages();
    soundEngine.setAmbientMood(deriveAmbientMood(saved.record.state));
    if (shouldUnlock) soundEngine.playSfx("buttonClick");
    return true;
  }

  async function restoreLastResult(): Promise<boolean> {
    const existing = currentState;
    if (existing?.ended) {
      setLastFinishedState(existing);
      return true;
    }
    const loaded = await loadLastResult<GameState>(validateLastResultState);
    if (!loaded) return false;
    setLastFinishedState(loaded.state);
    return true;
  }

  async function abandonSavedRun(): Promise<void> {
    await clearActiveRun();
    setSavedRunStatus("none");
    setSavedRunSummary(null);
    setSavedRunIncompatibleReason(null);
  }

  function dispatch(command: GameCommand, opts?: { expectedTurn?: number }): boolean {
    const current = currentState;
    if (!current || busy) return false;
    if (
      command.type === "advance_turn" &&
      opts?.expectedTurn !== undefined &&
      current.turn !== opts.expectedTurn
    ) {
      return false;
    }

    soundEngine.unlock();
    busy = true;
    try {
      const prevSeq = current.seq;
      const result = applyCommand(current, command);
      if (!result.ok) {
        showError(result.error);
        soundEngine.playSfx("errorBuzz");
        return false;
      }

      const nextLog = [...currentLog, { seq: result.state.seq, command }];
      const runId = currentRunId ?? createRunId();
      currentRunId = runId;
      currentState = result.state;
      currentLog = nextLog;

      setState(result.state);
      setCommandLog(nextLog);
      if (result.state.ended) {
        setLastFinishedState(result.state);
      }
      setLastError(null);
      setPendingConfirmTile(null);

      if (
        command.type === "play_card" ||
        command.type === "advance_turn" ||
        command.type === "discard_card"
      ) {
        setSelectedCardId(null);
      }
      if (command.type === "advance_turn") {
        setToolModeSignal("none");
      }

      if (result.state.phase !== "planning") {
        setAutoPlaySpeed(0);
      }

      const settlementEvent = result.events.find(
        (ev): ev is Extract<GameEvent, { type: "settlement" }> => ev.type === "settlement"
      );
      if (settlementEvent) {
        setLastSettlementPulse({ seq: result.state.seq, report: settlementEvent.report });
        if (settlementEvent.report.power.blackout) {
          pushNotice("停電が発生しました。電力不足の施設を確認してください。");
        } else if (settlementEvent.report.food.shortage > 0) {
          pushNotice(`食料が ${settlementEvent.report.food.shortage} 不足しました。`);
        }
      }

      const announced = result.events.find(
        (ev): ev is Extract<GameEvent, { type: "city_event_announced" }> => ev.type === "city_event_announced"
      );
      if (announced) {
        setAutoPlaySpeed(0);
        pushNotice("新たな社会イベント・危機が予告されました。");
      }

      if (result.events.some((ev) => ev.type === "bankruptcy_warning")) {
        setAutoPlaySpeed(0);
        pushNotice(`財政破綻警告！次期までに資金を ${result.state.recoveryNeeded} 回復してください。`);
      }

      playSfxForEvents(result.events);
      soundEngine.setAmbientMood(deriveAmbientMood(result.state));
      void enqueuePersist(runId, result.state, nextLog, { expectedPrevSeq: prevSeq });
      return true;
    } finally {
      busy = false;
    }
  }

  function selectCard(instanceId: number | null): void {
    soundEngine.unlock();
    if (instanceId === null) {
      setSelectedCardId(null);
      setPendingConfirmTile(null);
      return;
    }
    const current = currentState;
    if (!current) return;
    if (current.phase === "discard_select") {
      dispatch({ type: "discard_card", instanceId });
      return;
    }
    if (selectedCardId() === instanceId) {
      setSelectedCardId(null);
      setPendingConfirmTile(null);
      soundEngine.playSfx("buttonClick");
      return;
    }
    setToolModeSignal("none");
    setSelectedCardId(instanceId);
    setPendingConfirmTile(null);
    soundEngine.playSfx("cardSelect");
  }

  function setToolMode(mode: ToolMode): void {
    soundEngine.unlock();
    const next = toolMode() === mode ? "none" : mode;
    setSelectedCardId(null);
    setPendingConfirmTile(null);
    setToolModeSignal(next);
    soundEngine.playSfx("buttonClick");
  }

  function cancelSelection(): void {
    setSelectedCardId(null);
    setToolModeSignal("none");
    setPendingConfirmTile(null);
  }

  function stagePlacementTile(coord: Coord): void {
    setPendingConfirmTile(coord);
    setSelectedTile(coord);
    soundEngine.playSfx("cardHover");
  }

  function handleTileInteract(coord: Coord): void {
    soundEngine.unlock();
    const s = currentState;
    if (!s) return;

    const card = selectedCard();
    const tool = toolMode();
    const isPlacementAction =
      (card && CARDS[card.defId].kind === "construction") || tool === "road" || tool === "floodwall";

    if (s.phase === "planning" && isPlacementAction) {
      const pending = pendingConfirmTile();
      if (pending && pending.x === coord.x && pending.y === coord.y) {
        confirmPendingPlacement();
        return;
      }
      stagePlacementTile(coord);
      return;
    }

    setSelectedTile(coord);
    const tile = tileAt(s, coord.x, coord.y);
    if (tile?.building) {
      soundEngine.playSfx("buttonClick");
    }
  }

  function confirmPendingPlacement(): void {
    const target = pendingConfirmTile();
    const s = currentState;
    if (!s || !target) return;

    const card = selectedCard();
    if (card && CARDS[card.defId].kind === "construction") {
      dispatch({ type: "play_card", instanceId: card.instanceId, target });
      return;
    }

    const tool = toolMode();
    if (tool === "road") {
      dispatch({ type: "build_road", x: target.x, y: target.y });
      return;
    }
    if (tool === "floodwall") {
      dispatch({ type: "build_floodwall", x: target.x, y: target.y });
    }
  }

  return {
    state,
    lastFinishedState,
    commandLog,
    selectedCardId,
    selectedCard,
    toolMode,
    selectedTile,
    hoveredTile,
    lastError,
    lastNotice,
    lastSettlementPulse,
    showSettlementModal,
    showParliamentModal,
    showDeckModal,
    showAccessibleMap,
    autoPlaySpeed,
    reducedMotion,
    renderMode,
    savedRunStatus,
    savedRunSummary,
    savedRunIncompatibleReason,
    runHistory,
    projection,
    validTargetCoords,
    placementPreview,
    pendingConfirmTile,
    bootstrap,
    startNewRun,
    resumeSavedRun,
    restoreLastResult,
    abandonSavedRun,
    dispatch,
    selectCard,
    setToolMode,
    setSelectedTile,
    setHoveredTile,
    stagePlacementTile,
    handleTileInteract,
    confirmPendingPlacement,
    cancelSelection,
    setShowSettlementModal,
    setShowParliamentModal,
    setShowDeckModal,
    setShowAccessibleMap,
    setAutoPlaySpeed,
    setReducedMotion,
    setRenderMode,
    clearMessages,
    pushNotice
  };
}

export const GameContext = createContext<GameController>();

export function useGame(): GameController {
  return useContext(GameContext);
}

export function cardKindLabel(kind: (typeof CARDS)[CardDefId]["kind"]): string {
  switch (kind) {
    case "construction":
      return "建設";
    case "policy":
      return "政策";
    case "investment":
      return "投資";
    case "tech":
      return "技術";
    case "admin":
      return "行政";
  }
}

export function buildingStatusLabel(status: string): string {
  switch (status) {
    case "active":
      return "稼働中";
    case "disconnected":
      return "道路未接続";
    case "paused":
      return "休止中";
    case "flooded":
      return "浸水停止";
    case "no_power":
      return "電力不足";
    default:
      return status;
  }
}

export function productionIssueLabel(issue: string | null): string | null {
  switch (issue) {
    case "no_input":
      return "原料欠品";
    case "storage_full":
      return "在庫満杯";
    case "ore_depleted":
      return "鉱床枯渇";
    default:
      return null;
  }
}

export function formatTurnHalfYear(turn: number): string {
  const year = Math.floor((turn - 1) / 2) + 1;
  const half = turn % 2 === 1 ? "前期" : "後期";
  return `${year}年目 ${half} (T${turn}/32)`;
}
