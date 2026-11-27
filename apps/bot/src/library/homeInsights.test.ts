import { describe, expect, it } from "vitest";

import { displayArtistName } from "./homeInsights";

describe("displayArtistName", () => {
  it("drops YouTube channel suffixes", () => {
    expect(displayArtistName("Neon Harbor - Topic")).toBe("Neon Harbor");
    expect(displayArtistName("NeonHarborVEVO")).toBe("NeonHarbor");
    expect(displayArtistName("Mira Sol")).toBe("Mira Sol");
  });
});
