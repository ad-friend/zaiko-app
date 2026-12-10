import type { NormalizedListingCondition } from "./amazon-condition-match";

export function conditionTypeOrFilter(norm: NormalizedListingCondition): string {
  if (norm === "new") {
    return ["condition_type.ilike.new%", "condition_type.eq.新品"].join(",");
  }
  return ["condition_type.ilike.used%", "condition_type.eq.中古"].join(",");
}

