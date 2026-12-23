import { describe, expect, it } from "vitest";
import { commissionFormState } from "./form-state.js";

describe("komisyon karar formu", () => {
  it("düzeltme beklerken iptali seçer ve eski belge bağını kaldırırken notu korur", () => {
    expect(commissionFormState("DUZELTME_ISTENDI","revision",
      [{ documentVersionId:"old",ruleId:"EK1-01",note:"Gerekçe" }],["new"]))
      .toEqual({ kind:"cancel",items:[{ note:"Gerekçe" }] });
  });
  it("güncel maddeyi korur", () => {
    const item = { documentVersionId:"new",note:"Not" };
    expect(commissionFormState("KOMISYON_INCELEMESINDE","revision",[item],["new"]))
      .toEqual({ kind:"revision",items:[item] });
  });
});
