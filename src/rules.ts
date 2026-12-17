// Game constants for the proof of concept. Tune freely; everything reads from here.

export const RULES = {
  width: 10,
  height: 10,
  maxTurns: 40, // full rounds (each player acts once per round)
  visionRadius: 3, // Chebyshev distance
  startOre: 10,
  gatherAmount: 2,
  cpPerTurn: 1, // command points added at the start of each of your turns
  cpMax: 3,
  cpPerOrder: 1,
  maxToolRoundsPerTurn: 4, // how many request/response rounds a commander gets per turn
  units: {
    worker: { hp: 5, atk: 1, speed: 2, cost: 5, trainedAt: "hq" },
    soldier: { hp: 10, atk: 3, speed: 2, cost: 10, trainedAt: "barracks" },
  },
  buildings: {
    hq: { hp: 30, cost: 0 },
    barracks: { hp: 15, cost: 15 },
  },
} as const;

export type PlayerId = "A" | "B";
export type UnitKind = keyof typeof RULES.units;
export type BuildingKind = keyof typeof RULES.buildings;

/** Symmetric starting map. B's layout is A's rotated 180 degrees. */
export const MAP = {
  hq: { A: { x: 1, y: 1 }, B: { x: 8, y: 8 } },
  workers: {
    A: [
      { x: 2, y: 1 },
      { x: 1, y: 2 },
    ],
    B: [
      { x: 7, y: 8 },
      { x: 8, y: 7 },
    ],
  },
  ore: [
    { x: 3, y: 1, amount: 30 },
    { x: 1, y: 3, amount: 30 },
    { x: 6, y: 8, amount: 30 },
    { x: 8, y: 6, amount: 30 },
    { x: 4, y: 5, amount: 40 },
    { x: 5, y: 4, amount: 40 },
  ],
  walls: [
    { x: 2, y: 6 },
    { x: 7, y: 3 },
    { x: 3, y: 7 },
    { x: 6, y: 2 },
    { x: 4, y: 4 },
    { x: 5, y: 5 },
  ],
};
