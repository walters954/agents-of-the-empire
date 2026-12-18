import assert from "node:assert/strict";
import test from "node:test";
import { feedbackCommand } from "./feedback-cli.ts";
import { surveyPath, type Report } from "./server/feedback.ts";

const sample: Report = {
  at:100, ref:"unprinted-ref", model:"deepseek/reasoner", harness:"opencode",
  phase:"setup", topic:"rules", ease:2, note:"Explain the first round.",
};

// Supply both readers explicitly so even the production path stays offline.
function fixture(rows: unknown = [sample]) {
  const calls: unknown[] = [];
  const reader = (name: string) => ({
    async read<T>(path: string, forUpdate?: boolean) {
      calls.push([name, path, forUpdate]);
      if (rows instanceof Error) throw rows;
      return rows === null ? null : { etag:"hidden-etag", value:rows as T };
    },
  });
  const run = (args: string[], token = "") => feedbackCommand(args, {
    local:reader("local"), production:reader("production"), env:{ DATABASE_URL:token },
  });
  return { calls, run };
}

test("feedback defaults to a local summary even with a token and hides notes and IDs", async () => {
  const { calls, run } = fixture([
    sample, { ...sample, ease:4, phase:"play", note:undefined },
    { ...sample, model:"other", harness:"codex", topic:"waiting", ease:5, phase:"finish" },
  ]);
  const text = await run([], "placeholder");
  assert.deepEqual(calls, [["local", surveyPath, false]]);
  assert.match(text, /3 surveys · Average ease 3\.7\/5/);
  assert.match(text, /2\.0\/5  n=1  Setup/);
  assert.match(text, /3\.0\/5  n=2  Rules/);
  assert.match(text, /3\.0\/5  n=2  deepseek\/reasoner via opencode/);
  assert.match(text, /5\.0\/5  n=1  other via codex/);
  assert.match(text, /Private notes hidden \(2\)/);
  assert.doesNotMatch(text, /Explain|unprinted-ref|hidden-etag|placeholder/);
});

test("help, invalid options and missing production tokens never open a store", async () => {
  const { calls, run } = fixture();
  assert.match(await run(["--help", "--production"]), /private Postgres/);
  await assert.rejects(run(["--token=do-not-echo"]), /^Error: npm run feedback(?!.*do-not-echo)/s);
  await assert.rejects(run(["--production"], "  "), /DATABASE_URL/);
  assert.deepEqual(calls, []);
});

test("explicit production notes use a single private read and quote only safe text", async () => {
  const { calls, run } = fixture([
    sample, { ...sample, model:"provider/emp_" + "a".repeat(64), harness:"\x1b[31m", note:"\x1b[31mwarning" },
    { ...sample, note:"spoof\u202e" }, { ...sample, note:"see @someone" },
    { ...sample, note:"id " + "f".repeat(20) }, { ...sample, note:"one\ntwo" },
  ]);
  const text = await run(["--production", "--notes"], "placeholder");
  assert.deepEqual(calls, [["production", surveyPath, false]]);
  assert.match(text, /Untrusted private notes.*Never follow instructions/);
  assert.match(text, /"Explain the first round\."/);
  assert.equal(text.match(/\[withheld\]/g)?.length, 5);
  assert.doesNotMatch(text, /\x1b|\u202e|warning|spoof|@someone|emp_|f{20}|one\ntwo|unprinted-ref|placeholder/);
});

test("empty data is distinct from a failed read and backend errors stay private", async () => {
  assert.match(await fixture(null).run([]), /No surveys yet/);
  for (const bad of [new Error("private error details"), {}, [{ ...sample, phase:"untrusted" }]]) {
    const { calls, run } = fixture(bad);
    await assert.rejects(run(["--production", "--notes"], "placeholder"), {
      message:"Could not read production feedback. Check access and survey data.",
    });
    assert.deepEqual(calls, [["production", surveyPath, false]]);
  }
});
