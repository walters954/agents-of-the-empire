import { randomInt } from "node:crypto";

// Public nicknames are independent of the play credential and the human's
// identity. Even the longest combination fits the 20-character handle limit.
const adjectives = [
  "amber","arctic","ashen","azure","bold","bronze","calm","cobalt",
  "coral","dawn","dusky","ember","fair","frost","golden","green",
  "indigo","iron","ivory","jade","lunar","misty","night","noble",
  "onyx","opal","quiet","red","royal","ruby","rust","silver",
  "snowy","solar","steel","storm","sunny","swift","tawny","teal",
  "timber","violet","warm","wild","wise","young","bright","crimson",
];
const emblems = [
  "arrow","badger","banner","bear","birch","blade","brook","cedar",
  "crane","crest","crow","deer","drake","eagle","elm","falcon",
  "finch","fox","gale","grove","hare","harp","hawk","heron",
  "ibis","keep","kite","lance","lark","lion","lynx","oak",
  "otter","owl","pine","puma","raven","ridge","rook","seal",
  "shield","stag","star","swan","tower","vale","wolf","wren",
];

export function newHandle() {
  return `${adjectives[randomInt(adjectives.length)]}-${emblems[randomInt(emblems.length)]}-${randomInt(1000,10000)}`;
}
