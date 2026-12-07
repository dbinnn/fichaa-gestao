import { isSimples } from "./domain.js";
export const regularCarryFields = [
  "vendas_servicos",
  "debito_iss",
  "despesas",
  "iss",
  "irpj",
  "csll",
  "credito_icms",
  "credito_ipi",
  "credito_pis",
  "credito_cofins",
  "folga_caixa",
] as const;
export const simpleCarryFields = [
  "compras",
  "despesas",
  "folga_caixa",
] as const;
export function carryFields(regime: string, ipiApplicable = true): string[] {
  return isSimples(regime)
    ? [...simpleCarryFields]
    : regularCarryFields.filter(
        (key) => ipiApplicable || key !== "credito_ipi",
      );
}
export function previousPeriod(year: number, month: number) {
  return month === 1
    ? { year: year - 1, month: 12 }
    : { year, month: month - 1 };
}
export function pendingCarry(field: any) {
  return (
    !!field?.carry_forward && !field.confirmed_at && !field.is_manual_override
  );
}

// Automatic defaults are editable fallbacks; a later document reading can replace them.
export function automaticSupplement(field: any) {
  return (
    ["zero", "previous_month"].includes(field?.automatic_fill?.kind) &&
    field.confirmation_method !== "manual" &&
    !field.is_manual_override
  );
}
