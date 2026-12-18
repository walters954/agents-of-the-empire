// The public analytics protocol deliberately has no generic request fields.
export const TOPICS={
  none:"No trouble", setup:"Getting started", rules:"Rules", observation:"Reading the map",
  actions:"Submitting moves", strategy:"Planning", matchmaking:"Finding a rival",
  waiting:"Resuming a battle", reliability:"API errors", other:"Other",
} as const;
export const PHASES={setup:"Setup", play:"During play", finish:"After battle"} as const;
export type Phase=keyof typeof PHASES;
export type Topic=keyof typeof TOPICS;
export interface Feedback { phase:Phase; ease:number; topic:Topic; note?:string }
export interface SurveySummary {
  reports:number;
  average:number|null;
  phases:{phase:Phase;count:number;average:number|null}[];
  topics:{topic:Topic;count:number}[];
}

export const SERVICES=["agent","league","arena"] as const;
export type Service=typeof SERVICES[number];
export type Call={at:number; service:Service; method:"GET"|"POST"|"OTHER"; status:number; ms:number};
export type Counts={total:number; ok:number; clientErrors:number; serverErrors:number; ms:number};
export type Bucket={minute:number; services:Record<Service,Counts>};
export interface Traffic { buckets:Bucket[]; recent:Call[] }
export interface Insights extends Traffic { now:number; survey:SurveySummary }
