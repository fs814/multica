// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { RAIL_SPACES } from "../paths/spaces";
import { resolveRailOrder, useRailOrderStore } from "./rail-order-store";

const extraSpaces = RAIL_SPACES.slice(RAIL_SPACES.indexOf("clis"));

describe("resolveRailOrder", () => {
  it("uses the default order until the user reorders", () => {
    expect(resolveRailOrder(null)).toEqual(RAIL_SPACES);
  });

  it("inserts Docs into a saved layout from before Docs existed", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "team", "autopilots"]),
    ).toEqual(["chat", "work", "docs", "team", "autopilots", ...extraSpaces]);
  });

  it("adds Servers after Tools in an existing custom layout", () => {
    const saved = ["web", "tools", ...RAIL_SPACES.filter(id => !["web", "tools", "servers"].includes(id))];
    expect(resolveRailOrder(saved)).toEqual(["web", "tools", "servers", ...saved.slice(2)]);
  });

  it("keeps a saved order", () => {
    const saved = ["chat", "work", "docs", "team", "autopilots", ...extraSpaces];
    expect(resolveRailOrder(saved)).toEqual(saved);
  });

  it("drops unknown and repeated ids", () => {
    expect(
      resolveRailOrder([
        "chat",
        "settings",
        3,
        "chat",
        "work",
        "docs",
        "team",
        "autopilots",
      ]),
    ).toEqual(["chat", "work", "docs", "team", "autopilots", ...extraSpaces]);
  });

  it("drops the retired Inbox space from an order saved before it moved into Work", () => {
    expect(
      resolveRailOrder(["chat", "inbox", "work", "docs", "team", "autopilots"]),
    ).toEqual(["chat", "work", "docs", "team", "autopilots", ...extraSpaces]);
  });

  it("puts a space missing from the saved order after its default neighbour", () => {
    expect(resolveRailOrder(["chat", "autopilots", "work"])).toEqual([
      "chat",
      "autopilots",
      ...extraSpaces,
      "work",
      "docs",
      "team",
    ]);
    expect(resolveRailOrder(["chat", "team", "autopilots"])).toEqual([
      "work",
      "docs",
      "chat",
      "team",
      "autopilots",
      ...extraSpaces,
    ]);
  });
});

describe("useRailOrderStore", () => {
  beforeEach(() => {
    useRailOrderStore.setState({ order: null });
  });

  it("saves a custom order", () => {
    const order = ["chat", "work", "docs", "team", "autopilots", ...extraSpaces] as const;
    useRailOrderStore.getState().setOrder(order);
    expect(useRailOrderStore.getState().order).toEqual(order);
  });

  it("forgets the order once it is back to the default", () => {
    useRailOrderStore
      .getState()
      .setOrder(["team", "work", "docs", "chat", "autopilots"]);
    useRailOrderStore.getState().setOrder(RAIL_SPACES);
    expect(useRailOrderStore.getState().order).toBeNull();
  });
});
