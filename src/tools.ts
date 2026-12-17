// The commander's tool list. Same definitions are used by every backend.

import type Anthropic from "@anthropic-ai/sdk";
import type { Action } from "./sim.ts";

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object" as const,
  properties,
  required,
  additionalProperties: false,
});
const id = (d: string) => ({ type: "string", description: d });
const coord = (d: string) => ({ type: "integer", description: d });

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "move",
    description: "Move one of your units toward a tile. Units move up to 2 tiles per turn (diagonals allowed) and path around obstacles. One action per unit per turn.",
    input_schema: obj({ unit_id: id("Your unit id"), x: coord("Target x"), y: coord("Target y") }, ["unit_id", "x", "y"]),
    strict: true,
  },
  {
    name: "gather",
    description: "A worker next to an ore node (including diagonally) collects 2 ore into your stockpile.",
    input_schema: obj({ unit_id: id("Your worker id") }, ["unit_id"]),
    strict: true,
  },
  {
    name: "build_barracks",
    description: "A worker builds a barracks (15 ore) on an empty tile next to it. Barracks train soldiers.",
    input_schema: obj({ unit_id: id("Your worker id"), x: coord("Site x"), y: coord("Site y") }, ["unit_id", "x", "y"]),
    strict: true,
  },
  {
    name: "train",
    description: "Train a unit at one of your buildings: worker at HQ (5 ore), soldier at barracks (10 ore). One per building per turn.",
    input_schema: obj(
      { building_id: id("Your building id"), unit_kind: { type: "string", enum: ["worker", "soldier"] } },
      ["building_id", "unit_kind"],
    ),
    strict: true,
  },
  {
    name: "attack",
    description: "Attack an enemy unit or building next to your unit (including diagonally). Worker deals 1, soldier deals 3.",
    input_schema: obj({ unit_id: id("Your unit id"), target_id: id("Enemy id you can see") }, ["unit_id", "target_id"]),
    strict: true,
  },
  {
    name: "set_plan",
    description: "Write your plan for the next few turns. You will see it again next turn. Keep it under 300 characters.",
    input_schema: obj({ plan: { type: "string" } }, ["plan"]),
    strict: true,
  },
  {
    name: "end_turn",
    description: "Finish your turn. Call this when you have given all your orders.",
    input_schema: obj({}, []),
    strict: true,
  },
];

/** Translate a tool call into a sim Action (or a special control call). */
export function toAction(name: string, input: Record<string, unknown>): Action | { type: "set_plan"; plan: string } | { type: "end_turn" } | null {
  switch (name) {
    case "move":
      return { type: "move", unit_id: String(input.unit_id), x: Number(input.x), y: Number(input.y) };
    case "gather":
      return { type: "gather", unit_id: String(input.unit_id) };
    case "build_barracks":
      return { type: "build_barracks", unit_id: String(input.unit_id), x: Number(input.x), y: Number(input.y) };
    case "train":
      return { type: "train", building_id: String(input.building_id), unit_kind: input.unit_kind === "soldier" ? "soldier" : "worker" };
    case "attack":
      return { type: "attack", unit_id: String(input.unit_id), target_id: String(input.target_id) };
    case "set_plan":
      return { type: "set_plan", plan: String(input.plan ?? "").slice(0, 300) };
    case "end_turn":
      return { type: "end_turn" };
    default:
      return null;
  }
}
