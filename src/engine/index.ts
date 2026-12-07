/**
 * Public API of the Loop City simulation engine.
 * Pure TypeScript: no DOM, Pixi, clocks, Math.random or storage.
 */
export * from "./types.ts";
export * from "./content.ts";
export {
  applyCommand,
  canPlayCardAnywhere,
  computeVoteShare,
  constructionTargetError,
  createInitialState,
  effectivePlayCost,
  hasLegalCardPlay,
  isWinningShare,
  playCardError,
  buildRoadError,
  replayCommands,
  settledGoalContext,
  validTargets,
} from "./simulation.ts";
export type { PlayCost } from "./simulation.ts";
export {
  boardUpkeep,
  checkInvariants,
  computeNextTurnProjection,
  computePlacementPreview,
  computeStateHash,
} from "./queries.ts";
export { computeSettlement, buildingLabel } from "./settlement.ts";
export type { SettlementOutcome } from "./settlement.ts";
export {
  allCardInstances,
  currentOperations,
  deckSize,
  evaluateDistricts,
  findBuilding,
  goalContext,
  isElectionTurn,
  listBuildings,
  roadComponent,
  termOfTurn,
  tileAt,
} from "./helpers.ts";
export { generateMap, validateMapState, roadCostField, orthNeighbors } from "./mapGen.ts";
export * as rational from "./rational.ts";
export { deriveStreams, normalizeSeed, cursorFor, mulberry32Step } from "./rng.ts";
