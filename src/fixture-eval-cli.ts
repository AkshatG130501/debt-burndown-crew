import { evaluate } from "./evaluation.js";
import { realisticEvaluation } from "./realistic-evaluation.js";
const realistic = realisticEvaluation();
const cases = [...evaluate(), ...realistic.results];
console.log(
  JSON.stringify(
    {
      cases,
      realistic,
      passed: cases.filter((c) => c.passed).length,
      total: cases.length,
      modelCalls: 0,
    },
    null,
    2,
  ),
);
if (cases.some((c) => !c.passed)) process.exitCode = 1;
