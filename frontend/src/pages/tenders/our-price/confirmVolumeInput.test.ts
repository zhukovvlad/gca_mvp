// @vitest-environment node
import { describe, expect, it } from "vitest";

import { manualVolume } from "./confirmVolumeInput";

const NBSP = String.fromCharCode(160);

describe("своё число объёма", () => {
  it.each([
    ["1 300,5", "1300.5"],
    [`1${NBSP}300,5`, "1300.5"],
    [" 3244.08 ", "3244.08"],
    ["0,000001", "0.000001"],
    ["1000000000000", "1000000000000"],
  ])("«%s» → %s", (text, value) => {
    expect(manualVolume(text)).toBe(value);
  });

  it.each(["", " ", "0", "0,000000", "-5", "+5", "abc", "1e3", "1,2,3", "1.", ",5", "1,2345678", "1000000000001"])(
    "«%s» не отправляется",
    (text) => {
      expect(manualVolume(text)).toBeNull();
    }
  );
});
