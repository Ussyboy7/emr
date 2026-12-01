/**
 * Helpers for the Substitute Medication picker.
 *
 * The picker receives the generic catalogue with dispensary stock annotated by
 * the API. These helpers keep the list honest: collapse duplicate catalogue
 * entries, block dose-form changes that would corrupt the line quantity/unit,
 * and flag therapeutic-class changes for the pharmacist.
 */

export interface GenericLike {
  name?: string | null;
  strength?: string | null;
  dosage_form?: string | null;
  route?: string | null;
  active_ingredient?: string | null;
  category?: string | null;
  available_stock?: number | string | null;
}

export function normalizeLabel(value?: string | null): string {
  return (value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Key that treats "Amoxicillin + clavulanic Acid" and
 * "Amoxicillin/Clavulanic Acid" as the same presentation.
 */
export function genericDedupeKey(generic: GenericLike): string {
  return [
    normalizeLabel(generic.name),
    normalizeLabel(generic.strength),
    normalizeLabel(generic.dosage_form),
    normalizeLabel(generic.route),
  ].join("|");
}

/** Keep one row per presentation, preferring the one that has stock. */
export function dedupeGenerics<T extends GenericLike>(items: T[]): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const key = genericDedupeKey(item);
    const existing = best.get(key);
    if (
      !existing ||
      Number(item.available_stock ?? 0) > Number(existing.available_stock ?? 0)
    ) {
      best.set(key, item);
    }
  }
  return Array.from(best.values());
}

export function hasDispensableStock(generic: GenericLike): boolean {
  return Number(generic.available_stock ?? 0) > 0;
}

export type DosageFamily =
  | "injection"
  | "inhalation"
  | "ophthalmic"
  | "otic"
  | "nasal"
  | "rectal"
  | "topical"
  | "liquid_oral"
  | "powder_oral"
  | "solid_oral"
  | null;

const FAMILY_KEYWORDS: Array<[Exclude<DosageFamily, null>, string[]]> = [
  ["injection", ["injection", "injectable", "vial", "ampoule", "ampule", "infusion", " iv"]],
  ["inhalation", ["inhaler", "inhalation", "nebul", "aerosol"]],
  ["ophthalmic", ["eye drop", "ophthalmic", "eye ointment"]],
  ["otic", ["ear drop", "otic"]],
  ["nasal", ["nasal spray", "nasal drop", "nasal"]],
  ["rectal", ["suppositor", "enema"]],
  ["topical", ["cream", "ointment", "gel", "lotion", "patch", "paste"]],
  ["liquid_oral", ["syrup", "suspension", "solution", "elixir", "emulsion", "drops", "ml", "millilit"]],
  ["powder_oral", ["sachet", "powder", "granule"]],
  ["solid_oral", ["tablet", "capsule", "caplet", "lozenge", "pill"]],
];

export function dosageFamily(...values: Array<string | null | undefined>): DosageFamily {
  const text = ` ${values
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ")
    .toLowerCase()} `;
  if (!text.trim()) return null;
  for (const [family, keywords] of FAMILY_KEYWORDS) {
    if (keywords.some((keyword) => text.includes(keyword))) return family;
  }
  return null;
}

/** Mirrors the server-side guard in pharmacy/substitution_rules.py. */
export function getSubstitutionFormConflict(
  prescribedUnit?: string | null,
  prescribedForm?: string | null,
  replacementUnit?: string | null,
  replacementForm?: string | null,
): string | null {
  const prescribedFamily = dosageFamily(prescribedForm, prescribedUnit);
  const replacementFamily = dosageFamily(replacementForm, replacementUnit);
  if (!prescribedFamily || !replacementFamily) return null;
  if (prescribedFamily === replacementFamily) return null;
  const prescribed = (prescribedForm || prescribedUnit || "current form").trim();
  const replacement = (replacementForm || replacementUnit || "new form").trim();
  return `Cannot substitute ${prescribed} with ${replacement}: the line quantity and unit would no longer be valid. Split the line or amend the prescription instead.`;
}

function ingredientTokens(value?: string | null): string[] {
  return (value || "")
    .toLowerCase()
    .split(/[+/&,]|\band\b/)
    .map((token) => normalizeLabel(token))
    .filter((token) => token.length >= 4);
}

export interface TherapeuticIdentity {
  name?: string | null;
  active_ingredient?: string | null;
  category?: string | null;
}

/**
 * True when the candidate shares an active ingredient or a category with the
 * prescribed generic. Used only to warn — never to block a clinical decision.
 */
export function isSameTherapeuticClass(
  origin: TherapeuticIdentity,
  candidate: TherapeuticIdentity,
): boolean {
  const candidateText = normalizeLabel(
    `${candidate.active_ingredient || ""} ${candidate.name || ""}`,
  );
  const originTokens = ingredientTokens(origin.active_ingredient || origin.name);
  if (originTokens.some((token) => candidateText.includes(token))) return true;

  const originCategory = normalizeLabel(origin.category);
  const candidateCategory = normalizeLabel(candidate.category);
  if (!originCategory || !candidateCategory) return false;
  return (
    originCategory === candidateCategory ||
    originCategory.includes(candidateCategory) ||
    candidateCategory.includes(originCategory)
  );
}
