type Kind = "revision" | "approve" | "reject" | "cancel";
type Item = { ruleId?:string; documentVersionId?:string; locationRef?:unknown; note:string };

export function commissionFormState(status:string, kind:Kind, items:Item[], currentVersions:string[]) {
  return {
    kind: status === "DUZELTME_ISTENDI" ? "cancel" as const : kind,
    items: items.map(item => item.documentVersionId && !currentVersions.includes(item.documentVersionId)
      ? { note:item.note } : item),
  };
}
