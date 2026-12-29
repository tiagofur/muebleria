/**
 * Vínculos entre talleres (#453, #459): qué taller recibe cada permiso. El
 * servidor decide; esto sólo lo explica en pantalla. Paridad con Go en
 * `contracts/relationshipCapabilities.contract.json`.
 */

export type RelationshipParty = 'source' | 'target';

type CommercialHolder = 'seller' | 'manufacturer';

const COMMERCIAL: ReadonlyArray<readonly [string, CommercialHolder]> = [
  ['catalog:consume', 'seller'],
  ['catalog:receive_updates', 'seller'],
  ['quote:submit', 'seller'],
  ['quote:view', 'manufacturer'],
  ['manufacturing_order:create', 'seller'],
  ['manufacturing_order:view_status', 'seller'],
  ['manufacturing_order:review', 'manufacturer'],
  ['commercial_status:share', 'seller'],
];

const INSTALLATION: ReadonlyArray<readonly [string, RelationshipParty]> = [
  ['installation_order:assign', 'source'],
  ['installation_order:execute', 'target'],
];

export type RelationshipCapabilityHolder = {
  readonly capability: string;
  readonly holder: RelationshipParty;
};

/** Los permisos que admite un tipo de vínculo, en orden estable. */
export function relationshipCapabilities(type: string): readonly RelationshipCapabilityHolder[] {
  if (type === 'installation_partner') {
    return INSTALLATION.map(([capability, holder]) => ({ capability, holder }));
  }
  if (type !== 'sales_channel' && type !== 'manufacturer') return [];
  const manufacturer: RelationshipParty = type === 'sales_channel' ? 'source' : 'target';
  const seller: RelationshipParty = type === 'sales_channel' ? 'target' : 'source';
  return COMMERCIAL.map(([capability, holder]) => ({
    capability,
    holder: holder === 'seller' ? seller : manufacturer,
  }));
}

export type RelationshipTerms = {
  readonly capabilities: readonly string[];
  /** null: sin fecha de fin. */
  readonly validTo: string | null;
};

/** Verdadero si `next` no concede nada que `current` no conceda ya. */
export function relationshipTermsWithin(next: RelationshipTerms, current: RelationshipTerms): boolean {
  if (next.capabilities.some((capability) => !current.capabilities.includes(capability))) return false;
  if (current.validTo === null) return true;
  return next.validTo !== null && Date.parse(next.validTo) <= Date.parse(current.validTo);
}
