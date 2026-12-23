import { describe, expect, it } from "vitest";
import { markerExpansion } from "./marker-hit-area.js";

describe("işaret dokunma alanı", () => {
  it("yakın satırlarda komşunun sınırına ulaşmadan genişler", () => {
    const box = { left:0,right:100,top:0,bottom:8 };
    expect(markerExpansion(box,[{left:0,right:100,top:20,bottom:28}])).toEqual({x:0,y:6});
  });
  it("uzak işaretlerde 44 piksele genişler", () => {
    expect(markerExpansion({left:0,right:10,top:0,bottom:10},[])).toEqual({x:17,y:17});
  });
});
