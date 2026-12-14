import { expect, it } from "vitest";
import { layoutCascade, layoutPath } from "./layout";

it("lays out siblings in separate lanes and joins both parents", () => {
  const { parents, positions } = layoutCascade([{hop:1}, {hop:2}, {hop:3,predecessors:[1]}, {hop:4,predecessors:[2,3]}]);
  expect(parents).toEqual([[],[1],[1],[2,3]]);
  expect(positions[1]?.x).toBe(positions[2]?.x);
  expect(positions[1]?.y).not.toBe(positions[2]?.y);
  expect(layoutCascade([{hop:1},{hop:2}]).positions).toEqual(layoutPath(2));
});
