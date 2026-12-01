import { describe, expect, it } from "vitest";
import { correctText } from "./captions.ts";

describe("corrections", () => {
  it("corrects misheard words, keeping case-free matches, punctuation and line breaks", () => {
    expect(correctText("Farret's video, farret.\nCafé", { "farret's": "Ferret's", farret: "Ferret", café: "Cafe" })).toBe("Ferret's video, Ferret.\nCafe");
  });
});
