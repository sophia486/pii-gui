import { describe, expect, it } from "vitest";

import {
  applyCustomRules,
  createMatchSelection,
  createInputTextSegments,
  createRedactedTextSegments,
  createRestoredTextSegments,
  deterministicIndexId,
  findDuplicateCustomRule,
  formatRedactedText,
  mergePiiMatches,
  removeCustomRule,
  replacementLabel,
  restorePiiText,
  updateCustomRule,
  type PiiCustomRule,
  type PiiMatch,
} from "./redaction-policy";

const matches: PiiMatch[] = [
  {
    id: "email-7-0",
    kind: "Email",
    value: "a@example.com",
    start: 7,
    end: 20,
  },
  {
    id: "phone-26-0",
    kind: "Phone",
    value: "123-456-7890",
    start: 26,
    end: 38,
  },
];

describe("redaction policy", () => {
  it("formats selected matches with numeric indexes by text position", () => {
    const output = formatRedactedText({
      input: "Email: a@example.com Tel: 123-456-7890",
      matches,
      selection: createMatchSelection(matches),
      indexFormat: "number",
    });

    expect(output).toBe("Email: [EMAIL:1] Tel: [PHONE:2]");
  });

  it("formats selected matches with deterministic alphanumeric ids", () => {
    expect(replacementLabel("Email", 1, "id")).toBe(
      `[EMAIL:${deterministicIndexId(1)}]`,
    );
    expect(deterministicIndexId(1)).toMatch(/^[a-z0-9]{6}$/);
  });

  it("excludes deselected matches from redaction output", () => {
    const output = formatRedactedText({
      input: "Email: a@example.com Tel: 123-456-7890",
      matches,
      selection: { "email-7-0": true, "phone-26-0": false },
      indexFormat: "none",
    });

    expect(output).toBe("Email: [EMAIL] Tel: 123-456-7890");
  });

  it("restores indexed PII labels from filtered text", () => {
    const output = restorePiiText({
      input: "Email: [EMAIL:1] Tel: [PHONE:2]",
      matches,
      selection: createMatchSelection(matches),
      indexFormat: "number",
    });

    expect(output).toBe("Email: a@example.com Tel: 123-456-7890");
  });

  it("restores repeated unindexed labels in text order", () => {
    const emailMatches: PiiMatch[] = [
      matches[0],
      {
        id: "email-40-0",
        kind: "Email",
        value: "b@example.com",
        start: 40,
        end: 53,
      },
    ];

    const output = restorePiiText({
      input: "Send [EMAIL], then copy [EMAIL].",
      matches: emailMatches,
      selection: createMatchSelection(emailMatches),
      indexFormat: "none",
    });

    expect(output).toBe("Send a@example.com, then copy b@example.com.");
  });

  it("restores replacement values literally", () => {
    const output = restorePiiText({
      input: "Secret: [SECRET]",
      matches: [
        {
          id: "secret-8-0",
          kind: "Secret",
          value: "sk_$&value",
          start: 8,
          end: 17,
        },
      ],
      selection: { "secret-8-0": true },
      indexFormat: "none",
    });

    expect(output).toBe("Secret: sk_$&value");
  });

  it("does not consume a later token embedded in a restored value", () => {
    const tokenMatches: PiiMatch[] = [
      {
        id: "secret-0",
        kind: "Secret",
        value: "[SECRET:2]",
        start: 0,
        end: 10,
      },
      {
        id: "secret-1",
        kind: "Secret",
        value: "actual-secret",
        start: 10,
        end: 20,
      },
    ];
    const input = "[SECRET:1][SECRET:2]";
    const output = restorePiiText({
      input,
      matches: tokenMatches,
      selection: createMatchSelection(tokenMatches),
      indexFormat: "number",
    });

    expect(output).toBe("[SECRET:2]actual-secret");
  });

  it("adds exact and regex custom rule matches", () => {
    const customMatches = applyCustomRules("Code ABC-123 and secret-token", [
      {
        id: "rule-1",
        name: "Token",
        mode: "exact",
        pattern: "secret-token",
      },
      {
        id: "rule-2",
        name: "Code",
        mode: "regex",
        pattern: "ABC-\\d+",
      },
    ]);

    expect(customMatches.map((match) => match.value)).toEqual([
      "ABC-123",
      "secret-token",
    ]);
  });

  it("finds overlapping exact custom rule occurrences", () => {
    const rule: PiiCustomRule = {
      id: "overlap",
      name: "Token",
      mode: "exact",
      pattern: "aba",
    };
    const matches = applyCustomRules("ababa", [rule]);

    expect(matches.map((match) => [match.start, match.end])).toEqual([
      [0, 3],
      [2, 5],
    ]);
    expect(
      formatRedactedText({
        input: "ababa",
        matches,
        selection: createMatchSelection(matches),
        indexFormat: "none",
      }),
    ).toBe("[TOKEN]");
  });

  it("preserves overlapping matches for highlight rendering", () => {
    expect(
      mergePiiMatches([
        { ...matches[0], id: "overlap", start: 9, end: 20 },
        matches[0],
      ]),
    ).toHaveLength(2);
  });

  it("groups overlapping input segments with every active match", () => {
    const segments = createInputTextSegments("Token ABC-123", [
      {
        id: "token-6-0",
        kind: "Token",
        value: "ABC-123",
        start: 6,
        end: 13,
      },
      {
        id: "code-6-0",
        kind: "Code",
        value: "ABC",
        start: 6,
        end: 9,
      },
    ]);

    expect(
      segments.find((segment) => segment.text === "ABC")?.matches,
    ).toHaveLength(2);
  });

  it("creates highlighted replacement segments for output text", () => {
    const segments = createRedactedTextSegments({
      input: "Email: a@example.com Tel: 123-456-7890",
      matches,
      selection: createMatchSelection(matches),
      indexFormat: "none",
    });

    expect(segments.map((segment) => segment.text).join("")).toBe(
      "Email: [EMAIL] Tel: [PHONE]",
    );
    expect(
      segments.filter((segment) => segment.matches.length > 0),
    ).toHaveLength(2);
  });

  it("segments restore input around replacement tokens", () => {
    const segments = createRestoredTextSegments({
      input: "Email: [EMAIL:1] Tel: [PHONE:2]",
      matches,
      selection: createMatchSelection(matches),
      indexFormat: "number",
      emit: "tokens",
    });

    expect(segments.map((segment) => segment.text).join("")).toBe(
      "Email: [EMAIL:1] Tel: [PHONE:2]",
    );
    expect(
      segments
        .filter((segment) => segment.matches.length > 0)
        .map((segment) => segment.text),
    ).toEqual(["[EMAIL:1]", "[PHONE:2]"]);
  });

  it("segments restored output to mirror restorePiiText", () => {
    const input = "Email: [EMAIL:1] Tel: [PHONE:2]";
    const selection = createMatchSelection(matches);
    const segments = createRestoredTextSegments({
      input,
      matches,
      selection,
      indexFormat: "number",
      emit: "values",
    });

    expect(segments.map((segment) => segment.text).join("")).toBe(
      restorePiiText({ input, matches, selection, indexFormat: "number" }),
    );
    expect(
      segments
        .filter((segment) => segment.matches.length > 0)
        .map((segment) => segment.text),
    ).toEqual(["a@example.com", "123-456-7890"]);
  });

  it("maps repeated identical tokens to matches in order", () => {
    const input = "First [EMAIL] then [EMAIL]";
    const emails: PiiMatch[] = [
      { id: "e-0", kind: "Email", value: "a@example.com", start: 0, end: 13 },
      { id: "e-1", kind: "Email", value: "b@example.com", start: 20, end: 33 },
    ];
    const selection = createMatchSelection(emails);
    const segments = createRestoredTextSegments({
      input,
      matches: emails,
      selection,
      indexFormat: "none",
      emit: "values",
    });

    expect(segments.map((segment) => segment.text).join("")).toBe(
      restorePiiText({
        input,
        matches: emails,
        selection,
        indexFormat: "none",
      }),
    );
    expect(
      segments
        .filter((segment) => segment.matches.length > 0)
        .map((segment) => segment.text),
    ).toEqual(["a@example.com", "b@example.com"]);
  });

  it("skips deselected and missing tokens when segmenting restore text", () => {
    const segments = createRestoredTextSegments({
      input: "Email: a@example.com Tel: [PHONE:1]",
      matches,
      selection: { "email-7-0": false },
      indexFormat: "number",
      emit: "tokens",
    });

    expect(segments.map((segment) => segment.text).join("")).toBe(
      "Email: a@example.com Tel: [PHONE:1]",
    );
    expect(
      segments.filter((segment) => segment.matches.length > 0),
    ).toHaveLength(1);
  });
});

describe("custom rule editing", () => {
  const rules: PiiCustomRule[] = [
    { id: "rule-1", name: "Token", mode: "exact", pattern: "secret-token" },
    { id: "rule-2", name: "Code", mode: "regex", pattern: "ABC-\\d+" },
  ];

  it("updates name, mode and pattern of the matching rule, keeping its id", () => {
    const next = updateCustomRule(rules, "rule-1", {
      name: "Renamed",
      mode: "regex",
      pattern: "token-\\d+",
    });

    expect(next).toEqual([
      { id: "rule-1", name: "Renamed", mode: "regex", pattern: "token-\\d+" },
      { id: "rule-2", name: "Code", mode: "regex", pattern: "ABC-\\d+" },
    ]);
    expect(next[0].id).toBe("rule-1");
  });

  it("leaves other rules untouched and returns a new array", () => {
    const next = updateCustomRule(rules, "rule-2", { name: "Code v2" });

    expect(next).not.toBe(rules);
    expect(next[0]).toBe(rules[0]);
    expect(next[1]).toEqual({ ...rules[1], name: "Code v2" });
  });

  it("returns the same collection when the rule id is unknown", () => {
    expect(updateCustomRule(rules, "missing", { name: "X" })).toBe(rules);
  });

  it("removes the rule with the given id, keeping the others in order", () => {
    expect(removeCustomRule(rules, "rule-1")).toEqual([rules[1]]);
  });

  it("returns the same collection when removing an unknown id", () => {
    expect(removeCustomRule(rules, "missing")).toBe(rules);
  });
});

describe("duplicate custom rules", () => {
  const rules: PiiCustomRule[] = [
    { id: "rule-1", name: "Token", mode: "exact", pattern: "secret-token" },
    { id: "rule-2", name: "Code", mode: "regex", pattern: "ABC-\\d+" },
  ];

  it("finds a rule that would match the same text", () => {
    expect(
      findDuplicateCustomRule(rules, {
        mode: "exact",
        pattern: "secret-token",
      }),
    ).toEqual(rules[0]);
    expect(
      findDuplicateCustomRule(rules, { mode: "regex", pattern: "ABC-\\d+" }),
    ).toEqual(rules[1]);
  });

  it("ignores surrounding whitespace in the pattern", () => {
    expect(
      findDuplicateCustomRule(rules, {
        mode: "exact",
        pattern: "  secret-token ",
      }),
    ).toEqual(rules[0]);
  });

  it("does not report the rule being edited as its own duplicate", () => {
    expect(
      findDuplicateCustomRule(
        rules,
        { mode: "exact", pattern: "secret-token" },
        "rule-1",
      ),
    ).toBeNull();
  });

  it("treats the same pattern in another mode as a different rule", () => {
    expect(
      findDuplicateCustomRule(rules, {
        mode: "regex",
        pattern: "secret-token",
      }),
    ).toBeNull();
  });

  it("reports nothing for a new pattern or an empty one", () => {
    expect(
      findDuplicateCustomRule(rules, { mode: "exact", pattern: "invoice-id" }),
    ).toBeNull();
    expect(
      findDuplicateCustomRule(rules, { mode: "exact", pattern: "   " }),
    ).toBeNull();
  });
});

describe("overlapping PII matches", () => {
  it("redacts and restores the full span of overlapping account-number matches", () => {
    const accountNumber = "1234567890123456";
    const input = `Account number: ${accountNumber}`;
    const start = input.indexOf(accountNumber);
    const accountMatches: PiiMatch[] = [
      {
        id: "account-number-prefix",
        kind: "AccountNumber",
        value: accountNumber.slice(0, 10),
        start,
        end: start + 10,
      },
      {
        id: "account-number-full",
        kind: "AccountNumber",
        value: accountNumber,
        start,
        end: start + accountNumber.length,
      },
    ];
    const selection = createMatchSelection(accountMatches);
    const redacted = formatRedactedText({
      input,
      matches: accountMatches,
      selection,
      indexFormat: "number",
    });

    expect(redacted).toBe("Account number: [ACCOUNTNUMBER:1]");
    expect(
      restorePiiText({
        input: redacted,
        matches: accountMatches,
        selection,
        indexFormat: "number",
      }),
    ).toBe(input);
  });
});

describe("partially overlapping selected matches", () => {
  const input = "Secret: abcdefghi, next: xyz";
  const overlaps: PiiMatch[] = [
    { id: "first", kind: "Secret", value: "abcd", start: 8, end: 12 },
    { id: "second", kind: "Other", value: "defg", start: 11, end: 15 },
    { id: "third", kind: "Other", value: "ghi", start: 14, end: 17 },
    { id: "next", kind: "Secret", value: "xyz", start: 25, end: 28 },
  ];

  for (const indexFormat of ["none", "number", "id"] as const) {
    it(`redacts the full overlapping chain and restores it (${indexFormat})`, () => {
      const selection = createMatchSelection(overlaps);
      const redacted = formatRedactedText({
        input,
        matches: overlaps,
        selection,
        indexFormat,
      });
      expect(redacted).toBe(
        `Secret: ${replacementLabel("Secret", 1, indexFormat)}, next: ${replacementLabel("Secret", 4, indexFormat)}`,
      );
      expect(
        restorePiiText({
          input: redacted,
          matches: overlaps,
          selection,
          indexFormat,
        }),
      ).toBe(input);
      const segments = createRedactedTextSegments({
        input,
        matches: overlaps,
        selection,
        indexFormat,
      });
      expect(
        segments
          .find((segment) => segment.matches.length > 1)
          ?.matches.map((match) => match.id),
      ).toEqual(["first", "second", "third"]);
    });
  }

  it("excludes deselected overlaps and leaves the unselected suffix intact", () => {
    const selection = { first: true, second: false, third: false, next: false };
    const redacted = formatRedactedText({
      input,
      matches: overlaps,
      selection,
      indexFormat: "number",
    });
    expect(redacted).toBe("Secret: [SECRET:1]efghi, next: xyz");
    expect(
      restorePiiText({
        input: redacted,
        matches: overlaps,
        selection,
        indexFormat: "number",
      }),
    ).toBe(input);
  });

  it("keeps adjacent matches separate and groups contained matches", () => {
    const adjacent: PiiMatch[] = [
      { id: "one", kind: "Secret", value: "abcd", start: 0, end: 4 },
      { id: "inside", kind: "Other", value: "bc", start: 1, end: 3 },
      { id: "two", kind: "Secret", value: "ef", start: 4, end: 6 },
    ];
    const selection = createMatchSelection(adjacent);
    const redacted = formatRedactedText({
      input: "abcdef",
      matches: adjacent,
      selection,
      indexFormat: "number",
    });
    expect(redacted).toBe("[SECRET:1][SECRET:3]");
    expect(
      restorePiiText({
        input: redacted,
        matches: adjacent,
        selection,
        indexFormat: "number",
      }),
    ).toBe("abcdef");
  });

  it("uses UTF-16 positions to restore overlapping Unicode spans", () => {
    const unicode: PiiMatch[] = [
      { id: "one", kind: "Secret", value: "😀가", start: 0, end: 3 },
      { id: "two", kind: "Secret", value: "가나다", start: 2, end: 5 },
    ];
    const selection = createMatchSelection(unicode);
    const redacted = formatRedactedText({
      input: "😀가나다",
      matches: unicode,
      selection,
      indexFormat: "none",
    });
    expect(redacted).toBe("[SECRET]");
    expect(
      restorePiiText({
        input: redacted,
        matches: unicode,
        selection,
        indexFormat: "none",
      }),
    ).toBe("😀가나다");
  });
});
