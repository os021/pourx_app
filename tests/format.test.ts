import { expect, test } from "vitest";
import { formatFlow, formatPercent, formatTime, formatWeight } from "../src/lib/format";

test("ui_1_format", () => {
  expect(formatWeight(null)).toBe("–");
  expect(formatWeight(0)).toBe("0.0");
  expect(formatWeight(248.6)).toBe("248.6");
  expect(formatWeight(-130.7)).toBe("−130.7");
  expect(formatTime(0)).toBe("0:00");
  expect(formatTime(161_400)).toBe("2:41");
  expect(formatTime(3_725_000)).toBe("62:05");
  expect(formatFlow(null)).toBe("–");
  expect(formatFlow(3.24)).toBe("3.2");
  expect(formatFlow(-0.04)).toBe("0.0");
  expect(formatPercent(null)).toBe("–");
  expect(formatPercent(1.04)).toBe("104 %");
});
