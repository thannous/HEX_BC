import { inspect } from "node:util";
import { describe, expect, it } from "vitest";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { ApiKeySecret, maskAnswerString, maskAnswerValue } from "@/lib/ai/access/api-key-secret";

// Which key each field takes. Failure modes:
// - a Claude key pasted in the OpenAI field and sent to OpenAI, or the reverse;
// - an administration key, which rules a whole organization, saved as an ordinary one;
// - an answer that repeats a key shown or stored with it. (The OpenAI key's other rules: secret-store.test.ts.)

const BODY = "Ab3_".repeat(12);
const OPENAI = `sk-proj-${BODY}7K2F`;
const CLAUDE = `sk-ant-api03-${BODY}9Q4z`;
const ADMIN = `sk-ant-admin01-${BODY}1x2y`;

function refusal(effect: () => unknown) {
  try {
    effect();
  } catch (error) {
    if (error instanceof ApiKeyError) return error;
  }
  throw new Error("Expected an ApiKeyError.");
}

describe("the key of each field", () => {
  it("takes a Claude key, trimmed, and shows only its last four characters", () => {
    const secret = ApiKeySecret.parseClaude(`  ${CLAUDE}\n`);
    expect(secret.suffix).toBe("9Q4z");
    expect(secret.reveal("claude-request")).toBe(CLAUDE);
    expect([String(secret), JSON.stringify({ secret }), inspect({ secret })].join()).not.toContain(BODY);
  });

  it("refuses an administration key, an OpenAI key and anything else in the Claude field", () => {
    for (const bad of [ADMIN, OPENAI, "sk-ant-", "", `${CLAUDE} -A`, `${CLAUDE}\n-U`, 42]) {
      expect(refusal(() => ApiKeySecret.parseClaude(bad))).toMatchObject({ code: "AI_KEY_FORMAT", provider: "claude", message:
        "Cette valeur ne ressemble pas à une clé API Claude : une clé commence par « sk-ant- ». Une clé d’administration ne convient pas." });
    }
  });

  it("refuses a Claude key in the OpenAI field, with OpenAI's own sentence", () => {
    for (const bad of [CLAUDE, ADMIN]) {
      expect(refusal(() => ApiKeySecret.parseOpenAi(bad))).toMatchObject({ code: "AI_KEY_FORMAT", provider: "openai",
        message: expect.stringContaining("clé API OpenAI") });
    }
    expect(ApiKeySecret.parseOpenAi(OPENAI).suffix).toBe("7K2F");
  });

  it("reads a stored key back for its own provider only", () => {
    expect(ApiKeySecret.fromStore(OPENAI)?.suffix).toBe("7K2F");
    expect(ApiKeySecret.fromStore(CLAUDE, "claude")?.suffix).toBe("9Q4z");
    expect([ApiKeySecret.fromStore(CLAUDE), ApiKeySecret.fromStore(OPENAI, "claude")]).toEqual([null, null]);
  });
});

it("masks this key and any key-shaped value of an answer, in its names too, and leaves the words of a plan", () => {
  const secret = ApiKeySecret.parseClaude(CLAUDE);
  expect(maskAnswerString(`clé ${CLAUDE} puis ${OPENAI}, risk-assessment et sk-court`, secret))
    .toBe("clé [clé masquée] puis [clé masquée], risk-assessment et sk-court");
  expect(maskAnswerValue({ [CLAUDE]: [{ note: `x${CLAUDE}` }, 3, null] }, secret)).toEqual({ "[clé masquée]": [{ note: "x[clé masquée]" }, 3, null] });
});
