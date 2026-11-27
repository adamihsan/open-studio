// Rights the creator declares at launch. Written into the character manifest, whose keccak
// hash the launcher commits on-chain in the creator's own launch transaction, so the
// declaration is signed by the creator's wallet and cannot be changed afterwards.
// Client-safe. This is a creator's declaration, not a verification of ownership.

export const RIGHTS_STATEMENT =
  "I created this character or control the rights to it, and I have the authority to grant the licence recorded with this declaration. Nothing in it infringes someone else's rights."

export const LICENCES = [
  {
    id: "fan-noncommercial",
    label: "Fan use",
    summary: "Anyone may make and share non-commercial content of the character.",
    text: "Anyone may create and share content featuring this character for non-commercial purposes, with credit to the character. The creator keeps all other rights, including commercial use.",
  },
  {
    id: "holder-commercial",
    label: "Holder commercial",
    summary:
      "Fan use for everyone, plus token holders may use what they make commercially.",
    text: "Anyone may create and share content featuring this character for non-commercial purposes, with credit to the character. While they hold the character's token, holders may also use content they make of the character commercially. The creator keeps ownership of the character and all other rights.",
  },
  {
    id: "reserved",
    label: "All rights reserved",
    summary: "Content may be posted for this character's missions only.",
    text: "Content featuring this character may be created in the studio and posted for the character's missions. The creator reserves all other rights.",
  },
] as const

export type LicenceId = (typeof LICENCES)[number]["id"]
export const LICENCE_IDS = LICENCES.map((l) => l.id) as [LicenceId, ...Array<LicenceId>]
export const DEFAULT_LICENCE: LicenceId = "fan-noncommercial"

export function licenceById(id: string | null | undefined) {
  return LICENCES.find((l) => l.id === id) ?? null
}

export interface ManifestRights {
  /** Always true: the creator must accept the statement to launch. */
  attested: true
  statement: string
  attestedBy: string
  licence: LicenceId
  licenceText: string
}
